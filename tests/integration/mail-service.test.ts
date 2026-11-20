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
import type { OAuthService } from '@main/auth/oauth'
import { defaultSettings } from '@shared/settings'
import { fixedClock, webRandom } from '@shared/runtime'
import type { Account, NewMailNotice, TokenSet } from '@shared/types'

const TOKEN = 'demo-token'
const EMAIL = 'demo@simplemail.test'
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const events: Array<{ channel: string; payload: unknown }> = []
const newMailNotices: NewMailNotice[] = []

let db: ReturnType<typeof openDatabase>
let repo: Repository
let imap: MockImapServer
let smtp: MockSmtpServer
let mail: MailService
let account: Account
let imapPort = 0
let smtpPort = 0

function fakeCrypto() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').replace(/^enc:/, '')
  }
}

const settings = {
  get: () => ({ ...defaultSettings, hidePromotions: false, llmEnabled: false }),
  update: vi.fn(),
  resetToDefaults: vi.fn()
} as unknown as SettingsStore

beforeAll(async () => {
  imap = new MockImapServer({ user: EMAIL, token: TOKEN })
  await seedMockMailboxes(imap)
  imap.addMailbox('Large', undefined, 1)
  imap.addMailbox('StaleFolder', undefined, 1)
  for (let i = 1; i <= 620; i++) {
    await imap.addMessage(
      'Large',
      [
        'From: Bulk Sender <bulk@test.test>',
        `To: Demo User <${EMAIL}>`,
        `Subject: Archived message ${i}`,
        'Date: Mon, 01 Jan 2024 09:00:00 +0000',
        `Message-ID: <bulk-${i}@test.test>`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        `Older body ${i}`
      ].join('\r\n'),
      [],
      new Date('2024-01-01T09:00:00Z')
    )
  }
  const imapStarted = await imap.start()
  imapPort = imapStarted.port
  smtp = new MockSmtpServer(EMAIL, { deliveryReceipts: true })
  smtp.setToken(TOKEN)
  const smtpStarted = await smtp.start()
  smtpPort = smtpStarted.port

  const dir = mkdtempSync(join(tmpdir(), 'simplemail-mail-'))
  db = openDatabase(join(dir, 'test.db'))
  repo = new Repository(db)
  const vault = new VaultTokenStore({ repository: repo, clock: fixedClock(1000), crypto: fakeCrypto() })
  const inlineCache = new InlineImageCache()

  mail = new MailService({
    repo,
    settings,
    vault,
    oauth: null,
    logger,
    clock: fixedClock(Date.UTC(2024, 5, 1)),
    random: webRandom,
    emit: (channel, payload) => events.push({ channel, payload }),
    createProvider: () => new ImapProvider({ host: '127.0.0.1', port: imapPort, secure: false }),
    createSmtp: (account, auth) =>
      new SmtpClient(
        { host: '127.0.0.1', port: smtpPort, secure: false, requireTls: false },
        auth,
        undefined,
        { authType: account.provider === 'imap' ? 'password' : 'oauth2' }
      ),
    sanitizer: mainSanitizer,
    http: new GuardedHttpClient(),
    openExternal: async () => {},
    inlineCache,
    demoToken: TOKEN,
    onNewMail: (notice) => newMailNotices.push(notice),
    reconnectDelaysMs: [20]
  })
  account = await mail.ensureDemoAccount(EMAIL, TOKEN)
  const result = await mail.syncAccount(account.id)
  expect(result.ok).toBe(true)
})

afterAll(async () => {
  await mail.shutdown()
  await imap.stop()
  await smtp.stop()
  db.close()
})

describe('mail sync and reading', () => {
  it('syncs folders and messages from the mock server', async () => {
    const folders = await mail.folders(account.id)
    expect(folders.map((f) => f.path)).toEqual(expect.arrayContaining(['INBOX', 'Sent', 'Junk', 'Trash', 'Archive']))
    const inbox = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
    expect(inbox).toHaveLength(7)
    expect(inbox.find((m) => m.uid === 1)?.subject).toBe('Welcome to SimpleMail')
    expect(inbox.find((m) => m.uid === 1)?.flags.seen).toBe(true)
  })

  it('backfills mail older than the bounded initial sync window', () => {
    expect(mail.countMessages({ accountId: account.id, folderPath: 'Large' })).toBe(620)
    const oldest = mail.listMessages({
      accountId: account.id,
      folderPath: 'Large',
      offset: 500,
      sort: 'oldest',
      limit: 1
    })
    expect(oldest[0]?.uid).toBe(1)
    const folder = repo.getFolder(account.id, 'Large')
    expect(folder?.backfillUid).toBe(0)
  })

  it('removes cached mail that vanished from the server', async () => {
    const before = mail.countMessages({ accountId: account.id, folderPath: 'Large' })
    expect(before).toBe(620)
    const large = imap.mailboxes.get('Large')
    expect(large).toBeTruthy()
    const removed = new Set([1, 2, 3, 4, 5])
    large!.messages = large!.messages.filter((message) => !removed.has(message.uid))
    const result = await mail.syncAccount(account.id, ['Large'], { force: true })
    expect(result.ok).toBe(true)
    expect(mail.countMessages({ accountId: account.id, folderPath: 'Large' })).toBe(615)
    const oldestRemaining = mail.listMessages({
      accountId: account.id,
      folderPath: 'Large',
      offset: 500,
      sort: 'oldest',
      limit: 1
    })
    expect(oldestRemaining[0]?.uid).toBe(6)
  })

  it('removes cached folders that disappear from the server', async () => {
    expect(repo.listFolders(account.id).some((folder) => folder.path === 'StaleFolder')).toBe(true)
    imap.mailboxes.delete('StaleFolder')
    const result = await mail.syncAccount(account.id, undefined, { force: true })
    expect(result.ok).toBe(true)
    expect(repo.listFolders(account.id).some((folder) => folder.path === 'StaleFolder')).toBe(false)
  })

  it('sanitizes and assesses a hostile message before returning it', async () => {
    const detail = await mail.getMessage(account.id, 'INBOX', 6)
    expect(detail.subject).toBe('Your account will be limited')
    expect(detail.html?.toLowerCase()).not.toContain('<script')
    expect(detail.html?.toLowerCase()).not.toContain('onerror')
    expect(detail.html).not.toContain('tracker.evil.test')
    expect(detail.suspicious?.severity).toBe('high')
    expect(detail.suspicious?.reasons.map((r) => r.code)).toContain('dmarc_fail')
    expect(detail.suspicious?.reasons.map((r) => r.code)).toContain('link_mismatch')
    expect(detail.hasBlockedImages).toBe(true)
  })

  it('resolves cid images through the app protocol and lists attachments', async () => {
    const welcome = await mail.getMessage(account.id, 'INBOX', 1)
    expect(welcome.html).toContain('simplemail-img://cid/')
    expect(welcome.html).not.toContain('cid:logo')
    expect(welcome.text).toMatch(/welcome/i)
    expect(welcome.text).toContain('This is a calm, safe inbox.')
    const attachment = await mail.getMessage(account.id, 'INBOX', 7)
    expect(attachment.attachments).toHaveLength(1)
    expect(attachment.attachments[0].filename).toBe('report.pdf')
    const bytes = await mail.getAttachment(account.id, 'INBOX', 7, attachment.attachments[0].id)
    expect(bytes.filename).toBe('report.pdf')
    expect(bytes.content.length).toBeGreaterThan(10)
  })

  it('blocks images until the user allows them for the message', async () => {
    const blocked = await mail.getMessage(account.id, 'INBOX', 5)
    expect(blocked.html).not.toContain('simplemail-img://remote/')
    const allowed = await mail.allowImages(account.id, 'INBOX', 5, 'message')
    expect(allowed.html).toContain('simplemail-img://remote/')
  })
})

describe('OAuth account management', () => {
  it('adds multiple Google accounts and refreshes an existing one instead of duplicating it', async () => {
    const vault = new VaultTokenStore({
      repository: repo,
      clock: fixedClock(1000),
      crypto: fakeCrypto()
    })
    let auth: { account: Account; tokens: TokenSet; persistentVault: boolean } | null = null
    const oauth = {
      startAuth: vi.fn(async () => {
        if (!auth) throw new Error('No OAuth result prepared')
        return auth
      }),
      createRefreshFn: () => async () => {
        if (!auth) throw new Error('No OAuth result prepared')
        return auth.tokens
      }
    } as unknown as OAuthService
    const oauthMail = new MailService({
      repo,
      settings,
      vault,
      oauth,
      logger,
      clock: fixedClock(Date.UTC(2024, 5, 1)),
      random: webRandom,
      emit: (channel, payload) => events.push({ channel, payload }),
      createProvider: () => new ImapProvider({ host: '127.0.0.1', port: imapPort, secure: false }),
      createSmtp: (account, smtpAuth) =>
        new SmtpClient(
          { host: '127.0.0.1', port: smtpPort, secure: false, requireTls: false },
          smtpAuth,
          undefined,
          { authType: account.provider === 'imap' ? 'password' : 'oauth2' }
        ),
      sanitizer: mainSanitizer,
      http: new GuardedHttpClient(),
      openExternal: async () => {},
      inlineCache: new InlineImageCache(),
      demoToken: TOKEN,
      reconnectDelaysMs: [20]
    })
    const tokens = (): TokenSet => ({
      accessToken: TOKEN,
      refreshToken: 'refresh-oauth',
      expiresAt: Date.UTC(2024, 5, 1) + 3_600_000
    })
    const oauthEmail = 'oauth@simplemail.test'
    const accountFor = (id: string, email: string): Account => ({
      id,
      provider: 'google',
      email,
      displayName: 'OAuth User',
      createdAt: 1
    })
    const createdIds: string[] = []
    try {
      auth = { account: accountFor(webRandom.uuid(), oauthEmail), tokens: tokens(), persistentVault: true }
      const first = await oauthMail.startOAuth('google')
      createdIds.push(first.id)
      expect(first.email).toBe(oauthEmail)
      const progress = events
        .filter((event) => event.channel === 'auth:progress')
        .map((event) => event.payload as { phase: string })
      expect(progress.some((event) => event.phase === 'saving')).toBe(true)
      expect(progress.some((event) => event.phase === 'syncing')).toBe(true)
      expect(progress.some((event) => event.phase === 'done')).toBe(true)

      auth = { account: accountFor(webRandom.uuid(), oauthEmail), tokens: tokens(), persistentVault: true }
      const second = await oauthMail.startOAuth('google')
      expect(second.id).toBe(first.id)
      expect(repo.listAccounts().filter((row) => row.email === oauthEmail)).toHaveLength(1)
      expect((await vault.load(first.id))?.accessToken).toBe(TOKEN)

      const secondEmail = 'oauth-two@simplemail.test'
      auth = { account: accountFor(webRandom.uuid(), secondEmail), tokens: tokens(), persistentVault: true }
      const third = await oauthMail.startOAuth('google')
      createdIds.push(third.id)
      expect(third.id).not.toBe(first.id)
      expect(repo.listAccounts().filter((row) => row.provider === 'google' && row.email === secondEmail)).toHaveLength(1)

      auth = {
        account: accountFor(first.id, 'different@simplemail.test'),
        tokens: tokens(),
        persistentVault: true
      }
      await expect(oauthMail.reauth(first.id)).rejects.toThrow(
        /different@simplemail\.test.*oauth@simplemail\.test/
      )
      expect((await vault.load(first.id))?.accessToken).toBe(TOKEN)
    } finally {
      await oauthMail.shutdown()
      for (const id of createdIds) repo.removeAccount(id)
    }
  })
})

describe('actions and moves', () => {
  it('moves messages and undoes the move with COPYUID', async () => {
    const result = await mail.moveMessages(account.id, 'INBOX', 'Archive', [2], { confirm: true })
    expect(result.queued).toBe(false)
    expect(result.count).toBe(1)
    expect(mail.listMessages({ accountId: account.id, folderPath: 'Archive' }).some((m) => m.subject === 'Lunch tomorrow?')).toBe(true)
    expect(mail.listMessages({ accountId: account.id, folderPath: 'INBOX' }).some((m) => m.uid === 2)).toBe(false)

    await mail.undoMove(account.id, result.moveId)
    expect(mail.listMessages({ accountId: account.id, folderPath: 'INBOX' }).some((m) => m.subject === 'Lunch tomorrow?')).toBe(true)
  })

  it('requires confirmation for bulk moves and records sender history', async () => {
    await expect(
      mail.moveMessages(account.id, 'INBOX', 'Archive', Array.from({ length: 51 }, (_, i) => i + 1))
    ).rejects.toThrow(/confirmation/)
    const recent = Date.UTC(2024, 4, 30)
    repo.recordSenderMove(account.id, 'sender:alice@friend.test', 'Newsletters', recent)
    repo.recordSenderMove(account.id, 'sender:alice@friend.test', 'Newsletters', recent + 1000)
    const suggestions = mail.suggest(account.id, 'INBOX', [2])
    const news = suggestions.find((s) => s.folder === 'Newsletters')
    expect(news).toBeTruthy()
    expect(news?.reason).toMatch(/moved 2 messages/)
  })

  it('marks flags and reports unread counts', async () => {
    await mail.action(account.id, 'INBOX', [3], 'markUnread')
    expect(mail.listMessages({ accountId: account.id, folderPath: 'INBOX', unreadOnly: true }).some((m) => m.uid === 3)).toBe(true)
    await mail.action(account.id, 'INBOX', [3], 'markRead')
    expect(mail.listMessages({ accountId: account.id, folderPath: 'INBOX', unreadOnly: true }).some((m) => m.uid === 3)).toBe(false)
  })
})

describe('password IMAP accounts', () => {
  const input = () => ({
    email: EMAIL,
    displayName: 'Generic Mailbox',
    username: EMAIL,
    password: TOKEN,
    imap: { host: '127.0.0.1', port: imapPort, secure: false },
    smtp: { host: '127.0.0.1', port: smtpPort, secure: false }
  })

  it('rejects bad credentials before persisting the account', async () => {
    await expect(mail.addImapAccount({ ...input(), password: 'wrong-password' })).rejects.toThrow(
      /IMAP check failed/i
    )
    expect(repo.listAccounts().some((row) => row.provider === 'imap')).toBe(false)
  })

  it('adds, verifies and syncs a password-authenticated mailbox', async () => {
    const added = await mail.addImapAccount(input())
    expect(added).toMatchObject({
      provider: 'imap',
      username: EMAIL,
      imap: input().imap,
      smtp: input().smtp
    })
    expect(repo.getAccount(added.id)?.imap?.port).toBe(imapPort)
    const folders = await mail.folders(added.id)
    expect(folders.some((folder) => folder.specialUse === 'inbox')).toBe(true)
    expect(mail.listMessages({ accountId: added.id, folderPath: 'INBOX', limit: 100 })).toHaveLength(7)
  })

  it('re-authorises with a replacement password', async () => {
    const account = repo.listAccounts().find((row) => row.provider === 'imap')!
    await expect(mail.reauth(account.id, 'wrong-password')).rejects.toThrow(/IMAP check failed/i)
    await expect(mail.reauth(account.id, TOKEN)).resolves.toMatchObject({ id: account.id })
  })
})

describe('background polling', () => {
  it('polls configured account inboxes on demand', async () => {
    const result = await mail.pollNow()
    expect(result.accounts).toBeGreaterThanOrEqual(1)
    expect(result.failures).toBe(0)
  })
})

describe('sync caching', () => {
  it('coalesces repeat full syncs but a manual sync bypasses the cooldown', async () => {
    const skipped = await mail.syncAccount(account.id)
    expect(skipped).toEqual({ ok: true, folders: 0 })
    const forced = await mail.syncAccount(account.id, undefined, { force: true })
    expect(forced.ok).toBe(true)
    expect(forced.folders).toBeGreaterThan(0)
  })
})

describe('classification tagging', () => {
  it('persists a user-triggered category and exposes it in the promotion group', () => {
    mail.setCategory(account.id, 'INBOX', 1, 'promotion')
    const promotions = mail.listMessages({ accountId: account.id, category: 'promotion', limit: 100 })
    expect(promotions.some((message) => message.uid === 1 && message.category === 'promotion')).toBe(true)
    expect(
      mail.countMessages({ accountId: account.id, category: 'promotion' })
    ).toBeGreaterThanOrEqual(1)
  })
})

describe('classification and subscriptions', () => {
  it('classifies cached mail locally and conservatively', async () => {
    await mail.classifyInBackground(account.id)
    const inbox = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
    expect(inbox.find((m) => m.uid === 3)?.category).toBe('transactional')
    expect(inbox.find((m) => m.uid === 4)?.category).toBe('subscription')
    expect(inbox.find((m) => m.uid === 5)?.category).toBe('promotion')
  })

  it('builds a subscriptions view and unsubscribes by email exactly once', async () => {
    const rows = mail.subscriptions(account.id)
    const news = rows.find((r) => r.address === 'news@list.test')
    expect(news).toBeTruthy()
    expect(news?.hasMailto).toBe(true)
    const before = smtp.messages.length
    const result = await mail.unsubscribe(account.id, 'INBOX', 4, 'mailto')
    expect(result.ok).toBe(true)
    expect(smtp.messages.length).toBe(before + 1)
    expect(smtp.messages.at(-1)?.to).toContain('unsub@list.test')
    // Regression: the recorded request must surface on the subscriptions row, otherwise
    // the view keeps showing the list as subscribed and the toggle does nothing.
    const after = mail.subscriptions(account.id)
    expect(after.find((r) => r.address === 'news@list.test')?.requestedAt).toBeTypeOf('number')
    expect(after.find((r) => r.address !== 'news@list.test' && r.requestedAt)).toBeUndefined()
  })

  it('refuses to unsubscribe from a suspicious message', async () => {
    await expect(mail.unsubscribe(account.id, 'INBOX', 6, 'browser')).rejects.toThrow(/suspicious/i)
  })
})

describe('sending', () => {
  it('sends exactly one SMTP message and copies it to Sent for the demo provider', async () => {
    const before = smtp.messages.length
    const sentFolderBefore = imap.mailboxes.get('Sent')!.messages.length
    const result = await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'Integration test',
      text: 'Hello from integration'
    })
    expect(result.messageId).toBeTruthy()
    expect(smtp.messages.length).toBe(before + 1)
    expect(smtp.messages.at(-1)?.subject).toBe('Integration test')
    expect(imap.mailboxes.get('Sent')!.messages.length).toBe(sentFolderBefore + 1)
  })

  it('adds Disposition-Notification-To only when a receipt is requested', async () => {
    const before = smtp.messages.length
    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'Receipt requested',
      text: 'Please confirm',
      requestReadReceipt: true
    })
    expect(smtp.messages.length).toBe(before + 1)
    expect(smtp.messages.at(-1)!.raw.toString()).toContain(
      'Disposition-Notification-To: demo@simplemail.test'
    )

    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'No receipt',
      text: 'Ordinary mail'
    })
    expect(smtp.messages.at(-1)!.raw.toString()).not.toContain('Disposition-Notification-To')
  })

  it('requests a delivery receipt only when the compose option is set', async () => {
    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'Delivery receipt',
      text: 'Notify me',
      requestDeliveryReceipt: true
    })
    expect(smtp.messages.at(-1)?.dsn).toEqual({
      ret: 'HDRS',
      notify: ['SUCCESS', 'FAILURE', 'DELAY']
    })

    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'No delivery receipt',
      text: 'Quiet'
    })
    expect(smtp.messages.at(-1)?.dsn).toBeUndefined()
  })

  it('delivers to Bcc recipients without exposing them in the message', async () => {
    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      cc: ['carol@friend.test'],
      bcc: ['hidden@friend.test', 'audit@friend.test'],
      subject: 'Blind copy',
      text: 'Hidden recipients only'
    })
    const last = smtp.messages.at(-1)!
    expect(last.envelopeTo).toEqual(
      expect.arrayContaining([
        'alice@friend.test',
        'carol@friend.test',
        'hidden@friend.test',
        'audit@friend.test'
      ])
    )
    const raw = last.raw.toString()
    expect(raw).not.toMatch(/^Bcc:/im)
    expect(raw).not.toContain('hidden@friend.test')
    expect(raw).not.toContain('audit@friend.test')
  })

  it('rejects invalid recipients before touching the network', async () => {
    const before = smtp.messages.length
    await expect(
      mail.sendMessage(account.id, { to: ['not-an-address'], subject: 'x', text: 'y' })
    ).rejects.toThrow(/valid recipient/i)
    expect(smtp.messages.length).toBe(before)
  })
})

describe('search', () => {
  it('searches cached mail with the query grammar', () => {
    expect(mail.search(account.id, 'receipt').some((m) => m.subject.includes('receipt'))).toBe(true)
    expect(mail.search(account.id, 'from:alice@friend.test').length).toBeGreaterThan(0)
    expect(mail.search(account.id, 'is:subscription').length).toBeGreaterThan(0)
    expect(mail.search(account.id, 'has:attachment').length).toBe(1)
    expect(() => mail.search(account.id, '((((')).not.toThrow()
  })
})

describe('empty trash', () => {
  it('permanently deletes Trash messages and leaves the Inbox alone', async () => {
    await mail.moveMessages(account.id, 'INBOX', 'Trash', [3], { confirm: true })
    expect(imap.mailboxes.get('Trash')!.messages.length).toBeGreaterThan(0)
    const inboxBefore = imap.mailboxes.get('INBOX')!.messages.length
    const result = await mail.emptyTrash(account.id)
    expect(result.deleted).toBeGreaterThan(0)
    expect(imap.mailboxes.get('Trash')!.messages.length).toBe(0)
    expect(imap.mailboxes.get('INBOX')!.messages.length).toBe(inboxBefore)
    expect(mail.listMessages({ accountId: account.id, folderPath: 'Trash' })).toHaveLength(0)
  })
})

describe('folder CRUD', () => {
  it('creates, renames and deletes custom folders against the server', async () => {
    const created = await mail.createFolder(account.id, undefined, 'Projects')
    expect(created.path).toBe('Projects')
    expect(created.folders.some((f) => f.path === 'Projects')).toBe(true)
    expect(imap.mailboxes.has('Projects')).toBe(true)

    await expect(mail.createFolder(account.id, undefined, 'projects')).rejects.toThrow(/already exists/i)
    await expect(mail.createFolder(account.id, 'MissingParent', 'Child')).rejects.toThrow(/parent folder/i)
    await expect(mail.createFolder(account.id, undefined, 'bad/name')).rejects.toThrow(/separator/i)

    const child = await mail.createFolder(account.id, 'Projects', '2025')
    expect(child.path).toBe('Projects/2025')
    expect(imap.mailboxes.has('Projects/2025')).toBe(true)

    const renamed = await mail.renameFolder(account.id, 'Projects', 'Work')
    expect(renamed.path).toBe('Work')
    const foldersAfterRename = await mail.folders(account.id)
    expect(foldersAfterRename.map((f) => f.path)).toEqual(
      expect.arrayContaining(['Work', 'Work/2025'])
    )
    expect(imap.mailboxes.has('Work')).toBe(true)
    expect(imap.mailboxes.has('Work/2025')).toBe(true)
    expect(imap.mailboxes.has('Projects')).toBe(false)

    await expect(mail.renameFolder(account.id, 'INBOX', 'Inbox2')).rejects.toThrow(/system folders/i)
    await expect(mail.deleteFolder(account.id, 'Work', true)).rejects.toThrow(/subfolders/i)
    await expect(mail.deleteFolder(account.id, 'INBOX', true)).rejects.toThrow(/system folders/i)

    const deletedChild = await mail.deleteFolder(account.id, 'Work/2025', true)
    expect(deletedChild.folders.some((f) => f.path === 'Work/2025')).toBe(false)
    const deletedParent = await mail.deleteFolder(account.id, 'Work', true)
    expect(deletedParent.folders.some((f) => f.path === 'Work')).toBe(false)
    expect(imap.mailboxes.has('Work')).toBe(false)
  })
})

describe('mark all read', () => {
  it('marks every message in the folder as seen', async () => {
    await mail.markAllRead(account.id, 'INBOX')
    const inbox = imap.mailboxes.get('INBOX')!
    expect(inbox.messages.length).toBeGreaterThan(0)
    expect(inbox.messages.every((message) => message.flags.has('\\Seen'))).toBe(true)
    expect(
      mail.listMessages({ accountId: account.id, folderPath: 'INBOX', unreadOnly: true })
    ).toHaveLength(0)
  })
})

describe('drafts and forwarded attachments', () => {
  it('saves, replaces and deletes a server-side draft', async () => {
    const first = await mail.saveDraft(account.id, {
      to: ['alice@friend.test'],
      subject: 'Draft one',
      text: 'First body'
    })
    expect(first.folderPath).toBe('Drafts')
    expect(first.uid).toBeTruthy()
    expect(imap.mailboxes.get('Drafts')!.messages.length).toBe(1)
    expect(imap.mailboxes.get('Drafts')!.messages[0].flags.has('\\Draft')).toBe(true)

    const second = await mail.saveDraft(account.id, {
      draftUid: first.uid,
      draftFolderPath: first.folderPath,
      to: ['alice@friend.test'],
      subject: 'Draft two',
      text: 'Second body'
    })
    expect(second.uid).not.toBe(first.uid)
    expect(imap.mailboxes.get('Drafts')!.messages.length).toBe(1)
    expect(imap.mailboxes.get('Drafts')!.messages[0].raw.toString()).toContain('Draft two')

    const before = smtp.messages.length
    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'Draft two',
      text: 'Second body',
      draftUid: second.uid,
      draftFolderPath: second.folderPath
    })
    expect(smtp.messages.length).toBe(before + 1)
    expect(imap.mailboxes.get('Drafts')!.messages.length).toBe(0)
  })

  it('sends a forwarded document attachment by reference', async () => {
    const inbox = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 50 })
    const withAttachment = inbox.find((message) => message.hasAttachments)
    expect(withAttachment).toBeTruthy()
    const detail = await mail.getMessage(account.id, withAttachment!.folderPath, withAttachment!.uid)
    const document = detail.attachments.find((attachment) => !attachment.contentId)
    expect(document).toBeTruthy()
    const before = smtp.messages.length
    await mail.sendMessage(account.id, {
      to: ['alice@friend.test'],
      subject: 'Fwd with attachment',
      text: 'See attached',
      remoteAttachments: [
        {
          accountId: account.id,
          folderPath: withAttachment!.folderPath,
          uid: withAttachment!.uid,
          attachmentId: document!.id,
          filename: document!.filename,
          size: document!.size,
          mimeType: document!.mimeType
        }
      ]
    })
    expect(smtp.messages.length).toBe(before + 1)
    const raw = smtp.messages.at(-1)!.raw.toString()
    expect(raw).toContain(document!.filename)
    expect(raw).toContain('application/pdf')
  })

  it('keeps a read-receipt request in the saved draft', async () => {
    const saved = await mail.saveDraft(account.id, {
      to: ['alice@friend.test'],
      subject: 'Draft with receipt',
      text: 'Please confirm',
      requestReadReceipt: true
    })
    expect(saved.folderPath).toBe('Drafts')
    const raw = imap.mailboxes.get('Drafts')!.messages.at(-1)!.raw.toString()
    expect(raw).toContain('Disposition-Notification-To: demo@simplemail.test')
  })
})

describe('confirmed rules', () => {
  it('validates, lists, toggles, applies and deletes a sender rule', async () => {
    const folders = await mail.folders(account.id)
    const target = folders.find((folder) => folder.specialUse === 'archive')?.path
    expect(target).toBeTruthy()

    expect(() =>
      mail.addRule(account.id, {
        matchType: 'sender',
        matchValue: 'not-an-address',
        targetFolder: target!
      })
    ).toThrow(/complete email address/i)
    expect(() =>
      mail.addRule(account.id, {
        matchType: 'sender',
        matchValue: 'docs@work.test',
        targetFolder: 'INBOX'
      })
    ).toThrow(/other than Inbox/i)

    const rule = mail.addRule(account.id, {
      matchType: 'sender',
      matchValue: 'Docs@Work.Test',
      targetFolder: target!
    })
    expect(rule).toMatchObject({
      matchType: 'sender',
      matchValue: 'docs@work.test',
      targetFolder: target,
      enabled: true
    })
    expect(mail.listRules(account.id)).toHaveLength(1)

    const paused = mail.setRuleEnabled(account.id, rule.id, false)
    expect(paused.enabled).toBe(false)
    mail.setRuleEnabled(account.id, rule.id, true)

    const inboxBefore = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
    expect(inboxBefore.some((message) => message.from.some((from) => from.address === 'docs@work.test'))).toBe(true)

    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await mail.syncAccount(account.id, undefined, { force: true })
        if (result.folders > 0) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const inboxAfter = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
    expect(inboxAfter.some((message) => message.from.some((from) => from.address === 'docs@work.test'))).toBe(false)
    const archive = mail.listMessages({ accountId: account.id, folderPath: target!, limit: 100 })
    expect(archive.some((message) => message.from.some((from) => from.address === 'docs@work.test'))).toBe(true)

    mail.deleteRule(account.id, rule.id)
    expect(mail.listRules(account.id)).toHaveLength(0)
  })
})

describe('offline queue inspection', () => {
  it('lists, retries, reports conflicts and cancels queued actions', async () => {
    const flagsId = repo.addOutbox(
      account.id,
      'flags',
      { folderPath: 'INBOX', uids: [3], flags: { seen: true } },
      1
    )
    expect(mail.listOutbox(account.id).map((item) => item.id)).toContain(flagsId)
    const afterRetry = await mail.retryOutboxItem(account.id, flagsId)
    expect(afterRetry.map((item) => item.id)).not.toContain(flagsId)

    const conflictId = repo.addOutbox(
      account.id,
      'move',
      { from: 'INBOX', to: 'Folder That Does Not Exist', uids: [2] },
      2
    )
    const conflicted = await mail.retryOutboxItem(account.id, conflictId)
    expect(conflicted.find((item) => item.id === conflictId)).toMatchObject({
      status: 'error',
      op: 'move'
    })
    expect(conflicted.find((item) => item.id === conflictId)?.error).toBeTruthy()
    expect(repo.pendingCount(account.id)).toBe(1)

    const cancelled = mail.cancelOutboxItem(account.id, conflictId)
    expect(cancelled.find((item) => item.id === conflictId)).toBeUndefined()
  })
})

describe('IDLE connection recovery', () => {
  it('reconnects after an unexpected socket close and syncs INBOX', async () => {
    const before = imap.connections
    imap.disconnectClients()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(imap.connections).toBeGreaterThan(before)
    await mail.syncAccount(account.id, ['INBOX'])
  })
})

describe('local tags', () => {
  it('adds, counts, filters and removes tags without changing the folder', () => {
    const before = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
    const target = before.find((row) => !row.category) ?? before[0]
    expect(target).toBeTruthy()
    expect(target.tags ?? []).toEqual([])

    mail.addTag(account.id, 'INBOX', target.uid, ['Needs reply', 'needs reply', '  '])
    const stack = mail.listMessages({ accountId: account.id, tag: 'needs reply' })
    expect(stack.map((row) => row.uid)).toContain(target.uid)
    expect(stack.find((row) => row.uid === target.uid)?.tags).toEqual(['Needs reply'])
    expect(mail.listTags(account.id).find((row) => row.tag === 'Needs reply')?.count).toBe(1)

    // The tag is local metadata; the message stays in the same folder.
    expect(mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })).toHaveLength(
      before.length
    )

    mail.removeTag(account.id, 'INBOX', target.uid, 'needs reply')
    expect(mail.listMessages({ accountId: account.id, tag: 'Needs reply' })).toEqual([])
    expect(mail.listTags(account.id).some((row) => row.tag === 'Needs reply')).toBe(false)
  })

  it('stores the assistant category as a removable tag', async () => {
    const inbox = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
    const target = inbox[inbox.length - 1]
    expect(target).toBeTruthy()
    mail.setCategory(account.id, 'INBOX', target.uid, 'notification')
    const detail = await mail.getMessage(account.id, 'INBOX', target.uid)
    expect(detail.category).toBe('notification')
    expect(detail.tags).toContain('notification')
    expect(mail.listTags(account.id).some((row) => row.tag === 'notification')).toBe(true)
  })
})

describe('read receipts', () => {
  it('sends one confirmed MDN to the original sender and records it', async () => {
    const folder = repo.getFolder(account.id, 'INBOX')!
    const uid = 900
    repo.upsertHeaders(
      account.id,
      'INBOX',
      folder.uidValidity ?? 0,
      [
        {
          uid,
          messageId: 'receipt-source@list.test',
          subject: 'Please confirm',
          from: [{ name: 'Alice', address: 'alice@friend.test' }],
          to: [{ address: EMAIL }],
          date: Date.UTC(2024, 4, 1),
          size: 500,
          flags: {
            seen: false,
            flagged: false,
            answered: false,
            deleted: false,
            draft: false,
            junk: false,
            notJunk: false
          },
          hasAttachments: false,
          snippet: 'Please confirm you saw this',
          references: [],
          headers: {
            'disposition-notification-to': ['Alice <alice@friend.test>'],
            'message-id': ['<receipt-source@list.test>']
          }
        }
      ],
      Date.UTC(2024, 4, 1)
    )

    const detail = await mail.getMessage(account.id, 'INBOX', uid)
    expect(detail.readReceipt).toEqual({ requested: true, to: 'alice@friend.test', sent: false })

    const before = smtp.messages.length
    const result = await mail.sendReadReceipt(account.id, 'INBOX', uid, true)
    expect(result).toEqual({ sent: true, to: 'alice@friend.test' })
    expect(smtp.messages.length).toBe(before + 1)
    const raw = smtp.messages.at(-1)!.raw.toString()
    expect(raw).toContain('multipart/report; report-type=disposition-notification')
    expect(raw).toContain('Original-Message-ID: <receipt-source@list.test>')

    await expect(mail.sendReadReceipt(account.id, 'INBOX', uid, true)).rejects.toThrow(
      /already sent/i
    )
    await expect(mail.sendReadReceipt(account.id, 'INBOX', uid, false)).rejects.toThrow(
      /confirmation/i
    )
  })
})

describe('automatic rule offers', () => {
  const offersFor = (matchValue: string) =>
    events.filter(
      (event) =>
        event.channel === 'sort:rule-offer' &&
        (event.payload as { matchValue?: string }).matchValue === matchValue
    )

  it('offers a sender rule after three manual moves into the same folder', async () => {
    // "Large" is seeded with 620 messages that all come from bulk@test.test.
    for (const uid of [6, 7, 8]) {
      const result = await mail.moveMessages(account.id, 'Large', 'Archive', [uid], { confirm: true })
      expect(result.queued).toBe(false)
    }
    const offers = offersFor('bulk@test.test')
    expect(offers).toHaveLength(1)
    expect(offers[0].payload).toMatchObject({
      accountId: account.id,
      matchType: 'sender',
      matchValue: 'bulk@test.test',
      targetFolder: 'Archive',
      count: 3
    })
  })

  it('does not offer a rule into Junk', async () => {
    for (const uid of [9, 10, 11]) {
      await mail.moveMessages(account.id, 'Large', 'Junk', [uid], { confirm: true })
    }
    expect(offersFor('bulk@test.test').map((event) => (event.payload as { targetFolder: string }).targetFolder))
      .not.toContain('Junk')
  })

  it('stops offering once a covering rule exists', async () => {
    mail.addRule(account.id, {
      matchType: 'sender',
      matchValue: 'bulk@test.test',
      targetFolder: 'Archive'
    })
    // Clear history and the per-session cache, then repeat the manual moves.
    mail.resetSortingData(account.id)
    const before = offersFor('bulk@test.test').length
    for (const uid of [12, 13, 14]) {
      await mail.moveMessages(account.id, 'Large', 'Archive', [uid], { confirm: true })
    }
    expect(offersFor('bulk@test.test')).toHaveLength(before)
  })
})

describe('junk workflow', () => {
  it('moves to Junk, applies the Junk keyword, restores it, then empties Junk', async () => {
    await mail.syncAccount(account.id, ['INBOX'])
    const source = mail.listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 50 })[0]
    expect(source).toBeTruthy()
    const subject = source.subject

    const junked = await mail.reportJunk(account.id, 'INBOX', [source.uid], 'junk')
    expect(junked).toMatchObject({ ok: true, moved: 1, target: 'Junk', keywordApplied: true })
    const inJunk = mail
      .listMessages({ accountId: account.id, folderPath: 'Junk', limit: 100 })
      .find((message) => message.subject === subject)!
    expect(inJunk.flags.junk).toBe(true)
    expect(inJunk.flags.notJunk).toBe(false)

    const restored = await mail.reportJunk(account.id, 'Junk', [inJunk.uid], 'notJunk')
    expect(restored).toMatchObject({ ok: true, moved: 1, target: 'INBOX', keywordApplied: true })
    const inInbox = mail
      .listMessages({ accountId: account.id, folderPath: 'INBOX', limit: 100 })
      .find((message) => message.subject === subject)!
    expect(inInbox.flags.notJunk).toBe(true)
    expect(inInbox.flags.junk).toBe(false)

    await mail.reportJunk(account.id, 'INBOX', [inInbox.uid], 'junk')
    const deleted = await mail.emptyJunk(account.id)
    expect(deleted.deleted).toBeGreaterThan(0)
    expect(mail.listMessages({ accountId: account.id, folderPath: 'Junk', limit: 100 })).toHaveLength(0)
  })
})

describe('new mail alerts', () => {
  it('notifies once for unread INBOX arrivals only', async () => {
    expect(newMailNotices).toHaveLength(0)
    const arrival = await imap.addMessage(
      'INBOX',
      [
        'From: Background Sender <background@test.test>',
        `To: Demo User <${EMAIL}>`,
        'Subject: Background arrival',
        'Date: Sat, 01 Jun 2024 10:00:00 +0000',
        'Message-ID: <background-arrival@test.test>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'This message arrived in the background.'
      ].join('\r\n'),
      [],
      new Date('2024-06-01T10:00:00Z')
    )

    const result = await mail.syncAccount(account.id, ['INBOX'], { force: true })
    expect(result.ok).toBe(true)
    expect(newMailNotices).toHaveLength(1)
    expect(newMailNotices[0]).toMatchObject({
      accountId: account.id,
      accountEmail: EMAIL,
      folderPath: 'INBOX',
      count: 1
    })
    expect(newMailNotices[0].messages[0]).toMatchObject({
      uid: arrival.uid,
      subject: 'Background arrival'
    })

    // A second sync sees no new UID and must not repeat the alert.
    await mail.syncAccount(account.id, ['INBOX'], { force: true })
    expect(newMailNotices).toHaveLength(1)

    // Mail that arrives already read is cached but is not announced.
    await imap.addMessage(
      'INBOX',
      [
        'From: Quiet Sender <quiet@test.test>',
        `To: Demo User <${EMAIL}>`,
        'Subject: Already read',
        'Date: Sat, 01 Jun 2024 10:05:00 +0000',
        'Message-ID: <already-read@test.test>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Read elsewhere before sync.'
      ].join('\r\n'),
      ['\\Seen'],
      new Date('2024-06-01T10:05:00Z')
    )
    await mail.syncAccount(account.id, ['INBOX'], { force: true })
    expect(newMailNotices).toHaveLength(1)
  })
})

describe('unsubscribe follow-up', () => {
  it('flags a sender only after new mail passes the grace period', async () => {
    const now = Date.UTC(2024, 5, 1)
    const sender = mail.subscriptions(account.id)[0]
    expect(sender).toBeTruthy()
    const key = `sender:${sender.address.toLowerCase()}`
    repo.recordUnsubscribe(account.id, key, 'browser', Math.min(now - 20 * 86_400_000, sender.lastDate - 1000))
    const due = mail.subscriptions(account.id).find((row) => row.address === sender.address)!
    expect(due.followUpDue).toBe(true)
    expect(due.followUpDays).toBe(14)

    repo.recordUnsubscribe(account.id, key, 'browser', now - 2 * 86_400_000)
    const recent = mail.subscriptions(account.id).find((row) => row.address === sender.address)!
    expect(recent.followUpDue).toBe(false)
  })
})
