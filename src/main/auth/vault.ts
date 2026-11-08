import { safeStorage } from 'electron'
import type { Clock, TokenSet, TokenStore, Logger } from '@shared/types'
import type { Repository } from '../db/repository'

export class TokenVaultUnavailable extends Error {
  constructor() {
    super('Windows credential protection is unavailable; tokens will not be saved to disk.')
    this.name = 'TokenVaultUnavailable'
  }
}

export interface VaultOptions {
  repository: Repository
  clock: Clock
  logger?: Logger
  /** Injectable for tests; defaults to Electron safeStorage. */
  crypto?: {
    isEncryptionAvailable(): boolean
    encryptString(value: string): Buffer
    decryptString(value: Buffer): string
  }
}

/**
 * Tokens are encrypted with safeStorage (DPAPI on Windows) and stored in the
 * main database (AUTH-06). When encryption is unavailable, tokens are kept in
 * memory for the session only and never written in plaintext.
 */
export class VaultTokenStore implements TokenStore {
  private readonly memory = new Map<string, TokenSet>()
  private readonly crypto: NonNullable<VaultOptions['crypto']>

  constructor(private readonly options: VaultOptions) {
    this.crypto = options.crypto ?? safeStorage
  }

  get persistent(): boolean {
    try {
      return this.crypto.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  async load(accountId: string): Promise<TokenSet | null> {
    const inMemory = this.memory.get(accountId)
    if (inMemory) return inMemory
    if (!this.persistent) return null
    const row = this.options.repository.getTokenRow(accountId)
    if (!row) return null
    try {
      const accessToken = this.crypto.decryptString(Buffer.from(row.accessCipher, 'base64'))
      const refreshToken = row.refreshCipher
        ? this.crypto.decryptString(Buffer.from(row.refreshCipher, 'base64'))
        : undefined
      const tokens: TokenSet = {
        accessToken,
        refreshToken,
        expiresAt: row.expiresAt,
        scope: row.scope,
        tokenType: row.tokenType
      }
      this.memory.set(accountId, tokens)
      return tokens
    } catch (err) {
      this.options.logger?.warn('token vault could not decrypt tokens', {
        accountId,
        reason: err instanceof Error ? err.message : 'unknown'
      })
      return null
    }
  }

  async save(accountId: string, tokens: TokenSet): Promise<void> {
    this.memory.set(accountId, tokens)
    if (!this.persistent) {
      this.options.logger?.warn('token vault unavailable; keeping tokens in memory only', { accountId })
      throw new TokenVaultUnavailable()
    }
    const accessCipher = this.crypto.encryptString(tokens.accessToken).toString('base64')
    const refreshCipher = tokens.refreshToken
      ? this.crypto.encryptString(tokens.refreshToken).toString('base64')
      : null
    this.options.repository.saveTokenRow(
      accountId,
      {
        accessCipher,
        refreshCipher,
        expiresAt: tokens.expiresAt,
        scope: tokens.scope,
        tokenType: tokens.tokenType
      },
      this.options.clock.now()
    )
  }

  async clear(accountId: string): Promise<void> {
    this.memory.delete(accountId)
    this.options.repository.clearTokens(accountId)
  }

  /** Drops memory copies without touching the database (used on quit). */
  clearMemory(): void {
    this.memory.clear()
  }
}
