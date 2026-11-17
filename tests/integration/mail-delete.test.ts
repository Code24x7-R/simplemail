import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '@main/db/database'
import { Repository } from '@main/db/repository'
import { VaultTokenStore } from '@main/auth/vault'
import { MailService } from '@main/sync/mail-service'
import { MockImapServer } from '@main/demo/mock-imap'
import { MockSmtpServer } from '@main/demo/mock-smtp'
import { seedMockMailboxes } from '@main/demo/fixtures'
import { ImapProvider } from '@main/mail/imap-provider'
import { SmtpClient } from '@main/mail/smtp'
import { GuardedHttpClient } from '@main/net/http-client'
import { InlineImageCache } from '@main/images/inline-cache'
import { mainSanitizer } from '@main/html/sanitizer'
import type { SettingsStore } from '@main/settings-store'
import { defaultSettings } from '@shared/settings'
import { fixedClock, webRandom } from '@shared/runtime'
import type { Account } from '@shared/types'

const TOKEN = 'demo-token'
const EMAIL = 'demo@simplemail.test'
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

const settings = {
  get: () => ({ ...defaultSettings, hidePromotions: false, llmEnabled: false }),
  update: vi.fn(),
  resetToDefaults: vi.fn()
} as unknown as SettingsStore

function fakeCrypto() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').replace(/^enc:/, '')
  }
}

// Servers without MOVE/UIDPLUS hand back no COPYUID, which is what used to make
// cached deletes violate the messages UNIQUE(account_id, folder_id, uid,
// uid_validity) index.
describe('deleting mail on a server without MOVE or UIDPLUS', () => {
  let db: ReturnType<typeof openDatabase>
  let repo: Repository
  let imap: MockImapServer
  let smtp: MockSmtpServer
  let mail: MailService
  let account: Account

  beforeAll(async () => {
    imap = new MockImapServer({ user: EMAIL, token: TOKEN, move: false, uidplus: false })
    await seedMockMailboxes(imap)
    const started = await imap.start()
    smtp = new MockSmtpServer(EMAIL)
    smtp.setToken(TOKEN)
    const smtpStarted = await smtp.start()
    db = openDatabase(join(mkdtempSync(join(tmpdir(), 'simplemail-delete-')), 'test.db'))
    repo = new Repository(db)
    const vault = new VaultTokenStore({ repository: repo, clock: fixedClock(1000), crypto: fakeCrypto() })
    mail = new MailService({
      repo,
      settings,
      vault,
      oauth: null,
      logger,
      clock: fixedClock(Date.UTC(2024, 5, 1)),
      random: webRandom,
      emit: () => {},
      createProvider: () => new ImapProvider({ host: '127.0.0.1', port: started.port, secure: false }),
      createSmtp: (target, auth) =>
        new SmtpClient(
          { host: '127.0.0.1', port: smtpStarted.port, secure: false, requireTls: false },
          auth,
          undefined,
          { authType: target.provider === 'imap' ? 'password' : 'oauth2' }
        ),
      sanitizer: mainSanitizer,
      http: new GuardedHttpClient(),
      openExternal: async () => {},
      inlineCache: new InlineImageCache(),
      demoToken: TOKEN,
      reconnectDelaysMs: [20]
    })
    account = await mail.ensureDemoAccount(EMAIL, TOKEN)
    const synced = await mail.syncAccount(account.id)
    expect(synced.ok).toBe(true)
  })

  afterAll(async () => {
    await mail.shutdown()
    await imap.stop()
    await smtp.stop()
    db.close()
  })

  it('keeps deleting after a sync and never hits the message UID unique index', async () => {
    // First delete moves a message with no COPYUID map, then the folder sync
    // caches the server copy under its real UID.
    await mail.action(account.id, 'INBOX', [3], 'delete')
    await mail.syncAccount(account.id, ['INBOX', 'Trash'], { force: true })
    // The second delete used to throw "UNIQUE constraint failed:
    // messages.account_id, messages.folder_id, messages.uid, messages.uid_validity".
    await expect(mail.action(account.id, 'INBOX', [1], 'delete')).resolves.toMatchObject({
      ok: true
    })

    const trash = mail.listMessages({ accountId: account.id, folderPath: 'Trash', limit: 100 })
    expect(trash).toHaveLength(2)
    expect(trash.map((message) => message.subject).sort()).toEqual([
      'Welcome to SimpleMail',
      'Your receipt for order #1234'
    ])
    expect(imap.mailboxes.get('Trash')!.messages).toHaveLength(2)
    // The cached rows must stay in the destination UID space.
    const rows = db
      .prepare(
        `SELECT m.uid, f.uid_validity AS validity FROM messages m
          JOIN folders f ON f.id = m.folder_id WHERE f.path = 'Trash'`
      )
      .all() as Array<{ uid: number; validity: number }>
    const folder = repo.getFolder(account.id, 'Trash')!
    expect(folder.uidValidity).toBe(1)
    expect(rows.every((row) => row.validity === folder.uidValidity)).toBe(true)
    const serverUids = imap.mailboxes.get('Trash')!.messages.map((message) => message.uid).sort()
    expect(rows.map((row) => row.uid).sort()).toEqual(serverUids)
  })
})
