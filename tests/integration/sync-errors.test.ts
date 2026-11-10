import { describe, expect, it, vi } from 'vitest'
import { openDatabase } from '@main/db/database'
import { Repository } from '@main/db/repository'
import { VaultTokenStore } from '@main/auth/vault'
import { MailService } from '@main/sync/mail-service'
import { MailAuthError } from '@main/mail/imap-provider'
import { mainSanitizer } from '@main/html/sanitizer'
import { GuardedHttpClient } from '@main/net/http-client'
import { InlineImageCache } from '@main/images/inline-cache'
import { defaultSettings } from '@shared/settings'
import { fixedClock, webRandom } from '@shared/runtime'
import type { Account, MailProvider } from '@shared/types'
import type { OAuthService } from '@main/auth/oauth'
import type { SettingsStore } from '@main/settings-store'

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const settings = {
  get: () => ({ ...defaultSettings }),
  update: vi.fn(),
  resetToDefaults: vi.fn()
} as unknown as SettingsStore

function unusedProvider(): MailProvider {
  const fail = async (): Promise<never> => {
    throw new Error('not used')
  }
  return {
    connect: async () => {
      throw new MailAuthError('IMAP authentication failed: IMAP access is disabled for this account')
    },
    listFolders: fail,
    mailboxState: fail,
    fetchHeaders: fail,
    fetchMessage: fail,
    setFlags: fail,
    addKeywords: fail,
    removeKeywords: fail,
    move: fail,
    copy: fail,
    expungeUids: fail,
    emptyMailbox: async () => 0,
    markAllSeen: async () => {},
    append: fail,
    idle: fail,
    close: async () => {}
  } as unknown as MailProvider
}

describe('sync error reporting', () => {
  it('surfaces an IMAP authentication failure to the UI instead of silently doing nothing', async () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    const vault = new VaultTokenStore({
      repository: repo,
      clock: fixedClock(1000),
      crypto: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (buffer: Buffer) => buffer.toString('utf8')
      }
    })
    const events: Array<{ channel: string; payload: any }> = []
    const mail = new MailService({
      repo,
      settings,
      vault,
      oauth: null,
      logger,
      clock: fixedClock(1000),
      random: webRandom,
      emit: (channel, payload) => events.push({ channel, payload }),
      createProvider: () => unusedProvider(),
      createSmtp: () => ({ send: async () => ({ messageId: '' }) }) as never,
      sanitizer: mainSanitizer,
      http: new GuardedHttpClient(),
      openExternal: async () => {},
      inlineCache: new InlineImageCache(),
      demoToken: 'wrong-token'
    })
    const account = await mail.ensureDemoAccount('demo@simplemail.test', 'wrong-token')
    const result = await mail.syncAccount(account.id)
    expect(result.ok).toBe(false)
    await mail.syncAccount(account.id)
    const syncErrors = events.filter((e) => e.channel === 'mail:sync-error')
    expect(syncErrors).toHaveLength(1)
    expect(syncErrors[0].payload.message).toContain('IMAP access is disabled')
    const reauth = events.filter((e) => e.channel === 'auth:needs-reauth')
    expect(reauth).toHaveLength(1)
    expect(reauth[0].payload.message).toContain('IMAP access is disabled')
    await mail.shutdown()
    db.close()
  })

  it('explains a token without the Gmail scope instead of trying IMAP', async () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    const vault = new VaultTokenStore({
      repository: repo,
      clock: fixedClock(1000),
      crypto: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (buffer: Buffer) => buffer.toString('utf8')
      }
    })
    let connectCalls = 0
    const provider = unusedProvider()
    const originalConnect = provider.connect
    void originalConnect
    provider.connect = async () => {
      connectCalls += 1
      throw new MailAuthError('should not be called')
    }
    const events: Array<{ channel: string; payload: any }> = []
    const mail = new MailService({
      repo,
      settings,
      vault,
      oauth: {
        createRefreshFn: () => async () => ({ accessToken: 'a', expiresAt: 2000 })
      } as unknown as OAuthService,
      logger,
      clock: fixedClock(1000),
      random: webRandom,
      emit: (channel, payload) => events.push({ channel, payload }),
      createProvider: () => provider,
      createSmtp: () => ({ send: async () => ({ messageId: '' }) }) as never,
      sanitizer: mainSanitizer,
      http: new GuardedHttpClient(),
      openExternal: async () => {},
      inlineCache: new InlineImageCache()
    })
    const account: Account = {
      id: 'g1',
      provider: 'google',
      email: 'user@gmail.com',
      displayName: 'User',
      createdAt: 1
    }
    repo.upsertAccount(account)
    await vault.save(account.id, {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 9_000_000,
      scope: 'openid https://www.googleapis.com/auth/userinfo.email'
    })
    const result = await mail.syncAccount(account.id)
    expect(result.ok).toBe(false)
    expect(connectCalls).toBe(0)
    const error = events.find((e) => e.channel === 'mail:sync-error')
    expect(error?.payload.message).toMatch(/has not granted Gmail access/i)
    expect(error?.payload.message).toContain('https://mail.google.com/')
    await mail.shutdown()
    db.close()
  })
})
