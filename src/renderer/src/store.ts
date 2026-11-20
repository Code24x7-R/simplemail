import { create } from 'zustand'
import type {
  Account,
  AuthProgress,
  MessageFlags,
  AppSettings,
  Category,
  Folder,
  FolderSuggestion,
  MessageDetail,
  MessageSummary,
  RemoteAttachmentRef
} from '@shared/types'
import type { EventChannel } from '@shared/api'
import { invoke, errorMessage } from './lib/api'
import { playNewMailChime } from './lib/sound'
import { mergeClientSettings } from '@shared/settings-defaults'
import { folderLeaf, isPathInside } from '@shared/mail/folders'
import { buildReplyQuote } from '@shared/mail/reply'
import { dedupeAddresses, parseAddressList } from '@shared/mail/addresses'
import { partitionAttachments } from '@shared/mail/attachments'
import { normalizeTag } from '@shared/mail/tags'

export interface AppInfo {
  version: string
  edition: string
  dataDir: string
  vaultAvailable: boolean
  demo: boolean
  platform: string
  blockedRequests: number
  settings: AppSettings
  llmKeySet: boolean
  oauthSecretsSet: { google: boolean; microsoft: boolean }
}

export interface ArchiveInfo {
  id: string
  name: string
  sourcePath: string
  mode: 'import' | 'attach'
  pstFormat: string
  totalMessages: number
  mailMessages: number
  skipped: Record<string, number>
  createdAt: number
  complete: boolean
  available: boolean
}

export interface SubscriptionRow {
  name: string
  address: string
  count: number
  lastDate: number
  unread: number
  unreadShare: number
  approxPerMonth: number
  unsubscribeAvailable: boolean
  oneClick: boolean
  hasMailto?: boolean
  hasHttps?: boolean
  folderPath: string
  uid: number
  /** When this sender was last asked to unsubscribe (local history). */
  requestedAt?: number
  /** New mail arrived after the request and the grace period has elapsed. */
  followUpDue?: boolean
  followUpDays?: number
}

export type Target =
  | { kind: 'mail'; accountId: string; folderPath: string; name: string }
  | { kind: 'archive'; archiveId: string; folderPath: string; name: string }
  | { kind: 'virtual'; view: 'subscriptions' | 'promotions' }

export type SearchScope = 'this-account' | 'this-archive' | 'all-archives' | 'everything'
export type ListFilter = 'all' | 'unread' | 'starred' | 'attachments'
export type ListSort = 'newest' | 'oldest' | 'sender' | 'subject'

export interface SelectionRef {
  uid: number
  folderPath: string
  accountId?: string
}

export interface MoveSelection {
  from: string
  uids: number[]
  suggestions: FolderSuggestion[]
  /** Folder-aware groups for a selection that spans conversations/folders. */
  groups?: Array<{ from: string; uids: number[] }>
  /** Total messages in the move, which can exceed uids.length across folders. */
  count?: number
}

function refKey(ref: SelectionRef): string {
  return selectionKeyFor(ref)
}

export function selectionKeyFor(message: Pick<MessageSummary, 'uid' | 'folderPath'>): string {
  return `${message.folderPath}\u0000${message.uid}`
}

function refsForMessages(messages: MessageSummary[]): SelectionRef[] {
  return messages.map((message) => ({
    uid: message.uid,
    folderPath: message.folderPath,
    ...(message.accountId ? { accountId: message.accountId } : {})
  }))
}

function uniqueSelectionRefs(refs: SelectionRef[]): SelectionRef[] {
  const seen = new Set<string>()
  const result: SelectionRef[] = []
  for (const ref of refs) {
    const key = refKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(ref)
  }
  return result
}

/** Fallback to uid-only state for callers/tests that predate folder-aware selection. */
export function selectionIncludes(
  selection: { selectedRefs: SelectionRef[]; selectedUids: number[] },
  message: Pick<MessageSummary, 'uid' | 'folderPath'>
): boolean {
  if (selection.selectedRefs.length) {
    return selection.selectedRefs.some(
      (ref) => ref.uid === message.uid && ref.folderPath === message.folderPath
    )
  }
  return selection.selectedUids.includes(message.uid)
}

function groupRefsByFolder(refs: SelectionRef[]): Array<{ folderPath: string; uids: number[] }> {
  const groups = new Map<string, number[]>()
  for (const ref of uniqueSelectionRefs(refs)) {
    const list = groups.get(ref.folderPath) ?? []
    list.push(ref.uid)
    groups.set(ref.folderPath, list)
  }
  return [...groups].map(([folderPath, uids]) => ({ folderPath, uids }))
}

/** Attached PSTs are browsed in place, so filtering would rescan the file. */
function effectiveListFilter(
  target: Target | null,
  filter: ListFilter,
  archives: ArchiveInfo[]
): ListFilter {
  if (target?.kind === 'archive' && archives.find((a) => a.id === target.archiveId)?.mode === 'attach') {
    return 'all'
  }
  return filter
}

function effectiveListSort(target: Target | null, sort: ListSort, archives: ArchiveInfo[]): ListSort {
  if (target?.kind === 'archive' && archives.find((a) => a.id === target.archiveId)?.mode === 'attach') {
    return 'newest'
  }
  return sort
}

interface MessageCacheEntry {
  messages: MessageSummary[]
  total: number
  updatedAt: number
}

const MESSAGE_CACHE_LIMIT = 24

function messageCacheKey(target: Target | null, filter: ListFilter, sort: ListSort): string | null {
  if (!target || target.kind === 'virtual') return null
  if (target.kind === 'mail') {
    return `mail\u0000${target.accountId}\u0000${target.folderPath}\u0000${filter}\u0000${sort}`
  }
  return `archive\u0000${target.archiveId}\u0000${target.folderPath}\u0000${filter}\u0000${sort}`
}

function rememberMessages(
  cache: Record<string, MessageCacheEntry>,
  key: string,
  entry: MessageCacheEntry
): Record<string, MessageCacheEntry> {
  const next = { ...cache, [key]: entry }
  const keys = Object.keys(next)
  if (keys.length <= MESSAGE_CACHE_LIMIT) return next
  keys
    .sort((a, b) => next[a].updatedAt - next[b].updatedAt)
    .slice(0, keys.length - MESSAGE_CACHE_LIMIT)
    .forEach((oldKey) => delete next[oldKey])
  return next
}

function searchParams(
  target: Target | null,
  scope: SearchScope,
  query: string,
  fallbackAccountId: string | null
): {
  accountId?: string
  archiveId?: string
  query: string
  scope: SearchScope
  limit: number
} {
  const accountId =
    scope === 'this-account'
      ? target?.kind === 'mail'
        ? target.accountId
        : (fallbackAccountId ?? undefined)
      : undefined
  const archiveId =
    scope === 'this-archive' && target?.kind === 'archive' ? target.archiveId : undefined
  return { accountId, archiveId, query, scope, limit: 200 }
}

export interface ToastOptions {
  /**
   * Stable identity for a *condition* toast (auth needed, sync failed). A later
   * toast with the same key replaces it instead of stacking a duplicate.
   */
  key?: string
  /** Keep the toast until it is resolved or dismissed by the user. */
  sticky?: boolean
  durationMs?: number
}

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'success'
  message: string
  actionLabel?: string
  action?: () => void
  key?: string
  sticky?: boolean
  /** Auto-dismiss delay actually scheduled for this toast (absent when sticky). */
  durationMs?: number
}

export interface ComposeDraft {
  /** Account that owns this compose window and its local draft. */
  accountId: string
  /** Identifies this compose session so late saves cannot touch a newer window. */
  sessionId?: string
  /** True when there are changes not yet written to the server draft. */
  dirty?: boolean
  mode: 'new' | 'reply' | 'replyAll' | 'forward'
  to: string
  cc: string
  /** Blind recipients. Never rendered as a message header by the SMTP path. */
  bcc?: string
  subject: string
  text: string
  inReplyTo?: string
  references?: string[]
  attachments: string[]
  remoteAttachments: RemoteAttachmentRef[]
  /** Adds Disposition-Notification-To so the recipient is asked to confirm reading. */
  requestReadReceipt?: boolean
  /**
   * Asks the SMTP server for a delivery-status notification (DSN, RFC 3461).
   * Servers that do not advertise DSN ignore the request.
   */
  requestDeliveryReceipt?: boolean
  /** Name of the selected signature template, if any. */
  signatureName?: string
  draftUid?: number
  draftFolderPath?: string
  source?: MessageDetail
}

export interface FolderDialog {
  mode: 'create' | 'rename'
  parentPath?: string
  path?: string
  initialName: string
}

export interface ImportState {
  path: string | null
  starting: boolean
  scan: {
    format: string
    folders: Array<{
      path: string
      messageCount: number
      mailCount: number
      mailFolder?: boolean
      excludeByDefault?: boolean
    }>
    totalMessages: number
    mailMessages: number
    skippedClasses: Record<string, number>
    totalBytes: number
    estimatedSeconds: number
    warnings?: string[]
    skippedFolders?: string[]
  } | null
  archiveId: string | null
  progress: {
    foldersDone: number
    foldersTotal: number
    messagesTotal?: number
    messagesImported: number
    messagesSkipped: number
    duplicates: number
    failed: number
    bytes: number
    currentFolder?: string
  } | null
  error: string | null
}

interface State {
  ready: boolean
  info: AppInfo | null
  settings: AppSettings
  llmKeySet: boolean
  oauthSecretsSet: { google: boolean; microsoft: boolean }
  /** Latest OAuth phase shown by the add/re-auth UI. */
  authProgress: AuthProgress | null
  accounts: Account[]
  accountId: string | null
  folders: Folder[]
  /** Last known folder tree per account, used to avoid a blank/flash on switch. */
  foldersByAccount: Record<string, Folder[]>
  /** Bounded last-known message window per target/filter/sort. Search is never cached. */
  messageCache: Record<string, MessageCacheEntry>
  archives: ArchiveInfo[]
  target: Target | null
  messages: MessageSummary[]
  total: number
  selectedUid: number | null
  selectedUids: number[]
  /** Folder-aware selection; uids alone are not unique across folders. */
  selectedRefs: SelectionRef[]
  selectionAnchor: number | null
  /** True when selection came from checkboxes/modifiers (show bulk UI, never auto-open). */
  bulkSelecting: boolean
  /** Cross-folder conversation members for the current list (threading on). */
  threadMembers: MessageSummary[]
  /** Thread keys expanded inline in the message list. */
  expandedThreads: string[]
  detail: MessageDetail | null
  loadingMessages: boolean
  /** True while an older page is being appended by loadMoreMessages(). */
  loadingMoreMessages: boolean
  loadingDetail: boolean
  search: string
  searchScope: SearchScope
  listFilter: ListFilter
  listSort: ListSort
  searching: boolean
  view: 'mail' | 'subscriptions' | 'promotions' | 'settings' | 'about'
  folderDialog: FolderDialog | null
  imapDialog: { mode: 'add' } | { mode: 'reauth'; accountId: string } | null
  /** Most recently used move destinations for the current account. */
  mruFolders: string[]
  subscriptions: SubscriptionRow[]
  /** Tag names for the current account with cached-message counts. */
  tags: Array<{ tag: string; count: number }>
  promotionMessages: MessageSummary[]
  promotionTotal: number
  promotionsLoading: boolean
  queueCount: number
  syncProgress: { folder: string; done: number; total: number } | null
  toasts: Toast[]
  compose: ComposeDraft | null
  draftSaving: boolean
  draftSyncError: string | null
  move: MoveSelection | null
  importState: ImportState
  llmBusy: boolean
  llmOutput: string
  llmKind: string | null
  needsReauth: Record<string, boolean>
  /** New unread INBOX arrivals per account since that account was opened. */
  accountNewMail: Record<string, number>
  lastMoveIds: number[]
  expandedArchiveId: string | null
  archiveToRemove: ArchiveInfo | null

  init(): Promise<void>
  refreshAll(): Promise<void>
  selectAccount(id: string): Promise<void>
  setFolders(folders: Folder[]): void
  selectTarget(target: Target): Promise<void>
  openMessage(uid: number, folderPath?: string): Promise<void>
  closeMessage(): void
  toggleSelected(uid: number, folderPath?: string): void
  selectMessages(messages: MessageSummary[], selected?: boolean): void
  selectRange(uid: number): void
  selectAllLoaded(): void
  startSelection(): void
  clearSelection(): void
  toggleThreadExpanded(threadKey: string): void
  loadThreadMembers(): Promise<void>
  reloadMessages(): Promise<void>
  loadMoreMessages(): Promise<void>
  runSearch(query: string): Promise<void>
  clearSearch(): Promise<void>
  setSearchScope(scope: SearchScope): Promise<void>
  setListFilter(filter: ListFilter): Promise<void>
  setListSort(sort: ListSort): Promise<void>
  setView(view: State['view']): Promise<void>
  openFolderDialog(dialog: FolderDialog): void
  closeFolderDialog(): void
  openImapDialog(mode: 'add' | 'reauth', accountId?: string): void
  closeImapDialog(): void
  submitFolderDialog(name: string): Promise<boolean>
  deleteFolder(path: string, name: string): Promise<void>
  recordMruFolder(path: string): void
  setSettings(
    patch: Partial<AppSettings> & {
      llmApiKey?: string
      oauthClientSecrets?: Partial<Record<'google' | 'microsoft', string>>
    }
  ): Promise<void>
  syncNow(): Promise<void>
  openCompose(draft?: Partial<ComposeDraft>): void
  closeCompose(): void
  updateCompose(patch: Partial<ComposeDraft>): void
  applySignature(name: string): void
  sendCompose(): Promise<boolean>
  sendReceipt(silent?: boolean): Promise<void>
  saveDraftToServer(silent?: boolean): Promise<void>
  editDraft(detail: MessageDetail): void
  action(
    action: 'markRead' | 'markUnread' | 'star' | 'unstar' | 'delete' | 'archive',
    uids?: number[],
    folderPath?: string
  ): Promise<void>
  toggleRead(uids?: number[]): Promise<void>
  toggleStar(uids?: number[]): Promise<void>
  markAllRead(): Promise<void>
  openMove(uids?: number[]): Promise<void>
  closeMove(): void
  performMove(to: string): Promise<void>
  undoLastMove(): Promise<void>
  allowImages(scope: 'message' | 'sender'): Promise<void>
  runLlm(kind: 'summarize' | 'suggestReply' | 'classify'): Promise<void>
  insertLlmReply(): void
  clearLlm(): void
  loadSubscriptions(): Promise<void>
  openSenderMove(address: string): Promise<void>
  actionSender(address: string, action: 'archive' | 'delete' | 'junk'): Promise<void>
  loadTags(): Promise<void>
  addTag(tag: string): Promise<void>
  removeTag(tag: string): Promise<void>
  setTagFilter(tag: string | null): Promise<void>
  loadPromotions(): Promise<void>
  unsubscribe(row: SubscriptionRow, method: 'oneClick' | 'mailto' | 'browser'): Promise<void>
  reportJunk(uids?: number[], action?: 'junk' | 'notJunk'): Promise<void>
  reportNotJunk(uids?: number[]): Promise<void>
  emptyTrash(): Promise<void>
  emptyJunk(): Promise<void>
  pickPst(): Promise<void>
  scanPst(path: string): Promise<void>
  startImport(mode: 'import' | 'attach', folders?: string[]): Promise<void>
  cancelImport(): Promise<void>
  locateArchive(archive: ArchiveInfo): Promise<void>
  requestRemoveArchive(archive: ArchiveInfo, closeImport?: boolean): void
  cancelRemoveArchive(): void
  confirmRemoveArchive(): Promise<void>
  clearCache(): Promise<void>
  resetSortingData(): Promise<void>
  reauth(accountId: string, password?: string): Promise<void>
  removeAccount(accountId: string): Promise<void>
  toast(
    kind: Toast['kind'],
    message: string,
    actionLabel?: string,
    action?: () => void,
    options?: ToastOptions
  ): void
  dismissToast(id: number): void
  resolveToast(key: string): void
  handleEvent(channel: EventChannel, payload: any): void
}

const emptyImport: ImportState = {
  path: null,
  starting: false,
  scan: null,
  archiveId: null,
  progress: null,
  error: null
}
let toastId = 1
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()

function clearToastTimer(id: number): void {
  const timer = toastTimers.get(id)
  if (timer) clearTimeout(timer)
  toastTimers.delete(id)
}

function scheduleToastDismiss(
  id: number,
  kind: Toast['kind'],
  action: (() => void) | undefined,
  options: ToastOptions
): number | undefined {
  clearToastTimer(id)
  if (options.sticky) return undefined
  // Toasts that carry an action (e.g. "Create rule") used to live forever and
  // pile up in the corner. They now clear too, with a longer reading window.
  const duration =
    options.durationMs ?? (action ? 12_000 : kind === 'error' ? 9000 : 5000)
  toastTimers.set(
    id,
    setTimeout(() => {
      toastTimers.delete(id)
      useStore.getState().dismissToast(id)
    }, duration)
  )
  return duration
}
let reloadSequence = 0
const DRAFT_KEY_PREFIX = 'simplemail:draft:'
const RULE_OFFER_PREFIX = 'rule-offer:'
const RULE_OFFER_DISMISSED_KEY = 'simplemail:rule-offers-dismissed'

function loadDismissedRuleOffers(): Set<string> {
  try {
    const raw = localStorage.getItem(RULE_OFFER_DISMISSED_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Remembers a declined rule offer so repeated moves never nag again. */
function rememberRuleOfferDismissal(key: string): void {
  try {
    const dismissed = loadDismissedRuleOffers()
    dismissed.add(key)
    localStorage.setItem(RULE_OFFER_DISMISSED_KEY, JSON.stringify([...dismissed].slice(-200)))
  } catch {
    /* storage may be unavailable */
  }
}

function isRuleOfferDismissed(key: string): boolean {
  return loadDismissedRuleOffers().has(key)
}

function saveDraft(accountId: string, draft: ComposeDraft | null): void {
  try {
    const key = `${DRAFT_KEY_PREFIX}${accountId}`
    if (draft) localStorage.setItem(key, JSON.stringify(draft))
    else localStorage.removeItem(key)
  } catch {
    /* storage may be unavailable */
  }
}

function loadDraft(accountId: string): ComposeDraft | null {
  try {
    const raw = localStorage.getItem(`${DRAFT_KEY_PREFIX}${accountId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ComposeDraft
    return parsed && typeof parsed.text === 'string'
      ? {
          ...parsed,
          accountId,
          attachments: parsed.attachments ?? [],
          remoteAttachments: parsed.remoteAttachments ?? [],
          bcc: parsed.bcc ?? ''
        }
      : null
  } catch {
    return null
  }
}

/** Cheap structural comparison so sync updates do not re-render the folder tree. */
function folderSignature(folders: Folder[]): string {
  return folders
    .map((folder) =>
      [
        folder.path,
        folder.delimiter,
        folder.specialUse,
        [...folder.attributes].sort().join(','),
        folder.total ?? '',
        folder.unread ?? ''
      ].join('\u0000')
    )
    .sort()
    .join('\u0001')
}

const MRU_LIMIT = 5

function loadMru(accountId: string): string[] {
  try {
    const raw = localStorage.getItem(`simplemail:mru-folders:${accountId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string').slice(0, MRU_LIMIT) : []
  } catch {
    return []
  }
}

function saveMru(accountId: string, folders: string[]): void {
  try {
    localStorage.setItem(`simplemail:mru-folders:${accountId}`, JSON.stringify(folders))
  } catch {
    /* storage unavailable */
  }
}

const DRAFT_SYNC_DEBOUNCE_MS = 1500
let draftSyncTimer: ReturnType<typeof setTimeout> | null = null
let draftSyncChain: Promise<void> = Promise.resolve()

function clearDraftSyncTimer(): void {
  if (draftSyncTimer) {
    clearTimeout(draftSyncTimer)
    draftSyncTimer = null
  }
}

function hasDraftContent(draft: ComposeDraft): boolean {
  return Boolean(
    draft.to.trim() ||
      (draft.bcc ?? '').trim() ||
      draft.cc.trim() ||
      draft.subject.trim() ||
      draft.text.trim() ||
      draft.attachments.length ||
      draft.remoteAttachments.length
  )
}

function newComposeSessionId(): string {
  try {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

function signatureSuffix(text: string): string {
  return text.trim() ? `\n\n-- \n${text.trimEnd()}` : ''
}

function replySubject(subject: string): string {
  return /^\s*re:/i.test(subject) ? subject : `Re: ${subject}`
}

function forwardSubject(subject: string): string {
  return /^\s*(fwd|fw):/i.test(subject) ? subject : `Fwd: ${subject}`
}

/** Insert a generated reply above the existing body and quoted original. */
function prependReplyBody(existing: string, output: string): string {
  const body = existing.replace(/^\n+/, '')
  return body ? `${output}\n\n${body}` : output
}

function appendSignature(body: string, text: string): string {
  const suffix = signatureSuffix(text)
  return suffix ? `${body.trimEnd()}${suffix}` : body
}

function removeSignatureSuffix(body: string, text: string): string {
  const suffix = signatureSuffix(text)
  return suffix && body.endsWith(suffix) ? body.slice(0, -suffix.length) : body
}

export const useStore = create<State>((set, get) => ({
  ready: false,
  info: null,
  settings: mergeClientSettings({}),
  llmKeySet: false,
  oauthSecretsSet: { google: false, microsoft: false },
  authProgress: null,
  accounts: [],
  accountId: null,
  folders: [],
  foldersByAccount: {},
  messageCache: {},
  archives: [],
  target: null,
  messages: [],
  total: 0,
  selectedUid: null,
  selectedUids: [],
  selectedRefs: [],
  selectionAnchor: null,
  bulkSelecting: false,
  threadMembers: [],
  expandedThreads: [],
  detail: null,
  loadingMessages: false,
  loadingMoreMessages: false,
  loadingDetail: false,
  search: '',
  searchScope: 'this-account',
  listFilter: 'all',
  listSort: 'newest',
  searching: false,
  folderDialog: null,
  imapDialog: null,
  mruFolders: [],
  view: 'mail',
  subscriptions: [],
  tags: [],
  promotionMessages: [],
  promotionTotal: 0,
  promotionsLoading: false,
  queueCount: 0,
  syncProgress: null,
  toasts: [],
  compose: null,
  draftSaving: false,
  draftSyncError: null,
  move: null,
  importState: { ...emptyImport },
  llmBusy: false,
  llmOutput: '',
  llmKind: null,
  needsReauth: {},
  accountNewMail: {},
  lastMoveIds: [],
  expandedArchiveId: null,
  archiveToRemove: null,

  toast(kind, message, actionLabel, action, options = {}) {
    const existing = options.key
      ? get().toasts.find((t) => t.key === options.key)
      : get().toasts.find((t) => !t.key && t.kind === kind && t.message === message && !t.sticky)
    if (existing) {
      // Replace the condition instead of stacking a second copy. The timer is
      // restarted so the updated message gets the full reading time.
      clearToastTimer(existing.id)
      const durationMs = scheduleToastDismiss(existing.id, kind, action, options)
      set((s) => ({
        toasts: s.toasts.map((t) =>
          t.id === existing.id
            ? {
                ...t,
                kind,
                message,
                actionLabel,
                action,
                key: options.key ?? t.key,
                sticky: options.sticky ?? t.sticky,
                durationMs
              }
            : t
        )
      }))
      return
    }
    const id = toastId++
    const durationMs = scheduleToastDismiss(id, kind, action, options)
    set((s) => ({
      toasts: [
        ...s.toasts,
        { id, kind, message, actionLabel, action, key: options.key, sticky: options.sticky, durationMs }
      ]
    }))
  },

  dismissToast(id) {
    const toast = get().toasts.find((t) => t.id === id)
    clearToastTimer(id)
    if (toast?.key?.startsWith(RULE_OFFER_PREFIX)) rememberRuleOfferDismissal(toast.key)
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },

  resolveToast(key) {
    const ids = get()
      .toasts.filter((t) => t.key === key)
      .map((t) => t.id)
    for (const id of ids) {
      clearToastTimer(id)
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }
  },

  async init() {
    try {
      const info = (await invoke('app:info', {})) as AppInfo
      const accounts = ((await invoke('accounts:list', {})) as Account[]) ?? []
      const archives = ((await invoke('archives:list', {})) as ArchiveInfo[]) ?? []
      set({
        info,
        settings: mergeClientSettings(info.settings),
        llmKeySet: info.llmKeySet,
        oauthSecretsSet: info.oauthSecretsSet ?? { google: false, microsoft: false },
        accounts,
        archives,
        expandedArchiveId: archives[0]?.id ?? null,
        ready: true
      })
      if (accounts.length) {
        await get().selectAccount(accounts[0].id)
      }
    } catch (err) {
      set({ ready: true })
      get().toast('error', `SimpleMail could not load: ${errorMessage(err)}`)
    }
  },

  async refreshAll() {
    const { accountId, target } = get()
    const accounts = ((await invoke('accounts:list', {})) as Account[]) ?? []
    const archives = ((await invoke('archives:list', {})) as ArchiveInfo[]) ?? []
    set({ accounts, archives })
    if (accountId) {
      const folders = ((await invoke('mail:folders', { accountId })) as Folder[]) ?? []
      if (get().accountId === accountId) get().setFolders(folders)
      await get().loadTags()
    }
    if (target) await get().reloadMessages()
  },

  setFolders(folders) {
    const accountId = get().accountId
    if (!accountId) {
      set({ folders })
      return
    }
    const cached = get().foldersByAccount[accountId]
    if (cached && folderSignature(cached) === folderSignature(folders)) {
      if (get().folders !== cached) set({ folders: cached })
      return
    }
    const current = get().folders
    if (folderSignature(current) === folderSignature(folders)) {
      set((state) => ({
        folders: current,
        foldersByAccount: { ...state.foldersByAccount, [accountId]: current }
      }))
      return
    }
    set((state) => ({
      folders,
      foldersByAccount: { ...state.foldersByAccount, [accountId]: folders }
    }))
  },

  async selectAccount(id) {
    const previous = get()
    reloadSequence += 1
    const accountNewMail = { ...previous.accountNewMail }
    delete accountNewMail[id]
    const openCompose = previous.compose
    if (openCompose && (openCompose.accountId ?? previous.accountId) !== id) {
      const owner = openCompose.accountId ?? previous.accountId
      clearDraftSyncTimer()
      if (openCompose.dirty && hasDraftContent(openCompose)) void get().saveDraftToServer(true)
      if (owner) saveDraft(owner, openCompose)
      set({ compose: null })
    }
    const cachedFolders = previous.foldersByAccount[id] ?? []
    const cachedInbox = cachedFolders.find((folder) => folder.specialUse === 'inbox') ?? cachedFolders[0]
    const initialTarget: Target | null = cachedInbox
      ? { kind: 'mail', accountId: id, folderPath: cachedInbox.path, name: cachedInbox.name }
      : null
    const initialKey = messageCacheKey(initialTarget, previous.listFilter, previous.listSort)
    const cachedMessages = initialKey ? previous.messageCache[initialKey] : undefined
    set({
      accountId: id,
      folders: cachedFolders,
      target: initialTarget,
      messages: cachedMessages?.messages ?? [],
      total: cachedMessages?.total ?? 0,
      detail: null,
      selectedUid: null,
      selectedUids: [],
      selectedRefs: [],
      selectionAnchor: null,
      bulkSelecting: false,
      threadMembers: [],
      expandedThreads: [],
      mruFolders: loadMru(id),
      syncProgress: null,
      loadingMoreMessages: false,
      accountNewMail,
      view: 'mail'
    })
    try {
      let folders = previous.foldersByAccount[id] ?? []
      if (!folders.length) {
        folders = ((await invoke('mail:folders', { accountId: id })) as Folder[]) ?? []
        if (get().accountId !== id) return
        get().setFolders(folders)
      }
      const inbox = folders.find((f) => f.specialUse === 'inbox') ?? folders[0]
      if (inbox) {
        await get().selectTarget({ kind: 'mail', accountId: id, folderPath: inbox.path, name: inbox.name })
      }
      if (get().accountId !== id) return
      void get().loadTags()
      // Kick off a background sync; events refresh the list.
      void invoke('mail:sync', { accountId: id }).catch((err) =>
        get().toast('error', `Sync failed: ${errorMessage(err)}`, undefined, undefined, {
          key: `sync-error:${id}`
        })
      )
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async selectTarget(target) {
    const archiveMode =
      target.kind === 'archive'
        ? get().archives.find((archive) => archive.id === target.archiveId)?.mode
        : undefined
    const searchScope: SearchScope =
      target.kind === 'archive'
        ? archiveMode === 'attach'
          ? 'everything'
          : 'this-archive'
        : 'this-account'
    const filter = effectiveListFilter(target, get().listFilter, get().archives)
    const sort = effectiveListSort(target, get().listSort, get().archives)
    const cacheKey = messageCacheKey(target, filter, sort)
    const cached = cacheKey ? get().messageCache[cacheKey] : undefined
    const accountNewMail = { ...get().accountNewMail }
    if (
      target.kind === 'mail' &&
      get().folders.some(
        (folder) => folder.path === target.folderPath && folder.specialUse === 'inbox'
      )
    ) {
      delete accountNewMail[target.accountId]
    }
    set({
      target,
      accountNewMail,
      selectedUid: null,
      selectedUids: [],
      selectedRefs: [],
      selectionAnchor: null,
      bulkSelecting: false,
      detail: null,
      messages: cached?.messages ?? [],
      total: cached?.total ?? 0,
      threadMembers: [],
      expandedThreads: [],
      search: '',
      searchScope,
      searching: false,
      loadingMoreMessages: false,
      view: target.kind === 'virtual' ? 'subscriptions' : 'mail'
    })
    if (target.kind === 'virtual') {
      await get().loadSubscriptions()
      return
    }
    await get().reloadMessages()
  },

  async reloadMessages() {
    const { target, search } = get()
    const sequence = ++reloadSequence
    if (!target || target.kind === 'virtual') {
      set({ loadingMessages: false })
      return
    }
    const filter = effectiveListFilter(target, get().listFilter, get().archives)
    const sort = effectiveListSort(target, get().listSort, get().archives)
    const cacheKey = search.trim() ? null : messageCacheKey(target, filter, sort)
    set({ loadingMessages: true, loadingMoreMessages: false })
    try {
      if (search.trim()) {
        const result = (await invoke(
          'mail:search',
          searchParams(target, get().searchScope, search, get().accountId)
        )) as { messages: MessageSummary[] }
        if (sequence !== reloadSequence) return
        set({
          messages: result.messages,
          total: result.messages.length,
          threadMembers: [],
          loadingMessages: false
        })
        get().clearSelection()
        return
      }
      const payload =
        target.kind === 'mail'
          ? {
              accountId: target.accountId,
              folderPath: target.folderPath,
              offset: 0,
              limit: 300,
              filter,
              sort
            }
          : {
              archiveId: target.archiveId,
              folderPath: target.folderPath,
              offset: 0,
              limit: 300,
              filter,
              sort
            }
      const result = (await invoke('mail:list', payload)) as { messages: MessageSummary[]; total: number }
      if (sequence !== reloadSequence) return
      const available = new Set(result.messages.map((m) => m.uid))
      const targetFolder = target.folderPath
      // Cross-folder refs stay selected; only refs in the reloaded folder are
      // pruned when their message disappeared. uid-only legacy state is pruned
      // the old way.
      const currentRefs = get().selectedRefs
      const selectedRefs = currentRefs.length
        ? uniqueSelectionRefs(
            currentRefs.filter((ref) => ref.folderPath !== targetFolder || available.has(ref.uid))
          )
        : []
      const selectedUids = selectedRefs.length
        ? [...new Set(selectedRefs.map((ref) => ref.uid))]
        : currentRefs.length
          ? []
          : get().selectedUids.filter((uid) => available.has(uid))
      const currentUid = get().selectedUid
      const selectedUid =
        currentUid &&
        (available.has(currentUid) || selectedRefs.some((ref) => ref.uid === currentUid))
          ? currentUid
          : (selectedUids[0] ?? null)
      const threading = get().settings.threading && target.kind === 'mail'
      set({
        messages: result.messages,
        total: result.total,
        selectedRefs,
        selectedUids,
        selectedUid,
        bulkSelecting: selectedUids.length > 0 && get().bulkSelecting,
        detail: selectedUid ? get().detail : null,
        threadMembers: [],
        loadingMessages: false,
        ...(cacheKey
          ? {
              messageCache: rememberMessages(get().messageCache, cacheKey, {
                messages: result.messages,
                total: result.total,
                updatedAt: Date.now()
              })
            }
          : {})
      })
      if (threading) void get().loadThreadMembers()
    } catch (err) {
      if (sequence === reloadSequence) {
        set({ loadingMessages: false })
        get().toast('error', errorMessage(err))
      }
    }
  },

  async loadMoreMessages() {
    const { target, search, messages, total } = get()
    if (!target || target.kind === 'virtual' || search.trim()) return
    if (get().loadingMessages || get().loadingMoreMessages || messages.length >= total) return
    const sequence = reloadSequence
    const offset = messages.length
    const filter = effectiveListFilter(target, get().listFilter, get().archives)
    const sort = effectiveListSort(target, get().listSort, get().archives)
    const cacheKey = messageCacheKey(target, filter, sort)
    set({ loadingMoreMessages: true })
    try {
      const payload =
        target.kind === 'mail'
          ? {
              accountId: target.accountId,
              folderPath: target.folderPath,
              offset,
              limit: 300,
              filter,
              sort
            }
          : {
              archiveId: target.archiveId,
              folderPath: target.folderPath,
              offset,
              limit: 300,
              filter,
              sort
            }
      const result = (await invoke('mail:list', payload)) as {
        messages: MessageSummary[]
        total: number
      }
      if (sequence !== reloadSequence || get().target !== target) return
      const seen = new Set(get().messages.map((message) => message.id))
      const appended = result.messages.filter((message) => !seen.has(message.id))
      const nextMessages = appended.length ? [...get().messages, ...appended] : get().messages
      set({
        messages: nextMessages,
        // An empty page means the cached folder is exhausted for this query;
        // stop retrying on every scroll until the next reload.
        total: appended.length ? result.total : nextMessages.length,
        loadingMoreMessages: false,
        ...(cacheKey
          ? {
              messageCache: rememberMessages(get().messageCache, cacheKey, {
                messages: nextMessages,
                total: appended.length ? result.total : nextMessages.length,
                updatedAt: Date.now()
              })
            }
          : {})
      })
      if (get().settings.threading && target.kind === 'mail') void get().loadThreadMembers()
    } catch (err) {
      if (sequence === reloadSequence) set({ loadingMoreMessages: false })
      get().toast('error', errorMessage(err))
    }
  },

  async runSearch(query) {
    set({ search: query })
    if (!query.trim()) {
      await get().reloadMessages()
      return
    }
    const target = get().target
    if (!target || target.kind === 'virtual') return
    set({ searching: true, loadingMessages: true })
    try {
      const result = (await invoke(
        'mail:search',
        searchParams(target, get().searchScope, query, get().accountId)
      )) as { messages: MessageSummary[] }
      set({ messages: result.messages, total: result.messages.length, searching: false, loadingMessages: false })
    } catch (err) {
      set({ searching: false, loadingMessages: false })
      get().toast('error', errorMessage(err))
    }
  },

  async clearSearch() {
    set({ search: '' })
    await get().reloadMessages()
  },

  async setSearchScope(scope) {
    set({ searchScope: scope })
    const query = get().search
    if (query.trim()) await get().runSearch(query)
  },

  async setListFilter(filter) {
    set({ listFilter: filter })
    if (!get().search.trim()) await get().reloadMessages()
  },

  async setListSort(sort) {
    set({ listSort: sort })
    if (!get().search.trim()) await get().reloadMessages()
  },

  async openMessage(uid, folderPath) {
    const target = get().target
    if (!target || target.kind === 'virtual') return
    const loaded = [...get().messages, ...get().threadMembers]
    const summary =
      (folderPath
        ? loaded.find((message) => message.uid === uid && message.folderPath === folderPath)
        : loaded.find((message) => message.uid === uid)) ??
      loaded.find((message) => message.uid === uid)
    const resolvedFolder = folderPath ?? summary?.folderPath ?? target.folderPath
    set({
      selectedUid: uid,
      selectedUids: [uid],
      selectedRefs: [
        {
          uid,
          folderPath: resolvedFolder,
          ...(summary?.accountId && summary.accountId !== 'archive' ? { accountId: summary.accountId } : {})
        }
      ],
      selectionAnchor: uid,
      bulkSelecting: false,
      loadingDetail: true,
      detail: null,
      llmOutput: '',
      llmKind: null
    })
    try {
      const payload = summary?.archiveId
        ? { archiveId: summary.archiveId, folderPath: summary.folderPath, uid }
        : target.kind === 'mail'
          ? {
              // Search and tag views can span accounts/folders; prefer the row's own.
              accountId: summary?.accountId || target.accountId,
              folderPath: resolvedFolder,
              uid
            }
          : { archiveId: target.archiveId, folderPath: resolvedFolder, uid }
      const detail = (await invoke('mail:get', payload)) as MessageDetail
      set({ detail, loadingDetail: false })
      if (
        get().settings.readReceipts === 'always' &&
        detail.readReceipt?.requested &&
        !detail.readReceipt.sent
      ) {
        void get().sendReceipt(true)
      }
      if (summary && !summary.flags.seen && target.kind === 'mail' && !summary.archiveId) {
        void get().action('markRead', [uid], resolvedFolder)
      }
    } catch (err) {
      set({ loadingDetail: false })
      get().toast('error', errorMessage(err))
    }
  },

  closeMessage() {
    set({
      selectedUid: null,
      selectedUids: [],
      selectedRefs: [],
      selectionAnchor: null,
      bulkSelecting: false,
      detail: null
    })
  },

  toggleSelected(uid, folderPath) {
    set((state) => {
      const resolvedFolder =
        folderPath ??
        [...state.messages, ...state.threadMembers, ...(state.detail ? [state.detail] : [])].find(
          (message) => message.uid === uid
        )?.folderPath ??
        (state.target && state.target.kind !== 'virtual' ? state.target.folderPath : '')
      const baseRefs = state.selectedRefs.length
        ? state.selectedRefs
        : refsForMessages(state.messages.filter((message) => state.selectedUids.includes(message.uid)))
      const exists = baseRefs.some((ref) => ref.uid === uid && ref.folderPath === resolvedFolder)
      const refs = exists
        ? baseRefs.filter((ref) => !(ref.uid === uid && ref.folderPath === resolvedFolder))
        : [...baseRefs, { uid, folderPath: resolvedFolder }]
      const next = uniqueSelectionRefs(refs)
      const selectedUids = [...new Set(next.map((ref) => ref.uid))]
      const currentStillSelected =
        state.selectedUid != null && selectedUids.includes(state.selectedUid)
      return {
        selectedRefs: next,
        selectedUids,
        selectionAnchor: uid,
        selectedUid: next.length
          ? exists
            ? currentStillSelected
              ? state.selectedUid
              : (selectedUids[0] ?? null)
            : uid
          : null,
        bulkSelecting: next.length > 0,
        detail: next.length ? state.detail : null
      }
    })
  },

  selectMessages(messages, selected = true) {
    set((state) => {
      const baseRefs = state.selectedRefs.length
        ? state.selectedRefs
        : refsForMessages(state.messages.filter((message) => state.selectedUids.includes(message.uid)))
      const keys = new Set(messages.map((message) => refKey({ uid: message.uid, folderPath: message.folderPath })))
      const refs = selected
        ? uniqueSelectionRefs([...baseRefs, ...refsForMessages(messages)])
        : baseRefs.filter(
            (ref) => !keys.has(refKey({ uid: ref.uid, folderPath: ref.folderPath }))
          )
      const selectedUids = [...new Set(refs.map((ref) => ref.uid))]
      const currentStillSelected =
        state.selectedUid != null && selectedUids.includes(state.selectedUid)
      return {
        selectedRefs: refs,
        selectedUids,
        selectionAnchor: messages[0]?.uid ?? state.selectionAnchor,
        selectedUid: refs.length
          ? currentStillSelected
            ? state.selectedUid
            : (messages[0]?.uid ?? selectedUids[0] ?? null)
          : null,
        bulkSelecting: refs.length > 0,
        detail: refs.length ? state.detail : null
      }
    })
  },

  selectRange(uid) {
    set((state) => {
      const anchor = state.selectionAnchor ?? state.selectedUid ?? uid
      const from = state.messages.findIndex((m) => m.uid === anchor)
      const to = state.messages.findIndex((m) => m.uid === uid)
      if (from < 0 || to < 0) {
        const message = state.messages.find((m) => m.uid === uid)
        const refs = message ? refsForMessages([message]) : []
        return {
          selectedRefs: refs,
          selectedUids: refs.map((ref) => ref.uid),
          selectedUid: uid,
          selectionAnchor: uid,
          bulkSelecting: true
        }
      }
      const [lo, hi] = from <= to ? [from, to] : [to, from]
      const refs = refsForMessages(state.messages.slice(lo, hi + 1))
      return {
        selectedRefs: refs,
        selectedUids: refs.map((ref) => ref.uid),
        selectedUid: uid,
        selectionAnchor: anchor,
        bulkSelecting: true,
        detail: state.detail
      }
    })
  },

  selectAllLoaded() {
    set((state) => {
      const messages = state.messages
      if (!messages.length) return {}
      const loaded =
        state.target?.kind === 'mail' && state.threadMembers.length
          ? [...messages, ...state.threadMembers]
          : messages
      const refs = uniqueSelectionRefs(refsForMessages(loaded))
      return {
        selectedRefs: refs,
        selectedUids: [...new Set(refs.map((ref) => ref.uid))],
        selectedUid: messages[0].uid,
        selectionAnchor: messages[0].uid,
        bulkSelecting: true,
        detail: null
      }
    })
  },

  startSelection() {
    set({
      bulkSelecting: true,
      selectedRefs: [],
      selectedUids: [],
      selectedUid: null,
      selectionAnchor: null,
      detail: null
    })
  },

  toggleThreadExpanded(threadKey) {
    set((state) => ({
      expandedThreads: state.expandedThreads.includes(threadKey)
        ? state.expandedThreads.filter((key) => key !== threadKey)
        : [...state.expandedThreads, threadKey]
    }))
  },

  async loadThreadMembers() {
    const { target, settings, messages, search } = get()
    if (!target || target.kind !== 'mail' || !settings.threading || search.trim()) {
      if (get().threadMembers.length) set({ threadMembers: [] })
      return
    }
    const keys = [...new Set(messages.map((message) => message.threadKey).filter(Boolean))] as string[]
    if (!keys.length) {
      set({ threadMembers: [] })
      return
    }
    const sequence = reloadSequence
    const accountId = target.accountId
    const collected: MessageSummary[] = []
    try {
      // Keep IPC payloads bounded; a long list may contain hundreds of keys.
      for (let index = 0; index < keys.length; index += 200) {
        const result = (await invoke('mail:threads', {
          accountId,
          threadKeys: keys.slice(index, index + 200),
          excludeFolderPath: target.folderPath
        })) as { messages?: MessageSummary[] }
        collected.push(...(result.messages ?? []))
      }
      if (reloadSequence !== sequence || get().target !== target) return
      const seen = new Set<string>()
      const threadMembers: MessageSummary[] = []
      for (const message of collected) {
        if (message.accountId !== accountId) continue
        const key = refKey({ uid: message.uid, folderPath: message.folderPath })
        if (seen.has(key)) continue
        seen.add(key)
        threadMembers.push(message)
      }
      set({ threadMembers })
    } catch {
      if (reloadSequence === sequence) set({ threadMembers: [] })
    }
  },

  clearSelection() {
    set({
      selectedUids: [],
      selectedRefs: [],
      selectedUid: null,
      selectionAnchor: null,
      bulkSelecting: false,
      detail: null
    })
  },

  openFolderDialog(dialog) {
    set({ folderDialog: dialog })
  },

  closeFolderDialog() {
    set({ folderDialog: null })
  },

  async submitFolderDialog(name) {
    const dialog = get().folderDialog
    const accountId = get().accountId
    if (!dialog || !accountId) return false
    try {
      if (dialog.mode === 'create') {
        const result = (await invoke('folders:create', {
          accountId,
          parentPath: dialog.parentPath,
          name
        })) as { folders: Folder[]; path: string }
        get().setFolders(result.folders)
        set({ folderDialog: null })
        const folder = result.folders.find((candidate) => candidate.path === result.path)
        await get().selectTarget({
          kind: 'mail',
          accountId,
          folderPath: result.path,
          name: folder?.name ?? result.path
        })
        get().toast('success', `Created folder “${folder?.name ?? result.path}”`)
      } else {
        const path = dialog.path
        if (!path) return false
        const result = (await invoke('folders:rename', {
          accountId,
          path,
          name
        })) as { folders: Folder[]; path: string }
        const delimiter =
          get().folders.find((candidate) => candidate.path === path)?.delimiter ??
          get().folders[0]?.delimiter ??
          '/'
        const target = get().target
        get().setFolders(result.folders)
        set({ folderDialog: null })
        if (target?.kind === 'mail' && isPathInside(target.folderPath, path, delimiter)) {
          const suffix = target.folderPath === path ? '' : target.folderPath.slice(path.length)
          const newFolderPath = `${result.path}${suffix}`
          set({
            target: {
              ...target,
              folderPath: newFolderPath,
              name: folderLeaf(newFolderPath, delimiter)
            },
            messages: [],
            selectedUid: null,
            selectedUids: [],
            selectedRefs: [],
            selectionAnchor: null,
            bulkSelecting: false,
            threadMembers: [],
            detail: null
          })
          await get().reloadMessages()
        }
        get().toast('success', 'Folder renamed')
      }
      return true
    } catch (err) {
      get().toast('error', errorMessage(err))
      return false
    }
  },

  async deleteFolder(path, name) {
    const accountId = get().accountId
    const folder = get().folders.find((candidate) => candidate.path === path)
    if (!accountId || !folder) return
    const delimiter = folder.delimiter || '/'
    const count = folder.total ?? 0
    const message =
      count > 0
        ? `Delete the folder “${name}” and remove its ${count} cached messages from SimpleMail? Mail may remain in All Mail or other labels on the server.`
        : `Delete the folder “${name}”?`
    if (!window.confirm(`${message} This cannot be undone.`)) return
    try {
      const result = (await invoke('folders:delete', {
        accountId,
        path,
        confirm: true
      })) as { folders: Folder[]; deletedMessages: number }
      const target = get().target
      get().setFolders(result.folders)
      get().toast('success', `Deleted folder “${name}”`)
      if (target?.kind === 'mail' && isPathInside(target.folderPath, path, delimiter)) {
        await get().selectAccount(accountId)
      }
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  recordMruFolder(path) {
    const accountId = get().accountId
    if (!accountId) return
    const current = get().mruFolders.filter((folder) => folder !== path)
    const next = [path, ...current].slice(0, MRU_LIMIT)
    set({ mruFolders: next })
    saveMru(accountId, next)
  },

  async setView(view) {
    set({ view })
    if (view === 'subscriptions') {
      set({ target: { kind: 'virtual', view: 'subscriptions' } })
      await get().loadSubscriptions()
    }
    if (view === 'promotions') {
      set({ target: { kind: 'virtual', view: 'promotions' } })
      await get().loadPromotions()
    }
  },

  async setSettings(patch) {
    try {
      const result = (await invoke('settings:update', { patch: patch as Record<string, unknown> })) as {
        settings: AppSettings
        llmKeySet: boolean
        oauthSecretsSet?: { google: boolean; microsoft: boolean }
        vaultAvailable: boolean
      }
      set({
        settings: mergeClientSettings(result.settings),
        llmKeySet: result.llmKeySet,
        ...(result.oauthSecretsSet ? { oauthSecretsSet: result.oauthSecretsSet } : {})
      })
      if ('threading' in patch) {
        const target = get().target
        if (get().settings.threading && target?.kind === 'mail' && !get().search.trim()) {
          void get().loadThreadMembers()
        } else {
          set({ threadMembers: [], expandedThreads: [] })
        }
      }
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async syncNow() {
    const id = get().accountId
    if (!id) return
    try {
      await invoke('mail:sync', { accountId: id, force: true })
      get().resolveToast(`sync-error:${id}`)
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', `Sync failed: ${errorMessage(err)}`, undefined, undefined, {
        key: `sync-error:${id}`
      })
    }
  },

  openCompose(draft) {
    clearDraftSyncTimer()
    const target = get().target
    const detail = get().detail
    const detailAccountId =
      detail && detail.accountId && detail.accountId !== 'archive' ? detail.accountId : undefined
    const usesDetail =
      draft?.mode === 'reply' || draft?.mode === 'replyAll' || draft?.mode === 'forward'
    // A message reached through cross-account search must reply from the
    // account that owns it, not whichever account happens to be selected.
    const accountId = draft?.accountId ?? (usesDetail ? detailAccountId : undefined) ?? get().accountId
    if (!accountId) return
    let base: ComposeDraft = {
      accountId,
      sessionId: newComposeSessionId(),
      dirty: false,
      mode: 'new',
      to: '',
      cc: '',
      bcc: '',
      subject: '',
      text: '',
      attachments: [],
      remoteAttachments: []
    }
    if ((draft?.mode === 'reply' || draft?.mode === 'replyAll') && detail) {
      const account = get().accounts.find((candidate) => candidate.id === accountId)
      const me = account?.email.toLowerCase()
      const from = detail.from[0]?.address ?? ''
      // Reply-To takes precedence over From for replies (RFC 5322).
      const replyTo = parseAddressList(detail.headers['reply-to'])
      const replyTargets = replyTo.length ? replyTo : detail.from
      const ccAddresses = parseAddressList(detail.headers['cc'])
      // A reply to your own Sent copy goes back to the original recipients.
      const singleTargets = replyTargets.filter(
        (address) => address.address.toLowerCase() !== me
      )
      const fallbackTargets = singleTargets.length
        ? singleTargets
        : detail.to.filter((address) => address.address.toLowerCase() !== me)
      let to = fallbackTargets.map((address) => address.address).join(', ')
      let cc = ''
      if (draft.mode === 'replyAll') {
        const recipients = dedupeAddresses([...replyTargets, ...detail.to]).filter(
          (address) => address.address.toLowerCase() !== me
        )
        const ccOnly = dedupeAddresses(ccAddresses).filter(
          (address) =>
            address.address.toLowerCase() !== me &&
            !recipients.some(
              (toAddress) => toAddress.address.toLowerCase() === address.address.toLowerCase()
            )
        )
        to = recipients.map((address) => address.address).join(', ')
        cc = ccOnly.map((address) => address.address).join(', ')
      }
      base = {
        ...base,
        mode: draft.mode,
        to,
        cc,
        subject: replySubject(detail.subject),
        text: buildReplyQuote({
          date: detail.date,
          from,
          text: detail.text,
          html: detail.html,
          snippet: detail.snippet
        }),
        inReplyTo: detail.messageId,
        references: [...(detail.headers['references']?.join(' ').split(/\s+/) ?? []), detail.messageId].filter(
          Boolean
        ),
        source: detail
      }
    } else if (draft?.mode === 'forward' && detail) {
      const forwarded = partitionAttachments(detail.attachments).documents.map((attachment) => ({
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        attachmentId: attachment.id,
        filename: attachment.filename,
        size: attachment.size,
        mimeType: attachment.mimeType
      }))
      base = {
        ...base,
        mode: 'forward',
        subject: forwardSubject(detail.subject),
        text: `\n\n--- Forwarded message ---\nFrom: ${detail.from.map((a) => a.address).join(', ')}\nSubject: ${detail.subject}\n\n${detail.text || detail.snippet}`,
        remoteAttachments: detail.archiveId ? [] : forwarded,
        source: detail
      }
    }
    void target
    if (!draft && base.mode === 'new') {
      const saved = loadDraft(accountId)
      if (saved && hasDraftContent(saved)) {
        const restored = { ...saved, sessionId: newComposeSessionId(), dirty: false }
        set({ compose: restored, draftSaving: false, draftSyncError: null })
        saveDraft(accountId, restored)
        return
      }
    }
    const next = {
      ...base,
      accountId,
      ...draft,
      sessionId: newComposeSessionId(),
      dirty: false
    }
    const defaultSignature = get().settings.signatureTemplates.find(
      (template) => template.name === get().settings.defaultSignature
    )
    if (defaultSignature && signatureSuffix(defaultSignature.text)) {
      next.text = appendSignature(next.text, defaultSignature.text)
      next.signatureName = defaultSignature.name
    }
    set({ compose: next, draftSaving: false, draftSyncError: null })
    saveDraft(accountId, next)
  },

  closeCompose() {
    const compose = get().compose
    clearDraftSyncTimer()
    if (compose?.dirty && hasDraftContent(compose)) void get().saveDraftToServer(true)
    if (compose) saveDraft(compose.accountId ?? '', compose)
    set({ compose: null })
  },

  updateCompose(patch) {
    const compose = get().compose
    if (!compose) return
    const next = { ...compose, ...patch, dirty: true }
    set({ compose: next, draftSyncError: null })
    saveDraft(compose.accountId, next)
    clearDraftSyncTimer()
    const sessionId = next.sessionId
    if (!hasDraftContent(next)) return
    draftSyncTimer = setTimeout(() => {
      draftSyncTimer = null
      if (get().compose?.sessionId === sessionId) void get().saveDraftToServer(true)
    }, DRAFT_SYNC_DEBOUNCE_MS)
  },

  applySignature(name) {
    const compose = get().compose
    if (!compose) return
    const templates = get().settings.signatureTemplates
    const current = templates.find((template) => template.name === compose.signatureName)
    const next = templates.find((template) => template.name === name)
    let text = current ? removeSignatureSuffix(compose.text, current.text) : compose.text
    if (next) text = appendSignature(text, next.text)
    get().updateCompose({
      text,
      signatureName: next ? next.name : undefined
    })
  },

  async saveDraftToServer(silent = false) {
    clearDraftSyncTimer()
    const snapshot = get().compose
    const accountId = snapshot?.accountId ?? get().accountId
    if (!snapshot || !accountId) return
    if (silent && !hasDraftContent(snapshot)) return
    set({ draftSaving: true })
    const task = async (): Promise<void> => {
      try {
        const pending = get().compose
        const active =
          pending && (pending.sessionId ?? '') === (snapshot.sessionId ?? '') ? pending : snapshot
        const result = (await invoke('mail:saveDraft', {
          accountId: active.accountId,
          draftUid: active.draftUid,
          draftFolderPath: active.draftFolderPath,
          to: active.to.split(/[,;]/).map((value) => value.trim()).filter(Boolean),
          cc: active.cc
            ? active.cc.split(/[,;]/).map((value) => value.trim()).filter(Boolean)
            : undefined,
          bcc: active.bcc
            ? active.bcc.split(/[,;]/).map((value) => value.trim()).filter(Boolean)
            : undefined,
          subject: active.subject,
          text: active.text,
          attachmentPaths: active.attachments,
          remoteAttachments: active.remoteAttachments,
          requestReadReceipt: Boolean(active.requestReadReceipt)
        })) as { uid?: number; folderPath: string }
        const current = get().compose
        if (
          current &&
          (current.sessionId ?? '') === (snapshot.sessionId ?? '')
        ) {
          const unchanged = current === active
          set((state) => ({
            compose: state.compose
              ? {
                  ...state.compose,
                  draftUid: result.uid,
                  draftFolderPath: result.folderPath,
                  dirty: unchanged ? false : state.compose.dirty
                }
              : null,
            draftSyncError: null
          }))
          const updated = get().compose
          if (updated) saveDraft(updated.accountId, updated)
        } else if (!current) {
          const saved = loadDraft(accountId)
          if (saved && (saved.sessionId ?? '') === (snapshot.sessionId ?? '')) {
            saveDraft(accountId, {
              ...saved,
              draftUid: result.uid,
              draftFolderPath: result.folderPath
            })
          }
        }
        if (!silent) get().toast('success', 'Draft saved to the Drafts folder')
      } catch (err) {
        set({ draftSyncError: errorMessage(err) })
        if (!silent) get().toast('error', `Could not save draft: ${errorMessage(err)}`)
      } finally {
        set({ draftSaving: false })
      }
    }
    draftSyncChain = draftSyncChain.then(task, task)
    await draftSyncChain
  },

  editDraft(detail) {
    const accountId = detail.accountId || get().accountId
    if (!accountId) return
    const cc = parseAddressList(detail.headers['cc'])
    const bcc = parseAddressList(detail.headers['bcc'])
    const rawInReplyTo = detail.headers['in-reply-to']?.[0]?.trim().replace(/^<|>$/g, '')
    const references = (detail.headers['references'] ?? [])
      .join(' ')
      .split(/\s+/)
      .map((reference) => reference.replace(/^<|>$/g, ''))
      .filter(Boolean)
    const documents = partitionAttachments(detail.attachments).documents.map((attachment) => ({
      accountId,
      folderPath: detail.folderPath,
      uid: detail.uid,
      attachmentId: attachment.id,
      filename: attachment.filename,
      size: attachment.size,
      mimeType: attachment.mimeType
    }))
    const compose: ComposeDraft = {
      accountId,
      sessionId: newComposeSessionId(),
      dirty: false,
      mode: rawInReplyTo ? 'reply' : 'new',
      to: detail.to.map((address) => address.address).join(', '),
      cc: cc.map((address) => address.address).join(', '),
      bcc: bcc.map((address) => address.address).join(', '),
      subject: detail.subject,
      text: detail.text || detail.snippet,
      attachments: [],
      remoteAttachments: detail.archiveId ? [] : documents,
      draftUid: detail.uid,
      draftFolderPath: detail.folderPath,
      ...(rawInReplyTo ? { inReplyTo: rawInReplyTo } : {}),
      ...(references.length ? { references } : {}),
      ...(detail.readReceipt?.requested ? { requestReadReceipt: true } : {}),
      source: detail
    }
    set({ compose, draftSaving: false, draftSyncError: null })
    saveDraft(accountId, compose)
  },

  async sendCompose() {
    clearDraftSyncTimer()
    await draftSyncChain
    const compose = get().compose
    const accountId = compose?.accountId ?? get().accountId
    if (!compose || !accountId) return false
    try {
      await invoke('mail:send', {
        accountId,
        to: compose.to.split(/[,;]/).map((s) => s.trim()).filter(Boolean),
        cc: compose.cc ? compose.cc.split(/[,;]/).map((s) => s.trim()).filter(Boolean) : undefined,
        bcc: compose.bcc ? compose.bcc.split(/[,;]/).map((s) => s.trim()).filter(Boolean) : undefined,
        subject: compose.subject,
        text: compose.text,
        inReplyTo: compose.inReplyTo,
        references: compose.references,
        attachmentPaths: compose.attachments,
        remoteAttachments: compose.remoteAttachments,
        requestReadReceipt: Boolean(compose.requestReadReceipt),
        requestDeliveryReceipt: Boolean(compose.requestDeliveryReceipt),
        draftUid: compose.draftUid,
        draftFolderPath: compose.draftFolderPath
      })
      set({ compose: null, draftSaving: false, draftSyncError: null })
      saveDraft(accountId, null)
      get().toast('success', 'Message sent')
      void get().syncNow()
      return true
    } catch (err) {
      get().toast('error', `Send failed: ${errorMessage(err)}`)
      return false
    }
  },

  async action(action, uids, folderPath) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'This action is not available for imported archives')
      return
    }
    const detail = get().detail
    const effectiveFolder = folderPath ?? detail?.folderPath ?? target.folderPath
    const effectiveAccount =
      detail?.accountId && detail.accountId !== 'archive' ? detail.accountId : target.accountId
    const currentUid = get().selectedUid
    const refs = uids
      ? uniqueSelectionRefs(uids.map((uid) => ({ uid, folderPath: effectiveFolder })))
      : get().selectedRefs.length
        ? get().selectedRefs
        : get().selectedUids.length
          ? uniqueSelectionRefs(get().selectedUids.map((uid) => ({ uid, folderPath: effectiveFolder })))
          : currentUid != null
            ? [{ uid: currentUid, folderPath: effectiveFolder }]
            : []
    if (!refs.length) return
    const selected = [...new Set(refs.map((ref) => ref.uid))]
    const total = refs.length
    if (
      (action === 'delete' || action === 'archive') &&
      total > 50 &&
      !window.confirm(`Move ${total} messages?`)
    ) {
      return
    }
    try {
      const groups = groupRefsByFolder(refs)
      const moveIds: number[] = []
      let moved = 0
      let queued = false
      for (const group of groups) {
        const result = (await invoke('mail:action', {
          accountId: effectiveAccount,
          folderPath: group.folderPath,
          uids: group.uids,
          action
        })) as { moveId?: number; moved?: number; queued?: boolean }
        if (result.moveId) moveIds.push(result.moveId)
        moved += result.moved ?? group.uids.length
        queued = queued || Boolean(result.queued)
      }
      if (action === 'delete' || action === 'archive') {
        set({
          selectedUids: [],
          selectedRefs: [],
          selectedUid: null,
          selectionAnchor: null,
          bulkSelecting: false,
          detail: null,
          lastMoveIds: moveIds
        })
        if (queued) {
          get().toast('info', `Offline: ${total} action${total === 1 ? '' : 's'} queued`)
        } else {
          get().toast(
            'success',
            `${action === 'archive' ? 'Archived' : 'Deleted'} ${moved} message${moved === 1 ? '' : 's'}`,
            moveIds.length ? 'Undo' : undefined,
            moveIds.length ? () => void get().undoLastMove() : undefined
          )
        }
      } else {
        const flagPatch: Partial<MessageFlags> =
          action === 'markRead'
            ? { seen: true }
            : action === 'markUnread'
              ? { seen: false }
              : action === 'star'
                ? { flagged: true }
                : action === 'unstar'
                  ? { flagged: false }
                  : {}
        const refSet = new Set(refs.map((ref) => refKey(ref)))
        set((state) => ({
          messages: state.messages.map((message) =>
            refSet.has(refKey({ uid: message.uid, folderPath: message.folderPath }))
              ? { ...message, flags: { ...message.flags, ...flagPatch } }
              : message
          ),
          threadMembers: state.threadMembers.map((message) =>
            refSet.has(refKey({ uid: message.uid, folderPath: message.folderPath }))
              ? { ...message, flags: { ...message.flags, ...flagPatch } }
              : message
          ),
          detail:
            state.detail && selected.includes(state.detail.uid)
              ? { ...state.detail, flags: { ...state.detail.flags, ...flagPatch } }
              : state.detail
        }))
      }
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async toggleRead(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Read state is read-only for imported archives')
      return
    }
    const explicit = uids
    const refs = explicit
      ? uniqueSelectionRefs(
          explicit.map((uid) => ({ uid, folderPath: get().detail?.folderPath ?? target.folderPath }))
        )
      : get().selectedRefs.length
        ? get().selectedRefs
        : []
    const selected = explicit ?? (refs.length ? refs.map((ref) => ref.uid) : get().selectedUids)
    if (!selected.length) return
    const loaded = [...get().messages, ...get().threadMembers]
    const selectedMessages = loaded.filter((message) =>
      refs.length
        ? refs.some((ref) => ref.uid === message.uid && ref.folderPath === message.folderPath)
        : selected.includes(message.uid)
    )
    const allRead =
      selectedMessages.length > 0
        ? selectedMessages.every((message) => message.flags.seen)
        : Boolean(get().detail && selected.includes(get().detail!.uid) && get().detail!.flags.seen)
    if (explicit) await get().action(allRead ? 'markUnread' : 'markRead', explicit, get().detail?.folderPath)
    else await get().action(allRead ? 'markUnread' : 'markRead')
  },

  async toggleStar(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Stars are read-only for imported archives')
      return
    }
    const explicit = uids
    const refs = explicit
      ? uniqueSelectionRefs(
          explicit.map((uid) => ({ uid, folderPath: get().detail?.folderPath ?? target.folderPath }))
        )
      : get().selectedRefs.length
        ? get().selectedRefs
        : []
    const selected = explicit ?? (refs.length ? refs.map((ref) => ref.uid) : get().selectedUids)
    if (!selected.length) return
    const loaded = [...get().messages, ...get().threadMembers]
    const selectedMessages = loaded.filter((message) =>
      refs.length
        ? refs.some((ref) => ref.uid === message.uid && ref.folderPath === message.folderPath)
        : selected.includes(message.uid)
    )
    const allFlagged =
      selectedMessages.length > 0
        ? selectedMessages.every((message) => message.flags.flagged)
        : Boolean(get().detail && selected.includes(get().detail!.uid) && get().detail!.flags.flagged)
    if (explicit) await get().action(allFlagged ? 'unstar' : 'star', explicit, get().detail?.folderPath)
    else await get().action(allFlagged ? 'unstar' : 'star')
  },

  async markAllRead() {
    const target = get().target
    if (!target || target.kind !== 'mail') return
    try {
      await invoke('mail:markAllRead', {
        accountId: target.accountId,
        folderPath: target.folderPath
      })
      set((state) => ({
        messages: state.messages.map((message) => ({ ...message, flags: { ...message.flags, seen: true } })),
        detail: state.detail ? { ...state.detail, flags: { ...state.detail.flags, seen: true } } : state.detail
      }))
      get().toast('success', 'Marked all messages in this folder as read')
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async reportJunk(uids, action = 'junk') {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Archived mail stays in its archive')
      return
    }
    const effectiveFolder = get().detail?.folderPath ?? target.folderPath
    const refs = uids
      ? uniqueSelectionRefs(uids.map((uid) => ({ uid, folderPath: effectiveFolder })))
      : get().selectedRefs.length
        ? get().selectedRefs
        : get().selectedUids.length
          ? uniqueSelectionRefs(get().selectedUids.map((uid) => ({ uid, folderPath: effectiveFolder })))
          : get().selectedUid != null
            ? [{ uid: get().selectedUid!, folderPath: effectiveFolder }]
            : []
    if (!refs.length) return
    const destination = action === 'junk' ? 'Junk' : 'Inbox'
    if (refs.length > 50 && !window.confirm(`Move ${refs.length} messages to ${destination}?`)) return
    try {
      let moved = 0
      let queued = false
      for (const group of groupRefsByFolder(refs)) {
        const result = (await invoke('mail:junk', {
          accountId: target.accountId,
          folderPath: group.folderPath,
          uids: group.uids,
          action
        })) as { moved: number; queued?: boolean }
        moved += result.moved
        queued = queued || Boolean(result.queued)
      }
      set({
          selectedUids: [],
          selectedRefs: [],
          selectedUid: null,
          selectionAnchor: null,
          bulkSelecting: false,
          detail: null
        })
      get().toast(
        queued ? 'info' : 'success',
        queued
          ? `Offline: ${moved} junk action${moved === 1 ? '' : 's'} queued`
          : action === 'junk'
            ? `Moved ${moved} message${moved === 1 ? '' : 's'} to Junk`
            : `Moved ${moved} message${moved === 1 ? '' : 's'} out of Junk`
      )
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async reportNotJunk(uids) {
    await get().reportJunk(uids, 'notJunk')
  },

  async emptyTrash() {
    const target = get().target
    if (!target || target.kind !== 'mail') return
    const folder = get().folders.find((f) => f.path === target.folderPath)
    if (folder?.specialUse !== 'trash') return
    if (
      !window.confirm(
        'Permanently delete every message in Trash? This cannot be undone and is not covered by Undo.'
      )
    ) {
      return
    }
    try {
      const result = (await invoke('mail:emptyTrash', { accountId: target.accountId })) as {
        deleted: number
      }
      set({
        selectedUids: [],
        selectedRefs: [],
        selectedUid: null,
        selectionAnchor: null,
        bulkSelecting: false,
        detail: null
      })
      get().toast(
        'success',
        result.deleted === 0 ? 'Trash was already empty' : `Permanently deleted ${result.deleted} message${result.deleted === 1 ? '' : 's'}`
      )
      await get().reloadMessages()
      const accountId = get().accountId
      if (accountId) {
        const folders = ((await invoke('mail:folders', { accountId })) as Folder[]) ?? []
        get().setFolders(folders)
      }
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async emptyJunk() {
    const target = get().target
    if (!target || target.kind !== 'mail') return
    const folder = get().folders.find((f) => f.path === target.folderPath)
    if (folder?.specialUse !== 'junk') return
    if (
      !window.confirm(
        'Permanently delete every message in Junk? This cannot be undone and is not covered by Undo.'
      )
    ) {
      return
    }
    try {
      const result = (await invoke('mail:emptyJunk', { accountId: target.accountId })) as {
        deleted: number
      }
      set({
        selectedUids: [],
        selectedRefs: [],
        selectedUid: null,
        selectionAnchor: null,
        bulkSelecting: false,
        detail: null
      })
      get().toast(
        'success',
        result.deleted === 0 ? 'Junk was already empty' : `Permanently deleted ${result.deleted} message${result.deleted === 1 ? '' : 's'}`
      )
      await get().reloadMessages()
      const accountId = get().accountId
      if (accountId) {
        const folders = ((await invoke('mail:folders', { accountId })) as Folder[]) ?? []
        get().setFolders(folders)
      }
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async openMove(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Archived mail stays in its archive')
      return
    }
    const effectiveFolder = get().detail?.folderPath ?? target.folderPath
    const refs = uids
      ? uniqueSelectionRefs(uids.map((uid) => ({ uid, folderPath: effectiveFolder })))
      : get().selectedRefs.length
        ? get().selectedRefs
        : get().selectedUids.length
          ? uniqueSelectionRefs(get().selectedUids.map((uid) => ({ uid, folderPath: effectiveFolder })))
          : get().selectedUid != null
            ? [{ uid: get().selectedUid!, folderPath: effectiveFolder }]
            : []
    if (!refs.length) return
    const groups = groupRefsByFolder(refs)
    const primary = groups.find((group) => group.folderPath === target.folderPath) ?? groups[0]
    try {
      const suggestions = (await invoke('sort:suggest', {
        accountId: target.accountId,
        folderPath: primary.folderPath,
        uids: primary.uids
      })) as FolderSuggestion[]
      set({
        move: {
          from: primary.folderPath,
          uids: primary.uids,
          groups: groups.map((group) => ({ from: group.folderPath, uids: group.uids })),
          count: refs.length,
          suggestions
        }
      })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  closeMove() {
    set({ move: null })
  },

  async performMove(to) {
    const target = get().target
    const move = get().move
    if (!target || target.kind !== 'mail' || !move) return
    const allGroups = move.groups?.length ? move.groups : [{ from: move.from, uids: move.uids }]
    // A cross-folder thread can already contain messages in the destination.
    const groups = allGroups.filter((group) => group.from !== to)
    if (!groups.length) {
      set({ move: null })
      get().toast('info', 'Those messages are already in that folder')
      return
    }
    const total = groups.reduce((sum, group) => sum + group.uids.length, 0)
    try {
      let moved = 0
      let queued = false
      const moveIds: number[] = []
      for (const group of groups) {
        const result = (await invoke('mail:move', {
          accountId: target.accountId,
          from: group.from,
          to,
          uids: group.uids,
          confirm: total > 50
        })) as { moveId: number; count: number; queued: boolean }
        moved += result.count
        queued = queued || result.queued
        if (result.moveId) moveIds.push(result.moveId)
      }
      set({
        move: null,
        lastMoveIds: moveIds,
        selectedUids: [],
        selectedRefs: [],
        selectedUid: null,
        selectionAnchor: null,
        bulkSelecting: false,
        detail: null
      })
      if (!queued) get().recordMruFolder(to)
      if (queued) {
        get().toast('info', `Offline: ${moved} action(s) queued`)
      } else {
        get().toast(
          'success',
          `Moved ${moved} message${moved === 1 ? '' : 's'}`,
          moveIds.length ? 'Undo' : undefined,
          moveIds.length ? () => void get().undoLastMove() : undefined
        )
      }
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async undoLastMove() {
    const ids = get().lastMoveIds
    const accountId = get().accountId
    if (!ids.length || !accountId) return
    try {
      for (const id of ids) {
        await invoke('mail:undoMove', { accountId, moveId: id })
      }
      set({ lastMoveIds: [] })
      get().toast('success', 'Move undone')
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async allowImages(scope) {
    const target = get().target
    const detail = get().detail
    if (!target || target.kind !== 'mail' || !detail) return
    try {
      const updated = (await invoke('mail:allowImages', {
        accountId: target.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        scope
      })) as MessageDetail
      set({ detail: updated })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async runLlm(kind) {
    const target = get().target
    const detail = get().detail
    if (!target || target.kind === 'virtual' || !detail) {
      get().toast('info', 'Choose a message first')
      return
    }
    set({ llmBusy: true, llmOutput: '', llmKind: kind })
    try {
      // A cross-account search result may not belong to the selected account.
      const detailAccountId =
        detail.accountId && detail.accountId !== 'archive' ? detail.accountId : undefined
      const result = (await invoke('llm:run', {
        kind,
        accountId:
          target.kind === 'mail' ? (detailAccountId ?? target.accountId) : undefined,
        archiveId: target.kind === 'archive' ? target.archiveId : undefined,
        folderPath: detail.folderPath,
        uid: detail.uid
      })) as { kind: string; text?: string; category?: Category }
      if (result.category) {
        const category = result.category
        set((state) => ({
          llmOutput: `Tagged as ${category}`,
          llmBusy: false,
          detail: state.detail
            ? {
                ...state.detail,
                category,
                tags: [...new Set([...(state.detail.tags ?? []), category])]
              }
            : null,
          messages: state.messages.map((message) =>
            message.uid === detail.uid && message.folderPath === detail.folderPath
              ? {
                  ...message,
                  category,
                  tags: [...new Set([...(message.tags ?? []), category])]
                }
              : message
          )
        }))
        void get().loadTags()
        if (target.kind === 'mail') {
          get().toast(
            'success',
            `Tagged as ${category}. Nothing was moved.`,
            category === 'promotion' ? 'View promotions' : undefined,
            category === 'promotion' ? () => void get().setView('promotions') : undefined
          )
        } else {
          get().toast('info', `Suggested category: ${category}. Imported archives are read-only.`)
        }
      } else {
        set({ llmOutput: result.text ?? '', llmBusy: false })
      }
    } catch (err) {
      set({ llmBusy: false })
      get().toast('error', errorMessage(err))
    }
  },

  async sendReceipt(silent = false) {
    const detail = get().detail
    const target = get().target
    if (!detail || detail.archiveId || !target || target.kind !== 'mail') return
    if (!detail.readReceipt?.requested || detail.readReceipt.sent) return
    const recipient = detail.from[0]?.address
    if (!recipient) return
    if (!silent && !window.confirm(`Send a read receipt to ${recipient}?`)) return
    try {
      await invoke('mail:sendReceipt', {
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        confirm: true
      })
      set((state) => ({
        detail: state.detail?.readReceipt
          ? { ...state.detail, readReceipt: { ...state.detail.readReceipt, sent: true } }
          : state.detail
      }))
      get().toast('success', `Read receipt sent to ${recipient}`)
    } catch (err) {
      if (!silent) get().toast('error', errorMessage(err))
    }
  },

  insertLlmReply() {
    const output = get().llmOutput.trim()
    if (!output) return
    const detail = get().detail
    const isSuggestedReply = get().llmKind === 'suggestReply'
    const compose = get().compose
    if (!compose) {
      if (isSuggestedReply && detail) {
        // Open a real reply (recipient, subject and threading headers) instead
        // of a blank new message, then put the generated text above the quote.
        get().openCompose({ mode: 'reply' })
        const reply = get().compose
        if (reply) get().updateCompose({ text: prependReplyBody(reply.text, output) })
      } else {
        get().openCompose({ text: output })
      }
    } else {
      const text =
        compose.mode === 'reply' || compose.mode === 'replyAll'
          ? prependReplyBody(compose.text, output)
          : compose.text.trim()
            ? `${compose.text.trimEnd()}\n\n${output}`
            : output
      get().updateCompose({ text })
    }
    get().toast('success', 'Inserted into the editor for you to review')
  },

  clearLlm() {
    set({ llmOutput: '', llmKind: null })
  },

  async loadSubscriptions() {
    const accountId = get().accountId
    if (!accountId) return
    try {
      const rows = (await invoke('sort:subscriptions', { accountId })) as SubscriptionRow[]
      set({ subscriptions: Array.isArray(rows) ? rows : [], view: 'subscriptions' })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async openSenderMove(address) {
    const accountId = get().accountId
    if (!accountId) return
    try {
      const messages = (await invoke('sort:senderMessages', { accountId, address })) as MessageSummary[]
      if (!messages.length) {
        get().toast('info', 'No cached messages remain for this sender')
        return
      }
      const groups = groupRefsByFolder(refsForMessages(messages)).map((group) => ({
        from: group.folderPath,
        uids: group.uids
      }))
      const target = get().target
      const primary =
        groups.find((group) => target && target.kind !== 'virtual' && group.from === target.folderPath) ??
        groups[0]
      const suggestions = (await invoke('sort:suggest', {
        accountId,
        folderPath: primary.from,
        uids: primary.uids
      })) as FolderSuggestion[]
      set({
        move: {
          from: primary.from,
          uids: primary.uids,
          groups,
          count: messages.length,
          suggestions
        }
      })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async actionSender(address, action) {
    const accountId = get().accountId
    if (!accountId) return
    const label = action === 'archive' ? 'Archive' : action === 'delete' ? 'Delete' : 'Report junk for'
    try {
      const messages = (await invoke('sort:senderMessages', { accountId, address })) as MessageSummary[]
      if (!messages.length) {
        get().toast('info', 'No cached messages remain for this sender')
        return
      }
      if (!window.confirm(`${label} ${messages.length} message${messages.length === 1 ? '' : 's'} from ${address}?`)) {
        return
      }
      const moveIds: number[] = []
      for (const group of groupRefsByFolder(refsForMessages(messages))) {
        const result = (await invoke(
          action === 'junk' ? 'mail:junk' : 'mail:action',
          action === 'junk'
            ? { accountId, folderPath: group.folderPath, uids: group.uids, action: 'junk' }
            : { accountId, folderPath: group.folderPath, uids: group.uids, action }
        )) as { moveId?: number; moved?: number }
        if (result.moveId) moveIds.push(result.moveId)
      }
      set({ lastMoveIds: moveIds })
      get().toast(
        'success',
        `${label === 'Report junk for' ? 'Moved' : `${label}d`} ${messages.length} message${messages.length === 1 ? '' : 's'}${action === 'junk' ? ' to Junk' : ''}`,
        moveIds.length ? 'Undo' : undefined,
        moveIds.length ? () => void get().undoLastMove() : undefined
      )
      await get().loadSubscriptions()
      if (get().target?.kind === 'mail') await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async loadTags() {
    const accountId = get().accountId
    if (!accountId) {
      set({ tags: [] })
      return
    }
    try {
      const tags = (await invoke('tags:list', { accountId })) as Array<{ tag: string; count: number }>
      if (get().accountId === accountId) set({ tags: Array.isArray(tags) ? tags : [] })
    } catch {
      /* tag counts are cosmetic; never interrupt reading mail */
    }
  },

  async addTag(tag) {
    const detail = get().detail
    const target = get().target
    if (!detail || detail.archiveId || !target || target.kind !== 'mail') {
      get().toast('info', 'Tags are available for cached mail, not imported archives')
      return
    }
    const clean = normalizeTag(tag)
    if (!clean) return
    try {
      await invoke('tags:add', {
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        tags: [clean]
      })
      set((state) => ({
        detail: state.detail
          ? { ...state.detail, tags: [...new Set([...(state.detail.tags ?? []), clean])] }
          : null,
        messages: state.messages.map((message) =>
          message.folderPath === detail.folderPath && message.uid === detail.uid
            ? { ...message, tags: [...new Set([...(message.tags ?? []), clean])] }
            : message
        )
      }))
      await get().loadTags()
      if (get().search.trim()) await get().runSearch(get().search)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async removeTag(tag) {
    const detail = get().detail
    const target = get().target
    if (!detail || detail.archiveId || !target || target.kind !== 'mail') return
    try {
      await invoke('tags:remove', {
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        tag
      })
      const strip = (tags: string[] | undefined): string[] | undefined => {
        const next = (tags ?? []).filter((value) => value.toLowerCase() !== tag.toLowerCase())
        return next.length ? next : undefined
      }
      set((state) => ({
        detail: state.detail ? { ...state.detail, tags: strip(state.detail.tags) } : null,
        messages: state.messages.map((message) =>
          message.folderPath === detail.folderPath && message.uid === detail.uid
            ? { ...message, tags: strip(message.tags) }
            : message
        )
      }))
      await get().loadTags()
      if (get().search.trim()) await get().runSearch(get().search)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async setTagFilter(tag) {
    if (!tag) {
      await get().clearSearch()
      return
    }
    set({ view: 'mail' })
    const query = `tag:"${tag.replace(/"/g, '')}"`
    set({ search: query })
    await get().runSearch(query)
  },

  async loadPromotions() {
    const accountId = get().accountId
    if (!accountId) {
      set({ promotionMessages: [], promotionTotal: 0, promotionsLoading: false })
      return
    }
    set({ promotionsLoading: true })
    try {
      const trashPath = get().folders.find((folder) => folder.specialUse === 'trash')?.path
      const result = (await invoke('mail:list', {
        accountId,
        category: 'promotion',
        ...(trashPath ? { excludeFolderPath: trashPath } : {}),
        offset: 0,
        limit: 500,
        filter: 'all',
        sort: 'newest'
      })) as { messages: MessageSummary[]; total: number }
      if (get().accountId !== accountId) return
      set({
        promotionMessages: result.messages,
        promotionTotal: result.total,
        promotionsLoading: false,
        view: 'promotions'
      })
    } catch (err) {
      set({ promotionsLoading: false })
      get().toast('error', errorMessage(err))
    }
  },

  async unsubscribe(row, method) {
    const accountId = get().accountId
    if (!accountId) return
    try {
      const result = (await invoke('sort:unsubscribe', {
        accountId,
        folderPath: row.folderPath,
        uid: row.uid,
        method
      })) as { ok: boolean; message: string }
      get().toast('success', result.message)
      await get().loadSubscriptions()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async pickPst() {
    try {
      const result = (await invoke('pst:pick', {})) as { path: string | null }
      if (!result.path) return
      set({ importState: { ...emptyImport, path: result.path } })
      await get().scanPst(result.path)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async scanPst(path) {
    set({ importState: { ...get().importState, path, error: null, scan: null } })
    try {
      const scan = (await invoke('pst:scan', { path })) as ImportState['scan']
      set({ importState: { ...get().importState, path, scan } })
    } catch (err) {
      set({ importState: { ...get().importState, error: errorMessage(err) } })
    }
  },

  async startImport(mode, folders) {
    const path = get().importState.path
    if (!path) return
    set({ importState: { ...get().importState, starting: true, error: null, progress: null } })
    try {
      if (mode === 'attach') {
        set({ importState: { ...get().importState, starting: true } })
        const result = (await invoke('pst:attach', { path })) as {
          archive: ArchiveInfo
          scan: { warnings?: string[] }
        }
        const warnings = result.scan?.warnings?.length ?? 0
        get().toast(
          warnings ? 'info' : 'success',
          warnings
            ? `Attached ${result.archive.name}; ${warnings} part(s) could not be read.`
            : `Attached ${result.archive.name}`
        )
        set({ importState: { ...emptyImport }, expandedArchiveId: result.archive.id })
        await get().refreshAll()
      } else {
        const result = (await invoke('pst:import', {
          path,
          ...(folders?.length ? { folders } : {})
        })) as { archiveId: string; resume: boolean }
        set({ importState: { ...get().importState, starting: false, archiveId: result.archiveId } })
        if (result.resume) get().toast('info', 'Resuming the previous import')
      }
    } catch (err) {
      set({ importState: { ...get().importState, starting: false, error: errorMessage(err) } })
    }
  },

  async cancelImport() {
    const archiveId = get().importState.archiveId
    if (!archiveId) return
    try {
      await invoke('pst:cancel', { archiveId })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async locateArchive(archive) {
    try {
      const result = (await invoke('archives:locate', { archiveId: archive.id })) as {
        archive?: ArchiveInfo
        cancelled?: boolean
      }
      if (result.cancelled) return
      get().toast('success', `Linked ${result.archive?.name ?? archive.name}`)
      const archives = (await invoke('archives:list', {})) as ArchiveInfo[]
      set({ archives })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  requestRemoveArchive(archive, closeImport = false) {
    set({
      archiveToRemove: archive,
      ...(closeImport
        ? {
            importState: {
              path: null,
              starting: false,
              scan: null,
              archiveId: null,
              progress: null,
              error: null
            }
          }
        : {})
    })
  },

  cancelRemoveArchive() {
    set({ archiveToRemove: null })
  },

  async confirmRemoveArchive() {
    const archive = get().archiveToRemove
    if (!archive) return
    try {
      await invoke('pst:remove', { archiveId: archive.id, confirm: true })
      const remaining = get().archives.filter((a) => a.id !== archive.id)
      const target = get().target
      const viewing = target?.kind === 'archive' && target.archiveId === archive.id
      set({
        archiveToRemove: null,
        archives: remaining,
        messageCache: {},
        expandedArchiveId:
          get().expandedArchiveId === archive.id ? (remaining[0]?.id ?? null) : get().expandedArchiveId
      })
      if (viewing) {
        set({ target: null, messages: [], total: 0, selectedUid: null, detail: null })
        const accountId = get().accountId
        if (accountId) await get().selectAccount(accountId)
        else set({ view: 'mail' })
      }
      get().toast(
        'success',
        archive.mode === 'attach' ? `Detached ${archive.name}` : `Removed ${archive.name}`
      )
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async clearCache() {
    try {
      await invoke('privacy:clearCache', {})
      set({ messageCache: {} })
      get().toast('success', 'Local mail cache cleared. Imported archives were kept.')
      await get().refreshAll()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async resetSortingData() {
    const accountId = get().accountId
    if (!accountId) return
    try {
      await invoke('sort:reset', { accountId })
      get().toast('success', 'Sorting data reset')
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  openImapDialog(mode, accountId) {
    set({
      imapDialog:
        mode === 'reauth' && accountId ? { mode: 'reauth', accountId } : { mode: 'add' }
    })
  },

  closeImapDialog() {
    set({ imapDialog: null })
  },

  async reauth(accountId, password) {
    const account = get().accounts.find((candidate) => candidate.id === accountId)
    if (account?.provider === 'imap' && !password) {
      set({ imapDialog: { mode: 'reauth', accountId } })
      return
    }
    try {
      await invoke('accounts:reauth', { accountId, ...(password ? { password } : {}) })
      set((s) => ({
        needsReauth: { ...s.needsReauth, [accountId]: false },
        imapDialog: null
      }))
      get().toast('success', 'Signed in again')
      get().resolveToast(`auth:${accountId}`)
      get().resolveToast(`sync-error:${accountId}`)
      await get().syncNow()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async removeAccount(accountId) {
    try {
      clearDraftSyncTimer()
      const compose = get().compose
      saveDraft(accountId, null)
      if (compose?.accountId === accountId) set({ compose: null })
      await invoke('accounts:remove', { accountId })
      const accounts = get().accounts.filter((a) => a.id !== accountId)
      const foldersByAccount = { ...get().foldersByAccount }
      delete foldersByAccount[accountId]
      set({
        accounts,
        accountId: null,
        target: null,
        messages: [],
        detail: null,
        folders: [],
        foldersByAccount,
        messageCache: {}
      })
      if (accounts.length) await get().selectAccount(accounts[0].id)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  handleEvent(channel, payload) {
    const state = get()
    switch (channel) {
      case 'mail:updated': {
        const eventAccount = payload?.accountId as string | undefined
        if (eventAccount) get().resolveToast(`sync-error:${eventAccount}`)
        if (eventAccount && state.accountId && eventAccount !== state.accountId) break
        void state.reloadMessages()
        void get().loadTags()
        if (get().view === 'promotions') void get().loadPromotions()
        if (state.accountId) {
          void invoke('mail:folders', { accountId: state.accountId }).then((folders) => {
            if (get().accountId === state.accountId) get().setFolders((folders as Folder[]) ?? [])
          })
        }
        break
      }
      case 'mail:new-arrival': {
        const accountId = payload?.accountId as string | undefined
        const count = Number(payload?.count ?? 0)
        if (accountId && Number.isFinite(count) && count > 0) {
          const target = state.target
          const viewingInbox =
            state.view === 'mail' &&
            target?.kind === 'mail' &&
            target.accountId === accountId &&
            state.folders.some(
              (folder) => folder.path === target.folderPath && folder.specialUse === 'inbox'
            )
          if (payload?.attention || !viewingInbox) {
            set((current) => ({
              accountNewMail: {
                ...current.accountNewMail,
                [accountId]: (current.accountNewMail[accountId] ?? 0) + count
              }
            }))
          }
        }
        if (payload?.attention && get().settings.newMailSound) playNewMailChime()
        break
      }
      case 'mail:sync-progress': {
        const eventAccount = payload?.accountId as string | undefined
        if (eventAccount) get().resolveToast(`sync-error:${eventAccount}`)
        if (eventAccount && state.accountId && eventAccount !== state.accountId) break
        const done = Number(payload?.done ?? 0)
        const total = Number(payload?.total ?? 0)
        set({ syncProgress: total > 0 && done >= total ? null : payload })
        break
      }
      case 'mail:queued':
        set({ queueCount: payload?.count ?? 0 })
        if ((payload?.count ?? 0) === 0 && payload?.accountId) {
          get().resolveToast(`outbox-error:${payload.accountId}`)
        }
        break
      case 'mail:outbox-error':
        state.toast(
          'error',
          `Queued action failed: ${payload?.error ?? 'unknown error'}`,
          undefined,
          undefined,
          {
            key: payload?.accountId ? `outbox-error:${payload.accountId}` : 'outbox-error'
          }
        )
        break
      case 'mail:sync-error':
        set({ syncProgress: null })
        state.toast('error', payload?.message ?? 'Could not sync mail', undefined, undefined, {
          key: payload?.accountId ? `sync-error:${payload.accountId}` : 'sync-error'
        })
        break
      case 'mail:classification-progress':
        break
      case 'sort:rule-offer': {
        const accountId = String(payload?.accountId ?? '')
        const matchValue = String(payload?.matchValue ?? '')
        const targetFolder = String(payload?.targetFolder ?? '')
        const count = Number(payload?.count ?? 0)
        if (!accountId || !matchValue || !targetFolder) break
        const key = `${RULE_OFFER_PREFIX}${accountId}:${matchValue}:${targetFolder}`
        if (isRuleOfferDismissed(key)) break
        state.toast(
          'info',
          `You have filed ${count} messages from ${matchValue} into ${targetFolder}. Create a rule to do it automatically?`,
          'Create rule',
          () => {
            void invoke('rules:create', { accountId, matchType: 'sender', matchValue, targetFolder })
              .then(() => {
                get().resolveToast(key)
                get().toast('success', `Rule created: ${matchValue} → ${targetFolder}`)
              })
              .catch((err) => get().toast('error', `Could not create rule: ${errorMessage(err)}`))
          },
          { key }
        )
        break
      }
      case 'auth:progress':
        set({ authProgress: payload as AuthProgress })
        break
      case 'auth:needs-reauth':
        set((s) => ({ needsReauth: { ...s.needsReauth, [payload.accountId]: true } }))
        state.toast('error', payload.message ?? 'Sign in again', 'Re-sign in', () => {
          void get().reauth(payload.accountId)
        }, { key: `auth:${payload.accountId}`, sticky: true })
        break
      case 'auth:resolved':
        set((s) => ({ needsReauth: { ...s.needsReauth, [payload.accountId]: false } }))
        get().resolveToast(`auth:${payload.accountId}`)
        get().resolveToast(`sync-error:${payload.accountId}`)
        break
      case 'auth:vault-unavailable':
        state.toast(
          'error',
          payload?.message ?? 'Secure token storage is unavailable.',
          undefined,
          undefined,
          { key: 'auth:vault-unavailable' }
        )
        break
      case 'accounts:changed':
        void invoke('accounts:list', {}).then((accounts) => set({ accounts: accounts as Account[] }))
        break
      case 'archives:changed':
        void invoke('archives:list', {}).then((archives) => {
          const list = archives as ArchiveInfo[]
          set((s) => ({
            archives: list,
            expandedArchiveId: payload?.archiveId ?? s.expandedArchiveId
          }))
        })
        break
      case 'pst:progress':
        set((s) => ({
          importState: {
            ...s.importState,
            starting: false,
            archiveId: payload.archiveId,
            progress: payload.progress
          }
        }))
        break
      case 'pst:done':
        void invoke('archives:list', {}).then((archives) => {
          set({
            archives: archives as ArchiveInfo[],
            expandedArchiveId: payload?.archiveId ?? null,
            importState: { ...get().importState, starting: false, progress: payload.progress }
          })
          get().toast('success', 'Import finished. Your archive is open under Archives in the sidebar.')
        })
        break
      case 'pst:error':
        set((s) => ({ importState: { ...s.importState, starting: false, error: payload.message } }))
        state.toast('error', payload.message)
        break
      case 'pst:cancelled':
        // Keep the scan/folder selection so the user can start again to
        // resume, but drop the stale progress panel that still said Importing.
        set((s) => ({ importState: { ...s.importState, starting: false, progress: null } }))
        state.toast('info', 'Import cancelled. It can be resumed later.')
        break
      case 'pst:warning':
        state.toast(
          'info',
          payload?.message ?? 'Part of the archive could not be read. Readable items will still be imported.'
        )
        break
      case 'llm:chunk':
        set((s) => ({ llmOutput: s.llmOutput + (payload?.text ?? '') }))
        break
      default:
        break
    }
  }
}))

export function currentAccount(): Account | undefined {
  const state = useStore.getState()
  return state.accounts.find((a) => a.id === state.accountId)
}
