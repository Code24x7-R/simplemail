import type { Clock, TokenSet, TokenStore, Logger } from '../types'

export const EXPIRY_MARGIN_MS = 60_000

export type TokenStatus = 'unloaded' | 'valid' | 'refreshing' | 'needs-reauth' | 'error'

export type TokenErrorKind = 'invalid_grant' | 'network' | 'server' | 'no_refresh_token' | 'unavailable'

export class TokenError extends Error {
  constructor(
    public readonly kind: TokenErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'TokenError'
  }
}

export interface RefreshContext {
  accountId: string
  refreshToken: string
}

export type RefreshFn = (ctx: RefreshContext) => Promise<TokenSet>

export interface TokenManagerDeps {
  accountId: string
  store: TokenStore
  clock: Clock
  refresh: RefreshFn
  sleep?: (ms: number) => Promise<void>
  maxAttempts?: number
  logger?: Logger
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Pure-ish token lifecycle coordinator (AUTH-04).
 * - refreshes EXPIRY_MARGIN_MS before expiry
 * - deduplicates concurrent refreshes to one in-flight request
 * - retries transient failures with bounded exponential backoff
 * - enters the terminal `needs-reauth` state on invalid_grant
 */
export class TokenManager {
  private tokens: TokenSet | null = null
  private inflight: Promise<TokenSet> | null = null
  private _status: TokenStatus = 'unloaded'
  private attempts = 0

  constructor(private readonly deps: TokenManagerDeps) {}

  get status(): TokenStatus {
    return this._status
  }

  snapshot(): TokenSet | null {
    return this.tokens
  }

  async init(): Promise<TokenSet | null> {
    this.tokens = await this.deps.store.load(this.deps.accountId)
    this._status = this.tokens ? 'valid' : 'unloaded'
    return this.tokens
  }

  needsRefresh(tokens: TokenSet | null = this.tokens): boolean {
    if (!tokens) return true
    return tokens.expiresAt - this.deps.clock.now() <= EXPIRY_MARGIN_MS
  }

  async getAccessToken(opts: { force?: boolean } = {}): Promise<TokenSet> {
    if (this._status === 'needs-reauth') {
      throw new TokenError('invalid_grant', 'Account requires re-authentication')
    }
    if (!this.tokens) await this.init()
    const tokens = this.tokens
    if (!tokens) throw new TokenError('unavailable', 'No tokens stored for account')
    if (!opts.force && !this.needsRefresh(tokens)) {
      this._status = 'valid'
      return tokens
    }
    return this.refreshNow()
  }

  /** One shared refresh for all concurrent callers. */
  async refreshNow(): Promise<TokenSet> {
    if (this.inflight) return this.inflight
    if (!this.tokens) await this.init()
    if (!this.tokens?.refreshToken) {
      this._status = 'needs-reauth'
      throw new TokenError('no_refresh_token', 'No refresh token; sign in again')
    }
    this._status = 'refreshing'
    this.inflight = this.doRefresh(this.tokens.refreshToken).finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  private async doRefresh(refreshToken: string): Promise<TokenSet> {
    const attempts = this.deps.maxAttempts ?? 3
    const sleep = this.deps.sleep ?? defaultSleep
    let lastError: unknown
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const next = await this.deps.refresh({ accountId: this.deps.accountId, refreshToken })
        this.tokens = next
        this.attempts = 0
        this._status = 'valid'
        await this.deps.store.save(this.deps.accountId, next)
        this.deps.logger?.info('token refreshed', { accountId: this.deps.accountId, attempt })
        return next
      } catch (err) {
        lastError = err
        const kind = err instanceof TokenError ? err.kind : 'network'
        if (kind === 'invalid_grant') {
          this._status = 'needs-reauth'
          this.deps.logger?.warn('refresh token rejected', { accountId: this.deps.accountId })
          throw err instanceof TokenError ? err : new TokenError('invalid_grant', 'Refresh token rejected')
        }
        if (kind === 'no_refresh_token' || kind === 'unavailable') {
          this._status = 'needs-reauth'
          throw err
        }
        if (attempt < attempts) {
          const backoff = 500 * Math.pow(2, attempt - 1)
          this.deps.logger?.warn('token refresh failed; retrying', {
            accountId: this.deps.accountId,
            attempt,
            backoff
          })
          await sleep(backoff)
        }
      }
    }
    this.attempts += 1
    this._status = 'error'
    const message = lastError instanceof Error ? lastError.message : 'Token refresh failed'
    throw lastError instanceof TokenError ? lastError : new TokenError('network', message)
  }

  /**
   * Called after an IMAP/SMTP AUTHENTICATIONFAILED (AUTH-05).
   * Returns true when a refresh succeeded and a reconnect should be attempted.
   * The second failure must move the account to needs-reauth.
   */
  async handleAuthFailure(): Promise<boolean> {
    if (this._status === 'needs-reauth') return false
    try {
      await this.refreshNow()
      return true
    } catch {
      this._status = 'needs-reauth'
      return false
    }
  }

  markNeedsReauth(): void {
    this._status = 'needs-reauth'
  }
}
