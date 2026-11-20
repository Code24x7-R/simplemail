import type {
  Account,
  AuthProgressPhase,
  RemoteAttachmentRef,
  Capabilities,
  Category,
  Clock,
  Folder,
  HtmlSanitizer,
  Logger,
  MailAddress,
  MailProvider,
  MailRule,
  MailServerConfig,
  MessageDetail,
  MessageFlags,
  NewMailNotice,
  OutgoingMessage,
  OAuthProviderId,
  OAuthStartResult,
  OutboxItem,
  RandomSource,
  RemoteFolder,
  RemoteHeader,
  TokenSet
} from '@shared/types'
import { TokenManager } from '@shared/oauth/token-manager'
import type { RefreshFn } from '@shared/oauth/token-manager'
import { planMoveCommands, planSync, planBackfill, chunkUids } from '@shared/mail/imap-command'
import { findSpecialUse, junkFolderName } from '@shared/mail/folder-map'
import {
  findCaseInsensitive,
  folderParent,
  folderPath,
  isPathInside,
  validateFolderName
} from '@shared/mail/folders'
import {
  parseListUnsubscribe,
  parseReadReceiptRequest,
  listIdValue,
  type HeaderMap
} from '@shared/mail/headers'
import { emailDomain } from '@shared/mail/addresses'
import { ruleMatches, validateRuleInput, type RuleInput } from '@shared/mail/rules'
import { assessSender } from '@shared/sort/assess'
import { classifyBulk, CLASSIFIER_VERSION } from '@shared/sort/classify'
import {
  listHistoryKey,
  senderHistoryKey,
  senderHistoryKeyFrom,
  senderKey,
  suggestFolders
} from '@shared/sort/suggest'
import { parseMailtoUnsubscribe } from '@shared/sort/network-guard'
import { sanitizeForStorage } from '../html/sanitizer'
import { htmlToPlainText } from '@shared/html/text'
import { SANITIZER_VERSION } from '@shared/html/policy'
import { parseSearchQuery, toFtsMatch, hasTextFilter } from '@shared/mail/search-grammar'
import type { Repository, MessageRow } from '../db/repository'
import type { SettingsStore } from '../settings-store'
import type { VaultTokenStore } from '../auth/vault'
import { TokenVaultUnavailable } from '../auth/vault'
import type { OAuthService } from '../auth/oauth'
import type { GuardedHttpClient } from '../net/http-client'
import type { InlineImageCache } from '../images/inline-cache'
import type { SmtpClient, SmtpAuthProvider } from '../mail/smtp'
import { SmtpSendError } from '../mail/smtp'
import { MailAuthError } from '../mail/imap-provider'
import { composeDispositionNotification, composeRawMessage } from '../mail/mime'
import { PROVIDERS } from '@shared/oauth/providers'

export interface MailServiceDeps {
  repo: Repository
  settings: SettingsStore
  vault: VaultTokenStore
  oauth: OAuthService | null
  logger: Logger
  clock: Clock
  random: RandomSource
  emit: (channel: string, payload: unknown) => void
  createProvider: (account: Account) => MailProvider
  createSmtp: (account: Account, auth: SmtpAuthProvider) => SmtpClient
  sanitizer: HtmlSanitizer
  http: GuardedHttpClient
  openExternal: (url: string) => Promise<void>
  inlineCache: InlineImageCache
  demoToken?: string
  /** Called when a sync discovers new unread mail in an INBOX. */
  onNewMail?: (notice: NewMailNotice) => void
  /** Injectable backoff for reconnect tests; production uses the defaults. */
  reconnectDelaysMs?: number[]
}

interface Runtime {
  account: Account
  manager: TokenManager
  provider: MailProvider
  connected: boolean
  needsReauth: boolean
  syncing: boolean
  idle?: { stop(): Promise<void> }
  idleTimer?: NodeJS.Timeout
  reconnectTimer?: NodeJS.Timeout
  reconnectAttempts: number
  classifierRunning: boolean
  lastError?: { message: string; at: number }
}

export interface ImapAccountInput {
  email: string
  displayName: string
  username?: string
  password: string
  imap: MailServerConfig
  smtp: MailServerConfig
}

const PASSWORD_TOKEN_TTL = 10 * 365 * 86_400_000
const FULL_SYNC_COOLDOWN_MS = 60_000
const DEFAULT_POLL_INTERVAL_MS = 5 * 60_000
const RECONNECT_DELAYS_MS = [5_000, 15_000, 60_000, 300_000]

function passwordToken(password: string, now: number): TokenSet {
  return { accessToken: password, expiresAt: now + PASSWORD_TOKEN_TTL }
}

/** Parent containers such as Gmail's [Gmail] carry \Noselect and cannot be opened. */
function isSelectableFolder(folder: RemoteFolder): boolean {
  return !folder.attributes.some((attribute) => attribute.toLowerCase() === '\\noselect')
}

const MAX_INITIAL = 500
const BACKFILL_PAGE = 500
const FETCH_BATCH = 100
const MOVE_CHUNK = 100
/** Manual moves of one sender into one folder before a rule is offered. */
const RULE_OFFER_THRESHOLD = 3

const yieldToLoop = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function parseHeaders(json: string | null): HeaderMap {
  if (!json) return {}
  try {
    return JSON.parse(json) as HeaderMap
  } catch {
    return {}
  }
}

function flagsFromJson(json: string): MessageFlags {
  try {
    return JSON.parse(json) as MessageFlags
  } catch {
    return {
      seen: false,
      flagged: false,
      answered: false,
      deleted: false,
      draft: false,
      junk: false,
      notJunk: false
    }
  }
}

/**
 * Orchestrates authentication, sync, actions, search, smart sorting and
 * unsubscribe. All network effects go through the injected provider, SMTP
 * client and guarded HTTP client.
 */
export class MailService {
  private readonly runtimes = new Map<string, Runtime>()
  /** Offers already emitted in this session, so one move does not repeat them. */
  private readonly offeredRules = new Set<string>()
  private readonly lastFullSync = new Map<string, number>()
  private pollTimer?: NodeJS.Timeout
  private polling = false
  private shuttingDown = false

  constructor(private readonly deps: MailServiceDeps) {}

  /** Starts a low-frequency INBOX fallback for servers without reliable IDLE. */
  startPolling(intervalMs = DEFAULT_POLL_INTERVAL_MS): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => {
      void this.pollNow()
    }, intervalMs)
  }

  /** Poll every configured account's INBOX once. Also useful for diagnostics. */
  async pollNow(): Promise<{ accounts: number; failures: number }> {
    if (this.shuttingDown || this.polling) return { accounts: 0, failures: 0 }
    this.polling = true
    let accounts = 0
    let failures = 0
    try {
      for (const account of this.deps.repo.listAccounts()) {
        if (account.provider === 'demo') continue
        const runtime = this.runtimes.get(account.id)
        if (runtime?.needsReauth) continue
        accounts += 1
        try {
          await this.syncAccount(account.id, ['INBOX'])
        } catch (err) {
          failures += 1
          this.deps.logger.warn('periodic inbox poll failed', {
            accountId: account.id,
            reason: err instanceof Error ? err.message : 'unknown'
          })
        }
      }
    } finally {
      this.polling = false
    }
    return { accounts, failures }
  }

  private clearReconnect(runtime: Runtime): void {
    if (runtime.reconnectTimer) {
      clearTimeout(runtime.reconnectTimer)
      runtime.reconnectTimer = undefined
    }
    runtime.reconnectAttempts = 0
  }

  /** Drops a runtime so the next sync creates a manager from fresh vault tokens. */
  private async resetRuntime(accountId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId)
    if (!runtime) return
    this.clearReconnect(runtime)
    await this.stopIdle(runtime)
    await runtime.provider.close().catch(() => {})
    runtime.connected = false
    runtime.needsReauth = false
    runtime.manager.markNeedsReauth()
    if (this.runtimes.get(accountId) === runtime) this.runtimes.delete(accountId)
  }

  private handleConnectionLost(runtime: Runtime): void {
    if (
      this.shuttingDown ||
      runtime.needsReauth ||
      this.runtimes.get(runtime.account.id) !== runtime
    ) {
      return
    }
    runtime.connected = false
    void this.stopIdle(runtime)
    this.scheduleReconnect(runtime)
  }

  private scheduleReconnect(runtime: Runtime): void {
    if (
      this.shuttingDown ||
      runtime.needsReauth ||
      runtime.reconnectTimer ||
      this.runtimes.get(runtime.account.id) !== runtime
    ) {
      return
    }
    const delays = this.deps.reconnectDelaysMs ?? RECONNECT_DELAYS_MS
    const delay = delays[Math.min(runtime.reconnectAttempts, delays.length - 1)]
    runtime.reconnectAttempts += 1
    this.deps.logger.info('IMAP reconnect scheduled', {
      accountId: runtime.account.id,
      delay,
      attempt: runtime.reconnectAttempts
    })
    runtime.reconnectTimer = setTimeout(() => {
      runtime.reconnectTimer = undefined
      void (async () => {
        if (this.shuttingDown || this.runtimes.get(runtime.account.id) !== runtime) return
        const connected = await this.ensureConnected(runtime)
        if (!connected) {
          if (!runtime.needsReauth) this.scheduleReconnect(runtime)
          return
        }
        try {
          await this.syncAccount(runtime.account.id, ['INBOX'])
        } catch (err) {
          this.deps.logger.warn('post-reconnect sync failed', {
            accountId: runtime.account.id,
            reason: err instanceof Error ? err.message : 'unknown'
          })
          this.scheduleReconnect(runtime)
        }
      })()
    }, delay)
  }

  // ------------------------------------------------------------------ runtime

  private async runtimeFor(account: Account): Promise<Runtime> {
    const existing = this.runtimes.get(account.id)
    if (existing) return existing
    const refresh: RefreshFn =
      account.provider === 'demo'
        ? async () => ({
            accessToken: this.deps.demoToken ?? 'demo-token',
            refreshToken: this.deps.demoToken ?? 'demo-token',
            expiresAt: this.deps.clock.now() + 365 * 86_400_000
          })
        : account.provider === 'imap'
          ? async () => {
              throw new Error('Password account requires re-authentication')
            }
          : this.deps.oauth!.createRefreshFn(account.provider)
    const manager = new TokenManager({
      accountId: account.id,
      store: this.deps.vault,
      clock: this.deps.clock,
      refresh,
      logger: this.deps.logger
    })
    await manager.init()
    const provider = this.deps.createProvider(account)
    const runtime: Runtime = {
      account,
      manager,
      provider,
      connected: false,
      needsReauth: false,
      syncing: false,
      reconnectAttempts: 0,
      classifierRunning: false
    }
    provider.onConnectionLost?.(() => this.handleConnectionLost(runtime))
    this.runtimes.set(account.id, runtime)
    return runtime
  }

  recentContacts(accountId: string, limit = 50): ReturnType<Repository['recentContacts']> {
    return this.deps.repo.recentContacts(accountId, limit)
  }

  listAccounts(): Account[] {
    return this.deps.repo.listAccounts()
  }

  async ensureDemoAccount(email: string, token: string, displayName = 'Demo User'): Promise<Account> {
    const existing = this.deps.repo.listAccounts().find((a) => a.provider === 'demo')
    if (existing) return existing
    const account: Account = {
      id: this.deps.random.uuid(),
      provider: 'demo',
      email,
      displayName,
      createdAt: this.deps.clock.now()
    }
    this.deps.repo.upsertAccount(account)
    const tokens: TokenSet = {
      accessToken: token,
      refreshToken: token,
      expiresAt: this.deps.clock.now() + 365 * 86_400_000
    }
    try {
      await this.deps.vault.save(account.id, tokens)
    } catch (err) {
      if (!(err instanceof TokenVaultUnavailable)) throw err
    }
    return account
  }

  private emitAuthProgress(
    provider: OAuthProviderId,
    phase: AuthProgressPhase,
    message: string,
    accountId?: string
  ): void {
    this.deps.emit('auth:progress', {
      provider,
      phase,
      message,
      ...(accountId ? { accountId } : {})
    })
  }

  async startOAuth(provider: OAuthProviderId): Promise<OAuthStartResult> {
    if (!this.deps.oauth) throw new Error('OAuth is not configured')
    const { account, tokens } = await this.deps.oauth.startAuth(provider)
    // Selecting an already-connected mailbox should refresh that account, not
    // create a duplicate row with a second cache and token set.
    const existing = this.deps.repo
      .listAccounts()
      .find(
        (candidate) =>
          candidate.provider === provider &&
          candidate.email.trim().toLowerCase() === account.email.trim().toLowerCase()
      )
    const target = existing ?? account
    if (!existing) this.deps.repo.upsertAccount(account)
    this.emitAuthProgress(provider, 'saving', 'Saving encrypted tokens…', target.id)
    try {
      await this.deps.vault.save(target.id, tokens)
    } catch (err) {
      if (err instanceof TokenVaultUnavailable) {
        this.deps.emit('auth:vault-unavailable', {
          message: err.message
        })
      } else {
        this.emitAuthProgress(provider, 'error', 'The sign-in tokens could not be saved.', target.id)
        throw err
      }
    }
    if (existing) {
      this.lastFullSync.delete(existing.id)
      await this.resetRuntime(existing.id)
    }
    this.emitAuthProgress(
      provider,
      'syncing',
      'Signed in. Loading folders and the inbox…',
      target.id
    )
    try {
      const synced = await this.syncAccount(target.id)
      const syncError = synced.ok ? undefined : this.runtimes.get(target.id)?.lastError?.message
      this.emitAuthProgress(
        provider,
        synced.ok ? 'done' : 'error',
        synced.ok
          ? 'Account connected.'
          : (syncError ??
              'Signed in, but the mailbox could not be loaded. See the connection error, then try Sync now.'),
        target.id
      )
      return {
        ...target,
        syncOk: synced.ok,
        ...(syncError ? { syncError } : {})
      }
    } catch (err) {
      this.emitAuthProgress(
        provider,
        'error',
        `Signed in, but loading the mailbox failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        target.id
      )
      throw err
    }
  }

  private async checkImap(account: Account, password: string): Promise<void> {
    const provider = this.deps.createProvider(account)
    try {
      await provider.connect({
        accountId: account.id,
        email: account.email,
        username: account.username,
        accessToken: password,
        authType: 'password'
      })
      await provider.listFolders()
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown error'
      throw new Error(`IMAP check failed: ${reason}`)
    } finally {
      await provider.close().catch(() => {})
    }
  }

  private async checkSmtp(account: Account, password: string): Promise<void> {
    const token = passwordToken(password, this.deps.clock.now())
    const smtp = this.deps.createSmtp(account, {
      getToken: async () => token,
      refresh: async () => {
        throw new Error('Password account requires re-authentication')
      }
    })
    try {
      await smtp.verify(account.username ?? account.email)
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown error'
      throw new Error(`SMTP check failed: ${reason}`)
    }
  }

  /** Validates both servers before anything is written to the database. */
  async addImapAccount(input: ImapAccountInput): Promise<Account> {
    const account: Account = {
      id: this.deps.random.uuid(),
      provider: 'imap',
      email: input.email.trim(),
      displayName: input.displayName.trim() || input.email.trim(),
      createdAt: this.deps.clock.now(),
      username: input.username?.trim() || input.email.trim(),
      imap: input.imap,
      smtp: input.smtp
    }
    await this.checkImap(account, input.password)
    await this.checkSmtp(account, input.password)
    this.deps.repo.upsertAccount(account)
    try {
      await this.deps.vault.save(account.id, passwordToken(input.password, this.deps.clock.now()))
    } catch (err) {
      if (err instanceof TokenVaultUnavailable) {
        this.deps.emit('auth:vault-unavailable', { message: err.message })
      } else {
        throw err
      }
    }
    await this.syncAccount(account.id)
    this.deps.emit('auth:resolved', { accountId: account.id })
    return account
  }

  async reauth(accountId: string, password?: string): Promise<Account> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account || account.provider === 'demo') throw new Error('This account cannot be re-authorised')
    if (account.provider === 'imap') {
      if (!password) throw new Error('Enter the password for this account')
      await this.checkImap(account, password)
      await this.checkSmtp(account, password)
      try {
        await this.deps.vault.save(account.id, passwordToken(password, this.deps.clock.now()))
      } catch (err) {
        if (err instanceof TokenVaultUnavailable) {
          this.deps.emit('auth:vault-unavailable', { message: err.message })
        } else {
          throw err
        }
      }
      this.lastFullSync.delete(account.id)
      const passwordRuntime = this.runtimes.get(account.id)
      if (passwordRuntime) {
        this.clearReconnect(passwordRuntime)
        await this.stopIdle(passwordRuntime)
        await passwordRuntime.provider.close().catch(() => {})
        this.runtimes.delete(account.id)
      }
      await this.syncAccount(account.id)
      return account
    }
    if (!this.deps.oauth) throw new Error('OAuth is not configured')
    const result = await this.deps.oauth.startAuth(account.provider)
    if (result.account.email.trim().toLowerCase() !== account.email.trim().toLowerCase()) {
      throw new Error(
        `Sign-in returned ${result.account.email}. Re-sign in with ${account.email}; no tokens were saved.`
      )
    }
    await this.deps.vault.save(account.id, result.tokens)
    this.lastFullSync.delete(account.id)
    await this.resetRuntime(account.id)
    await this.syncAccount(account.id)
    this.deps.emit('auth:resolved', { accountId })
    return account
  }

  async removeAccount(accountId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId)
    if (runtime) {
      this.clearReconnect(runtime)
      await this.stopIdle(runtime)
      await runtime.provider.close().catch(() => {})
      this.runtimes.delete(accountId)
    }
    const account = this.deps.repo.getAccount(accountId)
    if (
      account &&
      (account.provider === 'google' || account.provider === 'microsoft') &&
      this.deps.oauth
    ) {
      const tokens = await this.deps.vault.load(account.id)
      if (tokens?.refreshToken) await this.deps.oauth.revoke(account.provider, tokens.refreshToken)
    }
    this.lastFullSync.delete(accountId)
    await this.deps.vault.clear(accountId)
    this.deps.repo.removeAccount(accountId)
    this.deps.emit('accounts:changed', {})
  }

  // --------------------------------------------------------------- connection

  /** Avoid a toast storm when several operations fail for the same reason. */
  private reportAccountError(runtime: Runtime, message: string, reauth = false): void {
    const now = this.deps.clock.now()
    if (runtime.lastError && runtime.lastError.message === message && now - runtime.lastError.at < 60_000) {
      return
    }
    runtime.lastError = { message, at: now }
    this.deps.emit('mail:sync-error', { accountId: runtime.account.id, message })
    if (reauth) this.deps.emit('auth:needs-reauth', { accountId: runtime.account.id, message })
  }

  /** Detect a token that was granted without the mail scope (partial consent). */
  private missingMailScope(runtime: Runtime, tokens: TokenSet): string | null {
    if (runtime.account.provider === 'demo' || runtime.account.provider === 'imap' || !tokens.scope) {
      return null
    }
    const config = PROVIDERS[runtime.account.provider]
    const granted = new Set(tokens.scope.split(/\s+/).filter(Boolean).map((s) => s.toLowerCase()))
    const missing = config.requiredScopes.filter((scope) => !granted.has(scope.toLowerCase()))
    if (!missing.length) return null
    if (runtime.account.provider === 'google') {
      return `Google has not granted Gmail access to this sign-in (missing ${missing.join(', ')}). In Google Cloud Console → OAuth consent screen → Data Access, add https://mail.google.com/ to the scopes, save, then use “Re-sign in”.`
    }
    return `Microsoft has not granted mail access to this sign-in (missing ${missing.join(', ')}). Add the delegated IMAP/SMTP permissions and grant consent, then use “Re-sign in”.`
  }

  private authFailureMessage(runtime: Runtime, reason: string): string {
    const base = `Could not sign in to ${runtime.account.email}: ${reason}`
    if (runtime.account.provider === 'google' && /invalid credentials|authentication failed/i.test(reason)) {
      return `${base}. If this is Gmail, enable IMAP in Gmail settings (Forwarding and POP/IMAP) and ensure the https://mail.google.com/ scope is granted to the OAuth client.`
    }
    if (runtime.account.provider === 'microsoft' && /invalid credentials|authentication failed/i.test(reason)) {
      return `${base}. Check that IMAP is enabled for this mailbox and that the IMAP.AccessAsUser.All permission was granted.`
    }
    if (runtime.account.provider === 'imap') {
      return `${base}. Check the username and password (many providers require an app password), that IMAP is enabled, and that the server uses the selected TLS mode.`
    }
    return base
  }

  private async ensureConnected(runtime: Runtime): Promise<boolean> {
    if (runtime.connected) return true
    const wasNeedsReauth = runtime.needsReauth
    const connected = async (): Promise<boolean> => {
      runtime.connected = true
      runtime.needsReauth = false
      runtime.lastError = undefined
      this.clearReconnect(runtime)
      if (wasNeedsReauth) this.deps.emit('auth:resolved', { accountId: runtime.account.id })
      return true
    }
    let tokens: TokenSet
    try {
      tokens = await runtime.manager.getAccessToken()
    } catch (err) {
      runtime.needsReauth = true
      const message = err instanceof Error ? err.message : 'Sign in again'
      this.reportAccountError(runtime, message, true)
      return false
    }
    const missingScope = this.missingMailScope(runtime, tokens)
    if (missingScope) {
      runtime.needsReauth = true
      this.reportAccountError(runtime, missingScope, true)
      return false
    }
    const attempt = async (): Promise<boolean> => {
      try {
        await runtime.provider.connect({
          accountId: runtime.account.id,
          email: runtime.account.email,
          username: runtime.account.username,
          accessToken: tokens.accessToken,
          authType: runtime.account.provider === 'imap' ? 'password' : 'oauth2'
        })
        return connected()
      } catch (err) {
        runtime.connected = false
        if (err instanceof MailAuthError) {
          const refreshed = await runtime.manager.handleAuthFailure()
          if (refreshed) {
            tokens = runtime.manager.snapshot() ?? tokens
            try {
              await runtime.provider.connect({
                accountId: runtime.account.id,
                email: runtime.account.email,
                username: runtime.account.username,
                accessToken: tokens.accessToken,
                authType: runtime.account.provider === 'imap' ? 'password' : 'oauth2'
              })
              return connected()
            } catch (retryErr) {
              // The terminal message below includes the provider reason; avoid a
              // second toast for the same connection attempt.
              this.deps.logger.warn('IMAP reconnect after refresh failed', {
                accountId: runtime.account.id,
                reason: retryErr instanceof Error ? retryErr.message : 'unknown'
              })
            }
          }
          runtime.needsReauth = true
          const reason = err instanceof Error ? err.message : 'unknown error'
          this.reportAccountError(runtime, this.authFailureMessage(runtime, reason), true)
          return false
        }
        this.deps.logger.warn('IMAP connect failed', {
          accountId: runtime.account.id,
          reason: err instanceof Error ? err.message : 'unknown'
        })
        this.reportAccountError(
          runtime,
          `Could not connect to the mail server: ${err instanceof Error ? err.message : 'unknown error'}`
        )
        return false
      }
    }
    return attempt()
  }

  private capabilities(runtime: Runtime): Capabilities {
    const provider = runtime.provider as MailProvider & { getCapabilities?: () => Capabilities }
    return (
      provider.getCapabilities?.() ?? {
        move: false,
        uidplus: false,
        condstore: false,
        idle: false,
        keywords: true,
        authMechanisms: []
      }
    )
  }

  // --------------------------------------------------------------------- sync

  private async refreshFolders(runtime: Runtime): Promise<Folder[]> {
    const remote = await runtime.provider.listFolders()
    this.deps.repo.upsertFolders(runtime.account.id, remote.map((f) => ({ ...f, accountId: runtime.account.id })))
    const pruned = this.deps.repo.pruneFolders(
      runtime.account.id,
      remote.map((folder) => folder.path)
    )
    if (pruned.length) {
      this.deps.logger.info('removed stale cached folders', {
        accountId: runtime.account.id,
        folders: pruned
      })
    }
    return this.deps.repo.listFolders(runtime.account.id)
  }

  async createFolder(
    accountId: string,
    parentPath: string | undefined,
    name: string
  ): Promise<{ folders: Folder[]; path: string }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect before creating a folder')
    const folders = this.deps.repo.listFolders(accountId)
    const delimiter = folders[0]?.delimiter || '/'
    const check = validateFolderName(name, delimiter)
    if (!check.ok || !check.name) throw new Error(check.error)
    if (parentPath && !folders.some((folder) => folder.path === parentPath)) {
      throw new Error('The parent folder no longer exists')
    }
    const path = folderPath(parentPath, check.name, delimiter)
    if (findCaseInsensitive(folders.map((folder) => folder.path), path)) {
      throw new Error('A folder with that name already exists here')
    }
    await runtime.provider.createFolder(path)
    const updated = await this.refreshFolders(runtime)
    this.deps.emit('mail:updated', { accountId })
    return { folders: updated, path }
  }

  async renameFolder(
    accountId: string,
    path: string,
    name: string
  ): Promise<{ folders: Folder[]; path: string }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect before renaming a folder')
    const folders = this.deps.repo.listFolders(accountId)
    const folder = folders.find((candidate) => candidate.path === path)
    if (!folder) throw new Error('Folder not found')
    if (folder.specialUse !== 'none') {
      throw new Error('Inbox and other system folders cannot be renamed')
    }
    const delimiter = folder.delimiter || '/'
    const check = validateFolderName(name, delimiter)
    if (!check.ok || !check.name) throw new Error(check.error)
    const newPath = folderPath(folderParent(path, delimiter), check.name, delimiter)
    if (newPath === path) return { folders, path }
    if (findCaseInsensitive(folders.map((candidate) => candidate.path), newPath)) {
      throw new Error('A folder with that name already exists here')
    }
    await runtime.provider.renameFolder(path, newPath)
    this.deps.repo.renameFolderPath(accountId, path, newPath, delimiter)
    const updated = await this.refreshFolders(runtime)
    this.deps.emit('mail:updated', { accountId })
    return { folders: updated, path: newPath }
  }

  async deleteFolder(
    accountId: string,
    path: string,
    confirm: boolean
  ): Promise<{ folders: Folder[]; deletedMessages: number }> {
    if (!confirm) throw new Error('Removing a folder needs confirmation')
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect before deleting a folder')
    const folders = this.deps.repo.listFolders(accountId)
    const folder = folders.find((candidate) => candidate.path === path)
    if (!folder) throw new Error('Folder not found')
    if (folder.specialUse !== 'none') {
      throw new Error('Inbox and other system folders cannot be deleted')
    }
    const delimiter = folder.delimiter || '/'
    if (folders.some((candidate) => isPathInside(candidate.path, path, delimiter) && candidate.path !== path)) {
      throw new Error('Move or delete its subfolders first')
    }
    const deletedMessages = this.deps.repo.countMessages({ accountId, folderPath: path })
    await runtime.provider.deleteFolder(path)
    this.deps.repo.deleteFolderLocal(accountId, path, delimiter)
    const updated = await this.refreshFolders(runtime)
    this.deps.emit('mail:updated', { accountId })
    return { folders: updated, deletedMessages }
  }

  async syncAccount(
    accountId: string,
    folders?: string[],
    options: { force?: boolean } = {}
  ): Promise<{ ok: boolean; folders: number }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (runtime.syncing) return { ok: true, folders: 0 }
    if (!folders && !options.force) {
      const last = this.lastFullSync.get(accountId)
      if (last != null && this.deps.clock.now() - last < FULL_SYNC_COOLDOWN_MS) {
        return { ok: true, folders: 0 }
      }
    }
    runtime.syncing = true
    try {
      if (!(await this.ensureConnected(runtime))) return { ok: false, folders: 0 }
      const remote = await runtime.provider.listFolders()
      const folderRecords: Folder[] = remote.map((f: RemoteFolder) => ({ ...f, accountId }))
      this.deps.repo.upsertFolders(accountId, folderRecords)
      const pruned = this.deps.repo.pruneFolders(
        accountId,
        remote.map((folder) => folder.path)
      )
      if (pruned.length) {
        this.deps.logger.info('removed stale cached folders', { accountId, folders: pruned })
      }
      const syncable = remote.filter(isSelectableFolder)
      // Fetch INBOX first so a new message is cached (and recognised as new)
      // before another label such as Gmail's All Mail inserts the same row.
      const selectedFolders = syncable
        .filter((folder) => !folders || folders.includes(folder.path))
        .sort((a, b) => Number(b.specialUse === 'inbox') - Number(a.specialUse === 'inbox'))
      let processed = 0
      for (const folder of selectedFolders) {
        processed += 1
        try {
          await this.syncFolder(runtime, folder)
        } catch (err) {
          this.deps.logger.warn('folder sync failed', {
            accountId,
            folder: folder.path,
            reason: err instanceof Error ? err.message : 'unknown'
          })
        }
        this.deps.emit('mail:sync-progress', {
          accountId,
          folder: folder.path,
          done: processed,
          total: selectedFolders.length
        })
        await yieldToLoop()
      }
      await this.applyRules(accountId)
      await this.replayOutbox(accountId)
      void this.classifyInBackground(accountId)
      if (!folders) this.lastFullSync.set(accountId, this.deps.clock.now())
      try {
        this.enforceCacheCap()
      } catch (err) {
        this.deps.logger.warn('cache cap enforcement failed', {
          reason: err instanceof Error ? err.message : 'unknown'
        })
      }
      this.deps.emit('mail:updated', { accountId })
      await this.startIdle(runtime)
      return { ok: true, folders: processed }
    } finally {
      runtime.syncing = false
    }
  }

  private async syncFolder(runtime: Runtime, folder: RemoteFolder): Promise<void> {
    const accountId = runtime.account.id
    const cached = this.deps.repo.getFolder(accountId, folder.path)
    const state = await runtime.provider.mailboxState(folder.path)
    const plan = planSync(
      cached
        ? {
            uidValidity: cached.uidValidity ?? 0,
            uidNext: cached.uidNext ?? 1,
            highestModSeq: cached.highestModSeq,
            backfillUid: cached.backfillUid
          }
        : null,
      state,
      { maxInitial: MAX_INITIAL }
    )
    if (plan.reset) this.deps.repo.resetFolder(accountId, folder.path)
    const forwardHeaders: RemoteHeader[] = []
    for (const [from, to] of plan.fetchRanges) {
      forwardHeaders.push(
        ...(await this.fetchHeaderRange(runtime, folder.path, state.uidValidity, from, to))
      )
    }
    if (plan.kind === 'flags') {
      const cachedRows = this.deps.repo.listMessages({
        accountId,
        folderPath: folder.path,
        limit: MAX_INITIAL
      })
      if (cachedRows.length) {
        const uids = cachedRows.map((m) => m.uid)
        const headers = runtime.provider.fetchHeadersByUids
          ? await runtime.provider.fetchHeadersByUids(folder.path, uids)
          : await runtime.provider.fetchHeaders(folder.path, Math.min(...uids), Math.max(...uids))
        this.deps.repo.upsertHeaders(accountId, folder.path, state.uidValidity, headers, this.deps.clock.now())
      }
    }
    // The newest window is fetched first so the inbox paints quickly. Then walk
    // backwards through older UIDs so messages before that window are cached too.
    let backfillUid = plan.nextBackfillUid
    let cachedCount = this.deps.repo.countMessages({ accountId, folderPath: folder.path })
    while (backfillUid > 0 && cachedCount < state.exists) {
      const page = planBackfill(backfillUid, BACKFILL_PAGE)
      if (!page.fetchRange) break
      await this.fetchHeaderRange(
        runtime,
        folder.path,
        state.uidValidity,
        page.fetchRange[0],
        page.fetchRange[1]
      )
      backfillUid = page.nextBackfillUid
      cachedCount = this.deps.repo.countMessages({ accountId, folderPath: folder.path })
      await yieldToLoop()
    }
    // UID spaces can be sparse after deletions; the server message count is the
    // reliable completion signal once every existing message is cached.
    if (cachedCount >= state.exists) backfillUid = 0
    // Messages deleted/expunged elsewhere leave stale cached rows. Reconcile
    // only when counts disagree, so the full UID list is not fetched every sync.
    if (cachedCount > state.exists && runtime.provider.listUids) {
      const remoteUids = await runtime.provider.listUids(folder.path)
      const removed = this.deps.repo.deleteMessagesNotIn(
        accountId,
        folder.path,
        state.uidValidity,
        remoteUids
      )
      if (removed) {
        this.deps.logger.info('removed stale cached messages', {
          accountId,
          folder: folder.path,
          removed
        })
      }
    }
    this.deps.repo.updateFolderState(accountId, folder.path, {
      uidValidity: state.uidValidity,
      uidNext: plan.nextUidNext,
      highestModSeq: plan.nextHighestModSeq,
      total: state.exists,
      backfillUid
    })
    // Only forward syncs after a prior baseline are new arrivals. Initial/reset
    // syncs would otherwise announce the whole mailbox, and backfill pages are
    // history rather than new mail. Read messages do not alert either.
    if (plan.kind === 'incremental' && folder.specialUse === 'inbox' && forwardHeaders.length) {
      const unread = forwardHeaders.filter((header) => !header.flags.seen)
      if (unread.length) this.reportNewMail(runtime, folder.path, unread)
    }
  }

  private reportNewMail(
    runtime: Runtime,
    folderPath: string,
    headers: RemoteHeader[]
  ): void {
    if (!this.deps.onNewMail) return
    const notice: NewMailNotice = {
      accountId: runtime.account.id,
      accountEmail: runtime.account.email,
      folderPath,
      count: headers.length,
      messages: headers.slice(0, 50).map((header) => ({
        accountId: runtime.account.id,
        accountEmail: runtime.account.email,
        folderPath,
        uid: header.uid,
        subject: header.subject,
        from: header.from,
        date: header.date
      })),
      at: this.deps.clock.now()
    }
    this.deps.logger.info('new mail arrived', {
      accountId: notice.accountId,
      folderPath,
      count: notice.count
    })
    this.deps.onNewMail(notice)
  }

  private async fetchHeaderRange(
    runtime: Runtime,
    folderPath: string,
    uidValidity: number,
    from: number,
    to: number
  ): Promise<RemoteHeader[]> {
    if (to < from) return []
    const accountId = runtime.account.id
    const inserted: RemoteHeader[] = []
    const all: number[] = []
    for (let uid = from; uid <= to; uid++) all.push(uid)
    for (const chunk of chunkUids(all, FETCH_BATCH)) {
      const headers = await runtime.provider.fetchHeaders(folderPath, chunk[0], chunk[chunk.length - 1])
      if (headers.length) {
        inserted.push(
          ...this.deps.repo.upsertHeaders(accountId, folderPath, uidValidity, headers, this.deps.clock.now())
        )
      }
      await yieldToLoop()
    }
    return inserted
  }

  private async startIdle(runtime: Runtime): Promise<void> {
    await this.stopIdle(runtime)
    const caps = this.capabilities(runtime)
    if (!caps.idle) return
    try {
      const handle = await runtime.provider.idle('INBOX', () => {
        if (runtime.idleTimer) clearTimeout(runtime.idleTimer)
        runtime.idleTimer = setTimeout(() => {
          void this.syncAccount(runtime.account.id, ['INBOX'])
        }, 2000)
      })
      runtime.idle = handle
    } catch (err) {
      this.deps.logger.warn('IDLE could not start', { reason: err instanceof Error ? err.message : 'unknown' })
    }
  }

  private async stopIdle(runtime: Runtime): Promise<void> {
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer)
      runtime.idleTimer = undefined
    }
    if (runtime.idle) {
      await runtime.idle.stop().catch(() => {})
      runtime.idle = undefined
    }
  }

  // --------------------------------------------------------------- read paths

  async folders(accountId: string): Promise<Folder[]> {
    let folders = this.deps.repo.listFolders(accountId)
    if (!folders.length) {
      const account = this.deps.repo.getAccount(accountId)
      if (account) {
        const runtime = await this.runtimeFor(account)
        if (await this.ensureConnected(runtime)) {
          const remote = await runtime.provider.listFolders()
          this.deps.repo.upsertFolders(accountId, remote.map((f) => ({ ...f, accountId })))
          this.deps.repo.pruneFolders(
            accountId,
            remote.map((folder) => folder.path)
          )
          folders = this.deps.repo.listFolders(accountId)
        }
      }
    }
    return folders
  }

  listMessages(options: {
    accountId?: string
    folderPath?: string
    offset?: number
    limit?: number
    unreadOnly?: boolean
    starredOnly?: boolean
    hasAttachments?: boolean
    category?: Category
    excludeFolderPath?: string
    tag?: string
    sort?: 'newest' | 'oldest' | 'sender' | 'subject'
  }): ReturnType<Repository['listMessages']> {
    return this.deps.repo.listMessages({
      ...options,
      hidePromotions:
        options.category === 'promotion' ? false : this.deps.settings.get().hidePromotions
    })
  }

  countMessages(options: {
    accountId?: string
    folderPath?: string
    unreadOnly?: boolean
    starredOnly?: boolean
    hasAttachments?: boolean
    category?: Category
    excludeFolderPath?: string
    tag?: string
  }): number {
    return this.deps.repo.countMessages({
      ...options,
      hidePromotions:
        options.category === 'promotion' ? false : this.deps.settings.get().hidePromotions
    })
  }

  listThreadMembers(
    accountId: string,
    threadKeys: string[],
    options: { excludeFolderPath?: string; limit?: number } = {}
  ): ReturnType<Repository['listThreadMembers']> {
    return this.deps.repo.listThreadMembers(accountId, threadKeys, options)
  }

  // ------------------------------------------------------------------- tags

  listTags(accountId: string): Array<{ tag: string; count: number }> {
    return this.deps.repo.listTags(accountId)
  }

  addTag(accountId: string, folderPath: string, uid: number, tags: string[]): Array<{ tag: string; count: number }> {
    if (!this.deps.repo.getAccount(accountId)) throw new Error('Unknown account')
    if (!this.deps.repo.getFolder(accountId, folderPath)) throw new Error('Message folder not found')
    this.deps.repo.addTags(accountId, folderPath, uid, tags, this.deps.clock.now())
    this.deps.emit('mail:updated', { accountId })
    return this.deps.repo.listTags(accountId)
  }

  removeTag(accountId: string, folderPath: string, uid: number, tag: string): Array<{ tag: string; count: number }> {
    if (!this.deps.repo.getAccount(accountId)) throw new Error('Unknown account')
    if (!this.deps.repo.getFolder(accountId, folderPath)) throw new Error('Message folder not found')
    this.deps.repo.removeTag(accountId, folderPath, uid, tag)
    this.deps.emit('mail:updated', { accountId })
    return this.deps.repo.listTags(accountId)
  }

  async getMessage(accountId: string, folderPath: string, uid: number): Promise<MessageDetail> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    let row = this.deps.repo.getMessageRow(accountId, folderPath, uid)
    if (!row) throw new Error('Message not found')
    if (!row.body_fetched) {
      const ok = await this.ensureConnected(runtime)
      if (!ok) {
        return this.headerOnlyDetail(row)
      }
      try {
        await this.fetchBody(runtime, folderPath, uid)
        row = this.deps.repo.getMessageRow(accountId, folderPath, uid) ?? row
      } catch (err) {
        this.deps.logger.warn('message body fetch failed', {
          reason: err instanceof Error ? err.message : 'unknown'
        })
        return this.headerOnlyDetail(row)
      }
    }
    return this.renderDetail(row)
  }

  private headerOnlyDetail(row: MessageRow & { folder_path: string }): MessageDetail {
    return {
      id: row.id,
      accountId: row.account_id,
      folderPath: row.folder_path,
      uid: row.uid,
      messageId: row.message_id,
      subject: row.subject,
      from: JSON.parse(row.from_json) as MailAddress[],
      to: JSON.parse(row.to_json) as MailAddress[],
      date: row.date,
      size: row.size,
      flags: flagsFromJson(row.flags_json),
      snippet: row.snippet,
      hasAttachments: Boolean(row.has_attachments),
      category: (row.category as Category | null) ?? undefined,
      categoryConfidence: row.category_confidence ?? undefined,
      tags: this.deps.repo.tagsFor(row.account_id, row.folder_path, row.uid),
      readReceipt: this.readReceiptState(row),
      headers: {},
      attachments: [],
      sanitizerVersion: SANITIZER_VERSION,
      text: 'This message is not available offline yet. Reconnect to download it.'
    }
  }

  private readReceiptState(row: MessageRow & { folder_path: string }): MessageDetail['readReceipt'] {
    const request = parseReadReceiptRequest(parseHeaders(row.headers_json))
    if (!request.requested) return undefined
    return {
      requested: true,
      to: request.to,
      sent: this.deps.repo.hasReadReceipt(row.account_id, row.folder_path, row.uid)
    }
  }

  private renderDetail(row: MessageRow & { folder_path: string }): MessageDetail {
    const ref = `${row.account_id}|${row.folder_path}|${row.uid}`
    const from = JSON.parse(row.from_json) as MailAddress[]
    const sender = from[0]?.address?.toLowerCase() ?? ''
    const settings = this.deps.settings.get()
    const allowed =
      settings.remoteImages === 'allow' ||
      this.deps.repo.hasImageAllowance(row.account_id, 'message', ref) ||
      (sender !== '' && this.deps.repo.hasImageAllowance(row.account_id, 'sender', sender))
    const sanitized = sanitizeForStorage(row.html ?? undefined, row.text ?? undefined, {
      allowRemoteImages: allowed,
      messageRef: ref
    })
    const headers = parseHeaders(row.headers_json)
    const assessment = assessSender({
      headers,
      from,
      linkMismatches: sanitized.metadata.linkMismatches
    })
    return {
      id: row.id,
      accountId: row.account_id,
      folderPath: row.folder_path,
      uid: row.uid,
      messageId: row.message_id,
      subject: row.subject,
      from,
      to: JSON.parse(row.to_json) as MailAddress[],
      date: row.date,
      size: row.size,
      flags: flagsFromJson(row.flags_json),
      snippet: row.snippet,
      hasAttachments: Boolean(row.has_attachments),
      category: (row.category as Category | null) ?? undefined,
      categoryConfidence: row.category_confidence ?? undefined,
      tags: this.deps.repo.tagsFor(row.account_id, row.folder_path, row.uid),
      readReceipt: this.readReceiptState(row),
      headers,
      attachments: JSON.parse(row.attachments_json) as MessageDetail['attachments'],
      sanitizerVersion: sanitized.version,
      suspicious: assessment,
      hasBlockedImages: sanitized.metadata.blockedImages > 0,
      text: row.text?.trim() || htmlToPlainText(sanitized.html) || undefined,
      html: sanitized.html
    }
  }

  private async fetchBody(runtime: Runtime, folderPath: string, uid: number): Promise<void> {
    const accountId = runtime.account.id
    const cached = this.deps.repo.getFolder(accountId, folderPath)
    const remote = await runtime.provider.fetchMessage(folderPath, uid)
    const ref = `${accountId}|${folderPath}|${uid}`
    for (const attachment of remote.attachments) {
      if (!attachment.contentId) continue
      const cid = attachment.contentId.replace(/^<|>$/g, '')
      this.deps.inlineCache.put(`${ref}|${cid}`, attachment.mimeType, attachment.content)
    }
    const sanitized = sanitizeForStorage(remote.html, remote.text, {
      allowRemoteImages: false,
      messageRef: ref
    })
    const assessment = assessSender({
      headers: remote.headers,
      from: remote.from,
      linkMismatches: sanitized.metadata.linkMismatches
    })
    this.deps.repo.upsertMessageDetail(
      accountId,
      folderPath,
      cached?.uidValidity ?? 0,
      uid,
      remote,
      sanitized.html,
      sanitized.version,
      JSON.stringify(assessment)
    )
  }

  async allowImages(
    accountId: string,
    folderPath: string,
    uid: number,
    scope: 'message' | 'sender'
  ): Promise<MessageDetail> {
    const row = this.deps.repo.getMessageRow(accountId, folderPath, uid)
    if (!row) throw new Error('Message not found')
    const from = JSON.parse(row.from_json) as MailAddress[]
    const value =
      scope === 'message' ? `${accountId}|${folderPath}|${uid}` : (from[0]?.address ?? '').toLowerCase()
    if (!value) throw new Error('Message has no sender')
    this.deps.repo.addImageAllowance(accountId, scope, value, this.deps.clock.now())
    return this.getMessage(accountId, folderPath, uid)
  }

  async getAttachment(
    accountId: string,
    folderPath: string,
    uid: number,
    attachmentId: string
  ): Promise<{ filename: string; mimeType: string; content: Uint8Array }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Not connected')
    const remote = await runtime.provider.fetchMessage(folderPath, uid)
    const index = Number(attachmentId.split('-').pop())
    const attachment = remote.attachments.find((_a, i) => i === index)
    if (!attachment) throw new Error('Attachment not found')
    return { filename: attachment.filename, mimeType: attachment.mimeType, content: attachment.content }
  }

  // ------------------------------------------------------------------ actions

  async action(
    accountId: string,
    folderPath: string,
    uids: number[],
    action: 'markRead' | 'markUnread' | 'star' | 'unstar' | 'delete' | 'archive'
  ): Promise<{ ok: true; moveId?: number; moved?: number; queued?: boolean }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    const folders = this.deps.repo.listFolders(accountId)
    if (action === 'delete') {
      const trash = findSpecialUse(folders, 'trash')?.path ?? 'Trash'
      const result = await this.moveMessages(accountId, folderPath, trash, uids, { confirm: true })
      return { ok: true, moveId: result.moveId || undefined, moved: result.count, queued: result.queued }
    }
    if (action === 'archive') {
      const archive = findSpecialUse(folders, 'archive')?.path
      if (!archive) throw new Error('This account has no Archive folder')
      const result = await this.moveMessages(accountId, folderPath, archive, uids, { confirm: true })
      return { ok: true, moveId: result.moveId || undefined, moved: result.count, queued: result.queued }
    }
    const flags: Partial<MessageFlags> =
      action === 'markRead'
        ? { seen: true }
        : action === 'markUnread'
          ? { seen: false }
          : action === 'star'
            ? { flagged: true }
            : { flagged: false }
    this.deps.repo.setFlags(accountId, folderPath, uids, flags)
    const connected = await this.ensureConnected(runtime)
    if (connected) {
      try {
        await runtime.provider.setFlags(folderPath, uids, flags)
      } catch {
        this.deps.repo.addOutbox(accountId, 'flags', { folderPath, uids, flags }, this.deps.clock.now())
        this.deps.emit('mail:queued', { accountId, count: this.deps.repo.pendingCount(accountId) })
      }
    } else {
      this.deps.repo.addOutbox(accountId, 'flags', { folderPath, uids, flags }, this.deps.clock.now())
      this.deps.emit('mail:queued', { accountId, count: this.deps.repo.pendingCount(accountId) })
    }
    this.deps.emit('mail:updated', { accountId })
    return { ok: true }
  }

  async markAllRead(accountId: string, folderPath: string): Promise<{ ok: true }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) {
      throw new Error('Reconnect before marking messages as read')
    }
    await runtime.provider.markAllSeen(folderPath)
    this.deps.repo.markFolderSeen(accountId, folderPath)
    this.deps.repo.updateFolderState(accountId, folderPath, { unread: 0 })
    this.deps.emit('mail:updated', { accountId })
    return { ok: true }
  }

  async moveMessages(
    accountId: string,
    from: string,
    to: string,
    uids: number[],
    opts: { confirm?: boolean } = {}
  ): Promise<{ moveId: number; count: number; queued: boolean; destinationUids?: number[] }> {
    if (uids.length > 50 && !opts.confirm) {
      throw new Error(`Moving ${uids.length} messages needs confirmation`)
    }
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    const connected = await this.ensureConnected(runtime)
    if (!connected) {
      this.deps.repo.addOutbox(accountId, 'move', { from, to, uids }, this.deps.clock.now())
      this.deps.emit('mail:queued', { accountId, count: this.deps.repo.pendingCount(accountId) })
      return { moveId: 0, count: uids.length, queued: true }
    }
    const result = await this.executeMove(runtime, from, to, uids)
    return { ...result, queued: false }
  }

  /** SORT-06: move to Junk/Inbox and maintain the $Junk/$NotJunk keywords. */
  async reportJunk(
    accountId: string,
    folderPath: string,
    uids: number[],
    action: 'junk' | 'notJunk'
  ): Promise<{ ok: true; moved: number; target: string; keywordApplied: boolean; queued: boolean }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const folders = this.deps.repo.listFolders(accountId)
    const target =
      action === 'junk'
        ? (findSpecialUse(folders, 'junk') ?? folders.find((folder) => /^junk$/i.test(folder.name)))
        : (findSpecialUse(folders, 'inbox') ?? folders.find((folder) => /^inbox$/i.test(folder.name)))
    if (!target) {
      throw new Error(action === 'junk' ? 'This account has no Junk folder' : 'This account has no Inbox folder')
    }
    let destinationUids = uids
    let moved = 0
    let queued = false
    if (target.path !== folderPath) {
      const result = await this.moveMessages(accountId, folderPath, target.path, uids, { confirm: true })
      moved = result.count
      queued = result.queued
      destinationUids = result.destinationUids ?? []
    } else {
      moved = uids.length
    }
    let keywordApplied = false
    if (!queued && destinationUids.length && this.capabilities(await this.runtimeFor(account)).keywords) {
      const runtime = await this.runtimeFor(account)
      try {
        if (action === 'junk') {
          await runtime.provider.addKeywords(target.path, destinationUids, ['$Junk'])
          await runtime.provider.removeKeywords(target.path, destinationUids, ['$NotJunk']).catch(() => {})
        } else {
          await runtime.provider.addKeywords(target.path, destinationUids, ['$NotJunk'])
          await runtime.provider.removeKeywords(target.path, destinationUids, ['$Junk']).catch(() => {})
        }
        keywordApplied = true
        this.deps.repo.setFlags(
          accountId,
          target.path,
          destinationUids,
          action === 'junk' ? { junk: true, notJunk: false } : { junk: false, notJunk: true }
        )
      } catch (err) {
        this.deps.logger.warn('junk keyword update failed', {
          accountId,
          action,
          reason: err instanceof Error ? err.message : 'unknown'
        })
      }
    }
    return { ok: true, moved, target: target.path, keywordApplied, queued }
  }

  /**
   * Resolves the destination UIDs after a COPY/MOVE that returned no COPYUID
   * (servers without UIDPLUS). Matching is done on the stable Message-ID; when a
   * message cannot be matched the caller falls back to keeping the source UID.
   */
  private async resolveMovedUids(
    runtime: Runtime,
    accountId: string,
    from: string,
    to: string,
    uids: number[]
  ): Promise<Array<[number, number]>> {
    const pairs: Array<[number, number]> = []
    if (from === to) return pairs
    const destHeaders = await runtime.provider.fetchHeaders(to, 1, 100000).catch(() => [])
    if (!destHeaders.length) return pairs
    for (const uid of uids) {
      const row = this.deps.repo.getMessageRow(accountId, from, uid)
      if (!row?.message_id) continue
      const hit = destHeaders.find((h) => h.messageId === row.message_id)
      if (hit) pairs.push([uid, hit.uid])
    }
    return pairs
  }

  private async executeMove(
    runtime: Runtime,
    from: string,
    to: string,
    uids: number[],
    learn = true
  ): Promise<{ moveId: number; count: number; destinationUids: number[] }> {
    const accountId = runtime.account.id
    const caps = this.capabilities(runtime)
    const commands = planMoveCommands(caps, uids.length)
    const copyUidMap: Array<[number, number]> = []
    let moved = 0
    for (const chunk of chunkUids(uids, MOVE_CHUNK)) {
      if (commands[0] === 'MOVE') {
        const result = await runtime.provider.move(from, chunk, to)
        if (result.copyUidMap) copyUidMap.push(...result.copyUidMap)
        // Fallback for servers that implement MOVE without COPYUID.
        else copyUidMap.push(...(await this.resolveMovedUids(runtime, accountId, from, to, chunk)))
      } else {
        const copy = await runtime.provider.copy(from, chunk, to)
        if (copy.copyUidMap) copyUidMap.push(...copy.copyUidMap)
        // COPY without COPYUID used to leave the source UID cached in the
        // destination folder, which duplicated messages and later made deletes
        // fail the messages unique index.
        else copyUidMap.push(...(await this.resolveMovedUids(runtime, accountId, from, to, chunk)))
        await runtime.provider.setFlags(from, chunk, { deleted: true })
        if (commands.includes('UID_EXPUNGE')) {
          await runtime.provider.expungeUids(from, chunk)
        }
      }
      moved += chunk.length
      await yieldToLoop()
    }
    const messageIds: number[] = []
    const learnedSenders = new Set<string>()
    for (const uid of uids) {
      const row = this.deps.repo.getMessageRow(accountId, from, uid)
      if (!row) continue
      if (learn) {
        const fromAddresses = JSON.parse(row.from_json) as MailAddress[]
        const keys: string[] = []
        const addr = senderKey(fromAddresses)
        if (addr) {
          keys.push(senderHistoryKey(addr))
          learnedSenders.add(addr)
        }
        const listId = listIdValue(parseHeaders(row.headers_json))
        if (listId) keys.push(listHistoryKey(listId))
        for (const key of keys) {
          this.deps.repo.recordSenderMove(accountId, key, to, this.deps.clock.now())
        }
      }
      messageIds.push(row.id)
    }
    if (copyUidMap.length) {
      this.deps.repo.moveCachedMapped(accountId, from, to, copyUidMap)
    } else {
      this.deps.repo.moveCached(accountId, from, to, uids)
    }
    const moveId = this.deps.repo.recordMove(
      accountId,
      from,
      to,
      messageIds,
      copyUidMap.length ? copyUidMap : null,
      this.deps.clock.now()
    )
    this.deps.emit('mail:updated', { accountId })
    for (const address of learnedSenders) this.maybeOfferRule(accountId, address, to)
    return { moveId, count: moved, destinationUids: copyUidMap.map(([, destinationUid]) => destinationUid) }
  }

  /**
   * SORT-14 follow-up: after the user has manually filed several messages from
   * the same sender into the same folder, offer to automate it. The offer is
   * advisory only: nothing is created until the renderer confirms it, and a
   * dismissed offer stays dismissed (tracked by the renderer).
   */
  private maybeOfferRule(accountId: string, address: string, folder: string): void {
    const target = this.deps.repo.listFolders(accountId).find((f) => f.path === folder)
    if (!target) return
    if (target.specialUse === 'inbox' || target.specialUse === 'trash' || target.specialUse === 'junk') return
    if (/^(junk|trash|deleted)$/i.test(target.name)) return
    const history = this.deps.repo
      .loadHistory(accountId)
      .find((entry) => entry.senderKey === senderHistoryKey(address) && entry.folder === folder)
    if (!history || history.count < RULE_OFFER_THRESHOLD) return
    const domain = emailDomain(address)
    const covered = this.deps.repo.listRules(accountId).some(
      (rule) =>
        rule.targetFolder === folder &&
        ((rule.matchType === 'sender' && rule.matchValue === address) ||
          (rule.matchType === 'domain' && rule.matchValue === domain))
    )
    if (covered) return
    const seenKey = `${accountId}\u0000${address}\u0000${folder}`
    if (this.offeredRules.has(seenKey)) return
    this.offeredRules.add(seenKey)
    this.deps.emit('sort:rule-offer', {
      accountId,
      matchType: 'sender',
      matchValue: address,
      targetFolder: folder,
      count: history.count
    })
  }

  async undoMove(accountId: string, moveId: number): Promise<void> {
    const move = this.deps.repo.getMove(moveId)
    if (!move) throw new Error('Move not found')
    if (move.undone) throw new Error('This move was already undone')
    if (move.accountId !== accountId) throw new Error('Move belongs to another account')
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect to undo this move')
    const pairs: Array<[number, number]> = []
    if (move.copyUidMap?.length) {
      for (const [sourceUid, destUid] of move.copyUidMap) pairs.push([destUid, sourceUid])
    }
    const destUids = move.copyUidMap?.map((p) => p[1]) ?? []
    if (destUids.length) {
      await runtime.provider.move(move.targetFolder, destUids, move.sourceFolder)
      this.deps.repo.moveCachedMapped(accountId, move.targetFolder, move.sourceFolder, pairs)
    }
    this.deps.repo.markMoveUndone(moveId)
    this.deps.emit('mail:updated', { accountId })
  }

  listOutbox(accountId: string): OutboxItem[] {
    return this.deps.repo.listOutboxItems(accountId)
  }

  async retryOutboxItem(accountId: string, id: number): Promise<OutboxItem[]> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const item = this.deps.repo.getOutboxItem(accountId, id)
    if (!item) throw new Error('Queued action not found')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect to retry queued actions')
    this.deps.repo.resetOutbox(id, this.deps.clock.now())
    await this.replayOutbox(accountId, id)
    return this.deps.repo.listOutboxItems(accountId)
  }

  async retryAllOutbox(accountId: string): Promise<OutboxItem[]> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect to retry queued actions')
    const items = this.deps.repo.listOutboxItems(accountId)
    for (const item of items) this.deps.repo.resetOutbox(item.id, this.deps.clock.now())
    await this.replayOutbox(accountId)
    return this.deps.repo.listOutboxItems(accountId)
  }

  cancelOutboxItem(accountId: string, id: number): OutboxItem[] {
    const item = this.deps.repo.getOutboxItem(accountId, id)
    if (!item) throw new Error('Queued action not found')
    this.deps.repo.deleteOutbox(id)
    this.deps.emit('mail:queued', { accountId, count: this.deps.repo.pendingCount(accountId) })
    return this.deps.repo.listOutboxItems(accountId)
  }

  private async replayOutbox(accountId: string, onlyId?: number): Promise<void> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) return
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) return
    const pending = this.deps.repo
      .listOutbox(accountId)
      .filter((item) => onlyId == null || item.id === onlyId)
    for (const item of pending) {
      try {
        const payload = item.payload as Record<string, unknown>
        if (item.op === 'move') {
          await this.executeMove(
            runtime,
            String(payload.from),
            String(payload.to),
            payload.uids as number[]
          )
        } else if (item.op === 'flags') {
          await runtime.provider.setFlags(
            String(payload.folderPath),
            payload.uids as number[],
            payload.flags as Partial<MessageFlags>
          )
        }
        this.deps.repo.markOutbox(item.id, 'done', null, this.deps.clock.now())
      } catch (err) {
        this.deps.repo.markOutbox(
          item.id,
          'error',
          err instanceof Error ? err.message : 'failed',
          this.deps.clock.now()
        )
        this.deps.emit('mail:outbox-error', {
          accountId,
          error: err instanceof Error ? err.message : 'Action could not be replayed'
        })
        break
      }
    }
    this.deps.emit('mail:queued', { accountId, count: this.deps.repo.pendingCount(accountId) })
  }

  // -------------------------------------------------------------------- send

  async emptyTrash(accountId: string): Promise<{ deleted: number }> {
    return this.emptySpecialFolder(accountId, 'trash', 'Trash')
  }

  async emptyJunk(accountId: string): Promise<{ deleted: number }> {
    return this.emptySpecialFolder(accountId, 'junk', 'Junk')
  }

  private async emptySpecialFolder(
    accountId: string,
    specialUse: 'trash' | 'junk',
    label: string
  ): Promise<{ deleted: number }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) {
      throw new Error(`Reconnect before emptying ${label}`)
    }
    const folders = this.deps.repo.listFolders(accountId)
    const folder =
      findSpecialUse(folders, specialUse) ??
      folders.find((candidate) => new RegExp(`^${label}$`, 'i').test(candidate.name))
    if (!folder) throw new Error(`This account has no ${label} folder`)
    const deleted = await runtime.provider.emptyMailbox(folder.path)
    this.deps.repo.resetFolder(accountId, folder.path)
    this.deps.repo.updateFolderState(accountId, folder.path, { total: 0, unread: 0 })
    this.deps.emit('mail:updated', { accountId })
    return { deleted }
  }

  private async collectAttachments(input: {
    attachmentPaths?: string[]
    remoteAttachments?: RemoteAttachmentRef[]
  }): Promise<Array<{ filename: string; content: Uint8Array; contentType: string }>> {
    const attachments: Array<{ filename: string; content: Uint8Array; contentType: string }> = []
    for (const filePath of input.attachmentPaths ?? []) {
      const { readFile } = await import('node:fs/promises')
      const { basename } = await import('node:path')
      const content = await readFile(filePath)
      attachments.push({
        filename: basename(filePath),
        content: new Uint8Array(content),
        contentType: 'application/octet-stream'
      })
    }
    for (const ref of input.remoteAttachments ?? []) {
      const file = await this.getAttachment(ref.accountId, ref.folderPath, ref.uid, ref.attachmentId)
      attachments.push({
        filename: ref.filename || file.filename,
        content: file.content,
        contentType: ref.mimeType || file.mimeType
      })
    }
    return attachments
  }

  async saveDraft(
    accountId: string,
    input: {
      draftUid?: number
      draftFolderPath?: string
      to: string[]
      cc?: string[]
      bcc?: string[]
      subject: string
      text: string
      inReplyTo?: string
      references?: string[]
      attachmentPaths?: string[]
      remoteAttachments?: RemoteAttachmentRef[]
      requestReadReceipt?: boolean
    }
  ): Promise<{ uid?: number; folderPath: string }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    if (!(await this.ensureConnected(runtime))) throw new Error('Reconnect before saving a draft')
    const folders = this.deps.repo.listFolders(accountId)
    const drafts =
      findSpecialUse(folders, 'drafts') ?? folders.find((folder) => /^drafts$/i.test(folder.name))
    if (!drafts) throw new Error('This account has no Drafts folder')
    const attachments = await this.collectAttachments(input)
    const raw = await composeRawMessage({
      from: account.email,
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      subject: input.subject,
      text: input.text,
      inReplyTo: input.inReplyTo,
      references: input.references,
      // Kept in the draft so reopening it preserves the receipt request and Bcc.
      ...(input.requestReadReceipt
        ? { headers: { 'Disposition-Notification-To': account.email } }
        : {}),
      keepBcc: true,
      attachments
    })
    const appended = await runtime.provider.append(drafts.path, raw, ['\\Draft', '\\Seen'])
    if (input.draftUid && input.draftFolderPath) {
      try {
        await runtime.provider.setFlags(input.draftFolderPath, [input.draftUid], { deleted: true })
        await runtime.provider.expungeUids(input.draftFolderPath, [input.draftUid])
        this.deps.repo.deleteMessages(accountId, input.draftFolderPath, [input.draftUid])
      } catch (err) {
        this.deps.logger.warn('old draft could not be removed', {
          accountId,
          reason: err instanceof Error ? err.message : 'unknown'
        })
      }
    }
    await this.syncAccount(accountId, [drafts.path])
    return { uid: appended.uid, folderPath: drafts.path }
  }

  async sendMessage(
    accountId: string,
    input: {
      to: string[]
      cc?: string[]
      bcc?: string[]
      subject: string
      text: string
      inReplyTo?: string
      references?: string[]
      attachmentPaths?: string[]
      remoteAttachments?: RemoteAttachmentRef[]
      draftUid?: number
      draftFolderPath?: string
      requestReadReceipt?: boolean
      requestDeliveryReceipt?: boolean
    }
  ): Promise<{ messageId: string }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const runtime = await this.runtimeFor(account)
    const to = input.to.map((a) => ({ address: a.trim() })).filter((a) => /^[^@\s]+@[^@\s]+$/.test(a.address))
    if (!to.length) throw new Error('Add at least one valid recipient')
    const attachments = await this.collectAttachments(input)
    const message: OutgoingMessage = {
      accountId,
      from: { address: account.email, name: account.displayName },
      to,
      cc: input.cc?.map((a) => ({ address: a })),
      bcc: input.bcc?.map((a) => ({ address: a })),
      subject: input.subject,
      text: input.text,
      inReplyTo: input.inReplyTo,
      references: input.references,
      ...(input.requestReadReceipt
        ? { headers: { 'Disposition-Notification-To': account.email } }
        : {}),
      ...(input.requestDeliveryReceipt ? { deliveryReceipt: true } : {}),
      attachments
    }
    const auth: SmtpAuthProvider = {
      getToken: () => runtime.manager.getAccessToken(),
      refresh: () => runtime.manager.refreshNow()
    }
    const smtp = this.deps.createSmtp(account, auth)
    let sent: { messageId: string; raw: Uint8Array }
    try {
      sent = await smtp.send(message, account.username ?? account.email)
    } catch (err) {
      if (err instanceof SmtpSendError && err.authFailure) {
        runtime.needsReauth = true
        this.deps.emit('auth:needs-reauth', { accountId, message: 'Sending failed: sign in again.' })
      }
      throw err
    }
    // Gmail and Microsoft save sent mail automatically. Demo and generic IMAP
    // servers do not, so append to the Sent folder for those.
    if ((account.provider === 'demo' || account.provider === 'imap') && (await this.ensureConnected(runtime))) {
      try {
        const sentFolder = findSpecialUse(this.deps.repo.listFolders(accountId), 'sent')?.path ?? 'Sent'
        await runtime.provider.append(sentFolder, sent.raw, ['\\Seen'])
      } catch {
        /* the message was sent; failing to copy is not fatal */
      }
    }
    if (input.draftUid && input.draftFolderPath) {
      try {
        const draftRuntime = runtime
        await draftRuntime.provider.setFlags(input.draftFolderPath, [input.draftUid], { deleted: true })
        await draftRuntime.provider.expungeUids(input.draftFolderPath, [input.draftUid])
        this.deps.repo.deleteMessages(accountId, input.draftFolderPath, [input.draftUid])
      } catch (err) {
        this.deps.logger.warn('sent draft could not be removed', {
          accountId,
          reason: err instanceof Error ? err.message : 'unknown'
        })
      }
    }
    this.deps.emit('mail:updated', { accountId })
    return { messageId: sent.messageId }
  }

  /** Sends an RFC 8098 read receipt after the user explicitly confirms it. */
  async sendReadReceipt(
    accountId: string,
    folderPath: string,
    uid: number,
    confirm: boolean
  ): Promise<{ sent: boolean; to: string }> {
    if (!confirm) throw new Error('Sending a read receipt needs confirmation')
    if (this.deps.settings.get().readReceipts === 'never') {
      throw new Error('Read receipts are turned off in Settings')
    }
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const row = this.deps.repo.getMessageRow(accountId, folderPath, uid)
    if (!row) throw new Error('Message not found')
    const request = parseReadReceiptRequest(parseHeaders(row.headers_json))
    if (!request.requested) throw new Error('The sender did not request a read receipt')
    if (this.deps.repo.hasReadReceipt(accountId, folderPath, uid)) {
      throw new Error('A read receipt was already sent for this message')
    }
    const sender = (JSON.parse(row.from_json) as MailAddress[])[0]?.address
    if (!sender) throw new Error('The sender address is missing')
    // Never send to an arbitrary third party supplied only by headers: the
    // receipt goes back to the message's From address.
    const to = sender
    const raw = composeDispositionNotification({
      from: account.email,
      to,
      subject: `Read receipt: ${row.subject || '(no subject)'}`,
      originalMessageId: row.message_id,
      originalSubject: row.subject,
      originalDate: row.date
    })
    const runtime = await this.runtimeFor(account)
    const auth: SmtpAuthProvider = {
      getToken: () => runtime.manager.getAccessToken(),
      refresh: () => runtime.manager.refreshNow()
    }
    const smtp = this.deps.createSmtp(account, auth)
    await smtp.send(
      {
        accountId,
        from: { address: account.email, name: account.displayName },
        to: [{ address: to }],
        subject: `Read receipt: ${row.subject || '(no subject)'}`,
        text: '',
        raw
      },
      account.username ?? account.email
    )
    this.deps.repo.markReadReceipt(accountId, folderPath, uid, this.deps.clock.now())
    this.deps.emit('mail:updated', { accountId })
    return { sent: true, to }
  }

  // ------------------------------------------------------------------ search

  search(accountId: string | undefined, rawQuery: string, limit = 100): ReturnType<Repository['search']> {
    const query = parseSearchQuery(rawQuery)
    const match = hasTextFilter(query) ? toFtsMatch(query) : ''
    return this.deps.repo.search({
      accountId,
      match,
      inFolder: query.inFolder,
      unread: query.unread,
      hasAttachment: query.hasAttachment,
      before: query.before,
      after: query.after,
      isSubscription: query.isSubscription,
      isPromo: query.isPromo,
      list: query.list,
      tags: query.tags,
      limit
    })
  }

  // ----------------------------------------------------------- smart sorting

  suggest(accountId: string, folderPath: string, uids: number[]): ReturnType<typeof suggestFolders> {
    const history = this.deps.repo.loadHistory(accountId)
    const folders = this.deps.repo.listFolders(accountId).map((f) => f.path)
    const firstUid = uids[0]
    if (!firstUid) return []
    const row = this.deps.repo.getMessageRow(accountId, folderPath, firstUid)
    if (!row) return []
    const from = JSON.parse(row.from_json) as MailAddress[]
    const headers = parseHeaders(row.headers_json)
    const listId = listIdValue(headers)
    const refs = new Set<string>()
    for (const ref of (JSON.parse(row.refs || '[]') as string[]) ?? []) refs.add(ref)
    if (row.in_reply_to) refs.add(row.in_reply_to)
    if (row.message_id) refs.add(row.message_id)
    const threadFolders = refs.size
      ? this.deps.repo
          .listMessages({ accountId, limit: 200 })
          .filter((m) => refs.has(m.messageId))
          .map((m) => m.folderPath)
      : []
    return suggestFolders({
      from,
      listId,
      threadFolders,
      history,
      folders,
      now: this.deps.clock.now()
    })
  }

  /** Persists a user-triggered AI classification so the message can be regrouped. */
  setCategory(accountId: string, folderPath: string, uid: number, category: Category): void {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    if (!this.deps.repo.getFolder(accountId, folderPath)) throw new Error('Message folder not found')
    this.deps.repo.setClassification(
      accountId,
      folderPath,
      uid,
      category,
      1,
      ['llm'],
      CLASSIFIER_VERSION
    )
    // The assistant's category is also a local tag, so it is visible and can be
    // removed by hand without touching the server.
    this.deps.repo.addCategoryTag(accountId, folderPath, uid, category, this.deps.clock.now())
    this.deps.emit('mail:updated', { accountId })
  }

  async classifyInBackground(accountId: string): Promise<void> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) return
    const runtime = await this.runtimeFor(account)
    if (runtime.classifierRunning) return
    runtime.classifierRunning = true
    try {
      for (;;) {
        const rows = this.deps.repo.unclassifiedRows(accountId, CLASSIFIER_VERSION, 500)
        if (!rows.length) break
        for (const row of rows) {
          const headers = parseHeaders(row.headers_json)
          const result = classifyBulk({
            headers,
            subject: row.subject,
            from: JSON.parse(row.from_json) as MailAddress[],
            bodyText: row.snippet
          })
          this.deps.repo.setClassification(
            accountId,
            row.folder_path ?? '',
            row.uid,
            result.category,
            result.confidence,
            result.signals,
            CLASSIFIER_VERSION
          )
        }
        this.deps.emit('mail:classification-progress', { accountId, remaining: rows.length })
        await yieldToLoop()
        if (rows.length < 500) break
      }
      this.deps.emit('mail:updated', { accountId })
    } finally {
      runtime.classifierRunning = false
    }
  }

  subscriptions(accountId: string): Array<{
    name: string
    address: string
    count: number
    lastDate: number
    unread: number
    unreadShare: number
    approxPerMonth: number
    unsubscribeAvailable: boolean
    oneClick: boolean
    hasMailto: boolean
    hasHttps: boolean
    folderPath: string
    uid: number
    requestedAt?: number
    followUpDue: boolean
    followUpDays: number
  }> {
    const rows = this.deps.repo.subscriptionAggregates(accountId)
    const requested = new Map(
      this.deps.repo.listUnsubscribes(accountId).map((row) => [row.senderKey, row.requestedAt])
    )
    const followUpDays = this.deps.settings.get().unsubFollowUpDays
    const now = this.deps.clock.now()
    return rows.map((row) => {
      const messageRow = this.deps.repo.getMessageRow(accountId, row.folderPath, row.uid)
      const headers = parseHeaders(messageRow?.headers_json ?? null)
      const info = parseListUnsubscribe(headers)
      const ageDays = Math.max(1, (now - (row.firstDate || row.lastDate)) / 86_400_000)
      // Unsubscribes are stored under the prefixed history key (`sender:<address>`).
      const requestedAt = requested.get(senderHistoryKey(row.address))
      // A follow-up is due only when new mail arrived after the request and the
      // configured grace period has passed. Without both conditions the badge
      // would either nag immediately or repeat forever.
      const followUpDue = Boolean(
        requestedAt &&
          row.lastDate > requestedAt &&
          now - requestedAt >= followUpDays * 86_400_000
      )
      return {
        name: row.name || row.address,
        address: row.address,
        count: row.count,
        lastDate: row.lastDate,
        unread: row.unread,
        unreadShare: row.count ? row.unread / row.count : 0,
        approxPerMonth: Math.round((row.count / ageDays) * 30 * 10) / 10,
        unsubscribeAvailable: info.available,
        oneClick: info.oneClick,
        hasMailto: Boolean(info.mailto),
        hasHttps: Boolean(info.https),
        folderPath: row.folderPath,
        uid: row.uid,
        ...(requestedAt ? { requestedAt } : {}),
        followUpDue,
        followUpDays
      }
    })
  }

  listSenderMessages(accountId: string, address: string): ReturnType<Repository['listMessagesBySender']> {
    return this.deps.repo.listMessagesBySender(accountId, address)
  }

  async unsubscribe(
    accountId: string,
    folderPath: string,
    uid: number,
    method: 'oneClick' | 'mailto' | 'browser'
  ): Promise<{ ok: boolean; message: string }> {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const row = this.deps.repo.getMessageRow(accountId, folderPath, uid)
    if (!row) throw new Error('Message not found')
    const headers = parseHeaders(row.headers_json)
    const folders = this.deps.repo.listFolders(accountId)
    const junk = junkFolderName(folders)
    if (junk && folderPath === junk) {
      throw new Error('Unsubscribing from a message already in Junk confirms your address is live.')
    }
    const from = JSON.parse(row.from_json) as MailAddress[]
    const assessment = assessSender({ headers, from })
    if (assessment.severity === 'high') {
      throw new Error('This message looks suspicious. Unsubscribing could confirm your address to an attacker.')
    }
    const info = parseListUnsubscribe(headers)
    if (!info.available) throw new Error(info.reason ?? 'This sender offers no unsubscribe link')
    const unsubscribeKey = senderHistoryKeyFrom(from)
    if (method === 'oneClick') {
      if (!info.oneClick || !info.https) throw new Error('One-click unsubscribe is not offered by this sender')
      const response = await this.deps.http.request({
        url: info.https,
        method: 'POST',
        body: 'List-Unsubscribe=One-Click',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        timeoutMs: 10_000
      })
      if (response.status >= 400) throw new Error(`The sender rejected the request (${response.status})`)
      this.deps.repo.recordUnsubscribe(accountId, unsubscribeKey, method, this.deps.clock.now())
      return { ok: true, message: 'Unsubscribe request sent.' }
    }
    if (method === 'mailto') {
      if (!info.mailto) throw new Error('This sender offers no mailto unsubscribe')
      const parsed = parseMailtoUnsubscribe(info.mailto)
      if (!parsed) throw new Error('The mailto unsubscribe link is malformed')
      await this.sendMessage(accountId, {
        to: parsed.to,
        subject: parsed.subject ?? 'unsubscribe',
        text: parsed.body ?? 'unsubscribe'
      })
      this.deps.repo.recordUnsubscribe(accountId, unsubscribeKey, method, this.deps.clock.now())
      return { ok: true, message: 'Unsubscribe email sent.' }
    }
    if (!info.https) throw new Error('No unsubscribe link is available')
    await this.deps.openExternal(info.https)
    this.deps.repo.recordUnsubscribe(accountId, unsubscribeKey, method, this.deps.clock.now())
    return { ok: true, message: 'Opened the sender’s unsubscribe page in your browser.' }
  }

  resetSortingData(accountId: string): void {
    this.offeredRules.clear()
    this.deps.repo.resetSortingData(accountId)
    this.deps.emit('mail:updated', { accountId })
  }

  clearCache(): void {
    this.deps.repo.clearCache()
    this.deps.inlineCache.clear()
    this.deps.emit('mail:updated', {})
  }

  /** Enforces the user's local-cache cap (STORE-03). */
  enforceCacheCap(): ReturnType<Repository['enforceCacheCap']> | null {
    const capMb = this.deps.settings.get().cacheCapMb
    if (!capMb) return null
    const result = this.deps.repo.enforceCacheCap(capMb * 1024 * 1024)
    if (result.clearedBodies || result.removedMessages) {
      this.deps.logger.info('local cache trimmed to cap', {
        beforeBytes: result.beforeBytes,
        afterBytes: result.afterBytes,
        clearedBodies: result.clearedBodies,
        removedMessages: result.removedMessages,
        vacuumed: result.vacuumed
      })
      this.deps.emit('mail:updated', {})
    }
    return result
  }

  // ------------------------------------------------------------------- rules

  listRules(accountId: string): MailRule[] {
    return this.deps.repo.listRules(accountId)
  }

  addRule(accountId: string, input: RuleInput): MailRule {
    const account = this.deps.repo.getAccount(accountId)
    if (!account) throw new Error('Unknown account')
    const validation = validateRuleInput(input)
    if (!validation.ok || !validation.value) throw new Error(validation.error ?? 'Invalid rule')
    const folders = this.deps.repo.listFolders(accountId)
    const target = folders.find((folder) => folder.path === input.targetFolder)
    if (!target) throw new Error('Choose an existing destination folder')
    if (target.specialUse === 'inbox') throw new Error('Rules must move mail to a folder other than Inbox')
    const targetFolder = target.path
    const existing = this.deps.repo
      .listRules(accountId)
      .find(
        (rule) =>
          rule.matchType === input.matchType &&
          rule.matchValue === validation.value &&
          rule.targetFolder === targetFolder
      )
    if (existing) throw new Error('That rule already exists')
    const id = this.deps.repo.addRule(
      accountId,
      input.matchType,
      validation.value,
      targetFolder,
      this.deps.clock.now()
    )
    this.deps.logger.info('rule created', {
      accountId,
      ruleId: id,
      matchType: input.matchType,
      targetFolder
    })
    const rule = this.deps.repo.getRule(accountId, id)
    if (!rule) throw new Error('Could not save the rule')
    return rule
  }

  setRuleEnabled(accountId: string, id: number, enabled: boolean): MailRule {
    const rule = this.deps.repo.getRule(accountId, id)
    if (!rule) throw new Error('Rule not found')
    this.deps.repo.setRuleEnabled(accountId, id, enabled)
    this.deps.logger.info('rule state changed', { accountId, ruleId: id, enabled })
    return { ...rule, enabled }
  }

  updateRule(accountId: string, id: number, input: RuleInput): MailRule {
    const existing = this.deps.repo.getRule(accountId, id)
    if (!existing) throw new Error('Rule not found')
    const validation = validateRuleInput(input)
    if (!validation.ok || !validation.value) throw new Error(validation.error ?? 'Invalid rule')
    const target = this.deps.repo
      .listFolders(accountId)
      .find((folder) => folder.path === input.targetFolder)
    if (!target) throw new Error('Choose an existing destination folder')
    if (target.specialUse === 'inbox') throw new Error('Rules must move mail to a folder other than Inbox')
    const duplicate = this.deps.repo
      .listRules(accountId)
      .find(
        (rule) =>
          rule.id !== id &&
          rule.matchType === input.matchType &&
          rule.matchValue === validation.value &&
          rule.targetFolder === target.path
      )
    if (duplicate) throw new Error('That rule already exists')
    this.deps.repo.updateRule(accountId, id, input.matchType, validation.value, target.path)
    this.deps.logger.info('rule updated', {
      accountId,
      ruleId: id,
      matchType: input.matchType,
      targetFolder: target.path
    })
    return {
      ...existing,
      matchType: input.matchType,
      matchValue: validation.value,
      targetFolder: target.path
    }
  }

  deleteRule(accountId: string, id: number): void {
    const rule = this.deps.repo.getRule(accountId, id)
    if (!rule) throw new Error('Rule not found')
    this.deps.repo.deleteRule(accountId, id)
    this.deps.logger.info('rule deleted', { accountId, ruleId: id })
  }

  private async applyRules(accountId: string): Promise<void> {
    const rules = this.deps.repo.listRules(accountId).filter((r) => r.enabled)
    if (!rules.length) return
    const account = this.deps.repo.getAccount(accountId)
    if (!account) return
    const runtime = await this.runtimeFor(account)
    if (!runtime.connected) return
    const folders = this.deps.repo.listFolders(accountId)
    const inbox = findSpecialUse(folders, 'inbox')?.path ?? 'INBOX'
    const messages = this.deps.repo.listMessages({ accountId, folderPath: inbox, limit: MAX_INITIAL })
    const moved = new Set<number>()
    for (const rule of rules) {
      if (!folders.some((folder) => folder.path === rule.targetFolder)) {
        this.deps.logger.warn('rule target folder is missing', {
          ruleId: rule.id,
          targetFolder: rule.targetFolder
        })
        continue
      }
      const matches = messages.filter(
        (message) =>
          !moved.has(message.uid) &&
          message.from.some((sender) => ruleMatches(rule, sender.address, emailDomain))
      )
      if (!matches.length) continue
      try {
        const result = await this.executeMove(
          runtime,
          inbox,
          rule.targetFolder,
          matches.map((message) => message.uid),
          false
        )
        for (const message of matches) moved.add(message.uid)
        this.deps.logger.info('rule applied', {
          accountId,
          ruleId: rule.id,
          targetFolder: rule.targetFolder,
          count: result.count,
          moveId: result.moveId
        })
      } catch (err) {
        this.deps.logger.warn('rule could not be applied', {
          ruleId: rule.id,
          reason: err instanceof Error ? err.message : 'unknown'
        })
      }
    }
  }

  // --------------------------------------------------------------- shutdown

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    for (const runtime of this.runtimes.values()) {
      this.clearReconnect(runtime)
      await this.stopIdle(runtime)
      await runtime.provider.close().catch(() => {})
    }
    this.runtimes.clear()
  }
}
