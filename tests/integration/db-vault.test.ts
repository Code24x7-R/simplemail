import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrate, migrations, openDatabase } from '@main/db/database'
import { Repository } from '@main/db/repository'
import { VaultTokenStore, TokenVaultUnavailable } from '@main/auth/vault'
import { ArchiveStore } from '@main/db/archive-store'
import { fixedClock } from '@shared/runtime'
import type { Account, TokenSet } from '@shared/types'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const account: Account = {
  id: 'a1',
  provider: 'google',
  email: 'a@example.test',
  displayName: 'A',
  createdAt: 1
}

const tokens: TokenSet = {
  accessToken: 'access',
  refreshToken: 'refresh',
  expiresAt: 123456,
  tokenType: 'Bearer'
}

function fakeCrypto(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').replace(/^enc:/, '')
  }
}

const unflagged = {
  seen: false,
  flagged: false,
  answered: false,
  deleted: false,
  draft: false,
  junk: false,
  notJunk: false
}

function cachedHeader(uid: number, messageId: string, subject: string) {
  return {
    uid,
    messageId,
    subject,
    from: [{ address: 'sender@test.test' }],
    to: [{ address: 'a@example.test' }],
    date: 100 + uid,
    size: 10,
    flags: { ...unflagged },
    hasAttachments: false,
    snippet: subject.toLowerCase(),
    references: [],
    headers: {}
  }
}

function testFolder(accountId: string, path: string, specialUse: 'inbox' | 'trash') {
  return { accountId, path, name: path, delimiter: '/', specialUse, attributes: [] }
}

describe('database and repository', () => {
  it('runs all migrations and records the schema version', () => {
    const db = openDatabase(':memory:', { memory: true })
    expect(Number(db.pragma('user_version', { simple: true }))).toBe(7)
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('message_tags','read_receipts')`).get()
    ).toEqual({ n: 2 })
    db.close()
  })

  it('migrates a previous-version database without losing rows', () => {
    const db = new Database(':memory:')
    migrations[0].up(db)
    db.pragma('user_version = 1')
    db.prepare(
      `INSERT INTO accounts (id, provider, email, display_name, created_at) VALUES ('old','google','old@x.test','Old',1)`
    ).run()
    db.prepare(
      `INSERT INTO folders (account_id, path, name, delimiter, special_use) VALUES ('old','INBOX','INBOX','/','inbox')`
    ).run()
    db.prepare(
      `INSERT INTO messages (account_id, folder_id, uid, uid_validity, message_id, subject, date, created_at)
       VALUES ('old', 1, 1, 1, 'm1', 'Hello', 0, 0)`
    ).run()
    expect(migrate(db)).toBe(7)
    const columns = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>
    expect(columns.some((c) => c.name === 'suspicious_json')).toBe(true)
    const folderColumns = db.prepare(`PRAGMA table_info(folders)`).all() as Array<{ name: string }>
    expect(folderColumns.some((c) => c.name === 'backfill_uid')).toBe(true)
    expect(db.prepare(`SELECT backfill_uid FROM folders WHERE path = 'INBOX'`).get()).toEqual({ backfill_uid: 0 })
    const threadColumns = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>
    expect(threadColumns.some((c) => c.name === 'thread_key')).toBe(true)
    expect(db.prepare(`SELECT thread_key FROM messages WHERE message_id = 'm1'`).get()).toEqual({
      thread_key: 'm1'
    })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM accounts`).get()).toEqual({ n: 1 })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM messages`).get()).toEqual({ n: 1 })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM message_tags`).get()).toEqual({ n: 0 })
    db.close()
  })

  it('backs up a corrupt cache and recreates an empty database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simplemail-corrupt-'))
    const path = join(dir, 'cache.db')
    writeFileSync(path, 'this is not a sqlite database')
    const recovered: Array<{ backupPath: string; reason: string }> = []
    const db = openDatabase(path, {
      integrityCheck: true,
      now: () => Date.UTC(2026, 10, 15, 12, 0, 0),
      onRecovery: (info) => {
        recovered.push({ backupPath: info.backupPath, reason: info.reason })
      }
    })
    expect(recovered).toHaveLength(1)
    expect(recovered[0].backupPath).toContain('.corrupt-')
    expect(existsSync(recovered[0].backupPath)).toBe(true)
    expect(Number(db.pragma('user_version', { simple: true }))).toBe(7)
    expect(db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 })
    db.close()
  })

  it('resets folder sync cursors when the cache is cleared', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    repo.updateFolderState('a1', 'INBOX', {
      uidValidity: 1,
      uidNext: 42,
      highestModSeq: 9,
      backfillUid: 12,
      total: 41
    })
    repo.clearCache()
    expect(repo.getFolder('a1', 'INBOX')).toMatchObject({
      uidValidity: undefined,
      uidNext: undefined,
      highestModSeq: undefined,
      backfillUid: undefined,
      total: undefined
    })
    db.close()
  })

  it('enforces the cache cap by dropping the oldest bodies first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simplemail-cap-'))
    const db = openDatabase(join(dir, 'cache.db'))
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    const flags = {
      seen: false,
      flagged: false,
      answered: false,
      deleted: false,
      draft: false,
      junk: false,
      notJunk: false
    }
    repo.upsertHeaders(
      'a1',
      'INBOX',
      1,
      Array.from({ length: 10 }, (_, i) => ({
        uid: i + 1,
        messageId: `cap-${i + 1}@test`,
        subject: `Cached message ${i + 1}`,
        from: [{ address: 'sender@test.test' }],
        to: [{ address: 'a@example.test' }],
        date: 1000 + i,
        size: 1_000_000,
        flags,
        hasAttachments: false,
        snippet: `snippet ${i + 1}`,
        references: [],
        headers: {}
      })),
      1
    )
    db.prepare(`UPDATE messages SET html = ?, text = ?, body_fetched = 1`).run(
      'x'.repeat(1_000_000),
      'y'.repeat(1_000_000)
    )
    const before = repo.cacheBytes()
    const result = repo.enforceCacheCap(Math.floor(before / 2))
    expect(result.clearedBodies).toBeGreaterThan(0)
    expect(result.afterBytes).toBeLessThan(before)
    expect(repo.countMessages({ accountId: 'a1', folderPath: 'INBOX' })).toBe(10)
    const remaining = db
      .prepare(`SELECT COUNT(*) AS n FROM messages WHERE body_fetched = 1`)
      .get() as { n: number }
    expect(remaining.n).toBeLessThan(10)
    db.close()
  })

  it('stores folders and messages and supports full-text search', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    repo.upsertHeaders(
      'a1',
      'INBOX',
      1,
      [
        {
          uid: 1,
          messageId: 'm1',
          subject: 'Quarterly invoice',
          from: [{ name: 'Billing', address: 'billing@shop.test' }],
          to: [{ address: 'a@example.test' }],
          date: 100,
          size: 10,
          flags: { seen: false, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
          hasAttachments: false,
          snippet: 'Please pay the attached invoice',
          references: [],
          headers: { 'list-id': ['Shop <shop.test>'] }
        }
      ],
      1
    )
    expect(repo.listMessages({ accountId: 'a1', folderPath: 'INBOX' }).length).toBe(1)
    expect(repo.listMessages({ accountId: 'a1', excludeFolderPath: 'INBOX' })).toHaveLength(0)
    expect(repo.countMessages({ accountId: 'a1', excludeFolderPath: 'INBOX' })).toBe(0)
    expect(repo.listMessages({ accountId: 'a1', excludeFolderPath: 'Archive' })).toHaveLength(1)
    expect(repo.search({ accountId: 'a1', match: '"invoice"' }).length).toBe(1)
    expect(repo.search({ accountId: 'a1', match: 'from_text:"billing@shop.test"' }).length).toBe(1)
    expect(repo.search({ accountId: 'a1', match: 'nothing' }).length).toBe(0)
    repo.setFlags('a1', 'INBOX', [1], { seen: true })
    expect(repo.listMessages({ accountId: 'a1', unreadOnly: true }).length).toBe(0)
    expect(repo.countMessages({ accountId: 'a1', folderPath: 'INBOX' })).toBe(1)
    db.close()
  })

  it('resets a folder cache when UIDVALIDITY changes', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    repo.upsertHeaders('a1', 'INBOX', 1, [
      {
        uid: 1, messageId: 'm1', subject: 'Old', from: [], to: [], date: 1, size: 1,
        flags: { seen: false, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: false, snippet: 'old', references: [], headers: {}
      }
    ], 1)
    repo.resetFolder('a1', 'INBOX')
    expect(repo.listMessages({ accountId: 'a1', folderPath: 'INBOX' })).toHaveLength(0)
    expect(repo.search({ accountId: 'a1', match: '"old"' })).toHaveLength(0)
    db.close()
  })

  it('relocates cached mail without tripping the message UID unique constraint', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [testFolder('a1', 'INBOX', 'inbox'), testFolder('a1', 'Trash', 'trash')])
    // Some servers hand out one UIDVALIDITY for every mailbox, so a moved row
    // can collide with a row the destination already caches at the same UID.
    repo.updateFolderState('a1', 'INBOX', { uidValidity: 1 })
    repo.updateFolderState('a1', 'Trash', { uidValidity: 1 })
    repo.upsertHeaders('a1', 'INBOX', 1, [cachedHeader(1, 'inbox-one@test', 'Inbox one')], 1)
    repo.upsertHeaders('a1', 'Trash', 1, [cachedHeader(1, 'trash-one@test', 'Trash one')], 1)

    expect(() => repo.moveCachedMapped('a1', 'INBOX', 'Trash', [[1, 1]])).not.toThrow()
    const trash = repo.listMessages({ accountId: 'a1', folderPath: 'Trash' })
    expect(trash).toHaveLength(1)
    expect(trash[0].subject).toBe('Inbox one')
    db.close()
  })

  it('adopts the destination UIDVALIDITY when cached mail moves folders', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [testFolder('a1', 'INBOX', 'inbox'), testFolder('a1', 'Trash', 'trash')])
    repo.updateFolderState('a1', 'INBOX', { uidValidity: 1 })
    repo.updateFolderState('a1', 'Trash', { uidValidity: 9 })
    repo.upsertHeaders('a1', 'INBOX', 1, [cachedHeader(2, 'move-me@test', 'Move me')], 1)

    repo.moveCachedMapped('a1', 'INBOX', 'Trash', [[2, 5]])
    const rows = db
      .prepare(`SELECT uid, uid_validity FROM messages WHERE account_id = 'a1' ORDER BY uid`)
      .all()
    expect(rows).toEqual([{ uid: 5, uid_validity: 9 }])
    db.close()
  })

  it('re-aligns a cached row whose UIDVALIDITY differs from its folder on sync', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [testFolder('a1', 'INBOX', 'inbox'), testFolder('a1', 'Trash', 'trash')])
    repo.updateFolderState('a1', 'INBOX', { uidValidity: 1 })
    repo.upsertHeaders('a1', 'INBOX', 1, [cachedHeader(4, 'moved@test', 'Moved')], 1)
    // Trash has not been synced yet, so the move cannot know its UIDVALIDITY.
    repo.moveCached('a1', 'INBOX', 'Trash', [4])

    repo.upsertHeaders('a1', 'Trash', 9, [cachedHeader(4, 'moved@test', 'Moved')], 1)
    const rows = db
      .prepare(`SELECT uid, uid_validity FROM messages WHERE account_id = 'a1' ORDER BY uid`)
      .all()
    expect(rows).toEqual([{ uid: 4, uid_validity: 9 }])
    db.close()
  })

  it('heals rows cached under a foreign UIDVALIDITY when migrating', () => {
    const db = new Database(':memory:')
    for (const migration of migrations.filter((m) => m.version <= 5)) migration.up(db)
    db.pragma('user_version = 5')
    db.prepare(
      `INSERT INTO folders (id, account_id, path, name, delimiter, special_use, uid_validity)
       VALUES (1, 'a1', 'Trash', 'Trash', '/', 'trash', 9)`
    ).run()
    db.prepare(
      `INSERT INTO messages (account_id, folder_id, uid, uid_validity, message_id, subject, date, created_at)
       VALUES ('a1', 1, 5, 1, 'stale@test', 'Stale', 0, 0),
              ('a1', 1, 7, 1, 'dup@test', 'Duplicate', 0, 0),
              ('a1', 1, 7, 9, 'current@test', 'Current', 0, 0)`
    ).run()

    expect(migrate(db)).toBe(7)
    const rows = db.prepare(`SELECT uid, uid_validity, message_id FROM messages ORDER BY uid, message_id`).all()
    expect(rows).toEqual([
      { uid: 5, uid_validity: 9, message_id: 'stale@test' },
      { uid: 7, uid_validity: 9, message_id: 'current@test' }
    ])
    db.close()
  })

  it('drops a subscription when all its mail is in Trash', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [testFolder('a1', 'INBOX', 'inbox'), testFolder('a1', 'Trash', 'trash')])
    repo.updateFolderState('a1', 'INBOX', { uidValidity: 1 })
    repo.updateFolderState('a1', 'Trash', { uidValidity: 1 })
    repo.upsertHeaders('a1', 'INBOX', 1, [cachedHeader(1, 'news@test', 'Newsletter')], 1)
    db.prepare(`UPDATE messages SET category = 'subscription'`).run()
    expect(repo.subscriptionAggregates('a1')).toHaveLength(1)
    repo.moveCached('a1', 'INBOX', 'Trash', [1])
    expect(repo.subscriptionAggregates('a1')).toHaveLength(0)
    db.close()
  })

  it('derives thread keys, quick filters, sorting and recent contacts', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    repo.upsertHeaders('a1', 'INBOX', 1, [
      {
        uid: 1, messageId: 'root@test', subject: 'A', from: [{ name: 'Zed', address: 'zed@test.test' }],
        to: [{ address: 'a@example.test' }], date: 100, size: 1,
        flags: { seen: false, flagged: true, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: true, snippet: 'first', references: [], headers: {}
      },
      {
        uid: 2, messageId: 'reply@test', subject: 'B', from: [{ name: 'Alice', address: 'alice@test.test' }],
        to: [{ address: 'a@example.test' }], date: 200, size: 1,
        flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: false, snippet: 'second', references: ['<root@test>'], headers: {}
      }
    ], 1)
    const all = repo.listMessages({ accountId: 'a1', folderPath: 'INBOX' })
    expect(all[0].threadKey).toBe('root@test')
    expect(all[1].threadKey).toBe('root@test')
    expect(repo.listMessages({ accountId: 'a1', unreadOnly: true })).toHaveLength(1)
    expect(repo.listMessages({ accountId: 'a1', starredOnly: true })[0].uid).toBe(1)
    expect(repo.listMessages({ accountId: 'a1', hasAttachments: true })[0].uid).toBe(1)
    expect(repo.listMessages({ accountId: 'a1', sort: 'oldest' })[0].uid).toBe(1)
    expect(repo.listMessages({ accountId: 'a1', sort: 'sender' })[0].from[0].name).toBe('Alice')
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'Archive', name: 'Archive', delimiter: '/', specialUse: 'archive', attributes: [] }
    ])
    repo.upsertHeaders(
      'a1',
      'Archive',
      1,
      [
        {
          uid: 9,
          messageId: 'archive-reply@test',
          subject: 'C',
          from: [{ name: 'Alice', address: 'alice@test.test' }],
          to: [{ address: 'a@example.test' }],
          date: 300,
          size: 1,
          flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
          hasAttachments: false,
          snippet: 'third',
          inReplyTo: '<root@test>',
          references: ['<root@test>'],
          headers: {}
        }
      ],
      1
    )
    const thread = repo.listThreadMembers('a1', ['root@test'])
    expect(thread.map((message) => message.folderPath)).toEqual(['INBOX', 'INBOX', 'Archive'])
    expect(thread.every((message) => message.threadKey === 'root@test')).toBe(true)
    const crossFolder = repo.listThreadMembers('a1', ['root@test'], { excludeFolderPath: 'INBOX' })
    expect(crossFolder).toHaveLength(1)
    expect(crossFolder[0]).toMatchObject({ folderPath: 'Archive', uid: 9 })
    expect(repo.listThreadMembers('a1', [])).toEqual([])
    const contacts = repo.recentContacts('a1')
    expect(contacts.some((c) => c.address === 'alice@test.test')).toBe(true)
    expect(contacts.some((c) => c.address === 'zed@test.test')).toBe(true)
    db.close()
  })

  it('stores IMAP server settings and username for password accounts', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    const imapAccount: Account = {
      id: 'imap1',
      provider: 'imap',
      email: 'user@example.test',
      displayName: 'Example Mail',
      createdAt: 10,
      username: 'login@example.test',
      imap: { host: 'imap.example.test', port: 993, secure: true },
      smtp: { host: 'smtp.example.test', port: 587, secure: false }
    }
    repo.upsertAccount(imapAccount)
    expect(repo.getAccount('imap1')).toMatchObject({
      provider: 'imap',
      username: 'login@example.test',
      imap: { host: 'imap.example.test', port: 993, secure: true },
      smtp: { host: 'smtp.example.test', port: 587, secure: false }
    })
    expect(repo.listAccounts().find((row) => row.id === 'imap1')?.imap?.secure).toBe(true)
    db.close()
  })

  it('removes an account and all of its local data', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    repo.addOutbox('a1', 'flags', {}, 1)
    repo.recordSenderMove('a1', 'sender:x@y.test', 'Archive', 1)
    repo.removeAccount('a1')
    expect(repo.listAccounts()).toHaveLength(0)
    expect(repo.listFolders('a1')).toHaveLength(0)
    expect(repo.pendingCount('a1')).toBe(0)
    expect(repo.loadHistory('a1')).toHaveLength(0)
    db.close()
  })

  it('aggregates subscriptions and records moves', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    repo.upsertFolders('a1', [
      { accountId: 'a1', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    repo.upsertHeaders('a1', 'INBOX', 1, [
      {
        uid: 1, messageId: 'n1', subject: 'News', from: [{ name: 'News', address: 'news@list.test' }],
        to: [], date: 1000, size: 1,
        flags: { seen: false, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: false, snippet: 'news', references: [], headers: {}
      }
    ], 1)
    repo.setClassification('a1', 'INBOX', 1, 'subscription', 0.9, ['list-id'], 1)
    const rows = repo.subscriptionAggregates('a1')
    expect(rows[0]).toMatchObject({ address: 'news@list.test', name: 'News', count: 1, unread: 1 })
    repo.recordSenderMove('a1', 'sender:news@list.test', 'Newsletters', 5000)
    expect(repo.loadHistory('a1')[0]).toMatchObject({ senderKey: 'sender:news@list.test', count: 1 })
    db.close()
  })
})

describe('token vault', () => {
  it('round-trips encrypted tokens through the database', async () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    const vault = new VaultTokenStore({ repository: repo, clock: fixedClock(1), crypto: fakeCrypto(true) })
    await vault.save('a1', tokens)
    const row = repo.getTokenRow('a1')
    expect(row?.accessCipher).not.toContain('access')
    const loaded = await vault.load('a1')
    expect(loaded).toMatchObject({ accessToken: 'access', refreshToken: 'refresh', expiresAt: 123456 })
    await vault.clear('a1')
    expect(repo.getTokenRow('a1')).toBeNull()
    db.close()
  })

  it('refuses to persist plaintext when encryption is unavailable', async () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    repo.upsertAccount(account)
    const vault = new VaultTokenStore({ repository: repo, clock: fixedClock(1), crypto: fakeCrypto(false) })
    await expect(vault.save('a1', tokens)).rejects.toBeInstanceOf(TokenVaultUnavailable)
    expect(repo.getTokenRow('a1')).toBeNull()
    // Session-only tokens are still usable.
    expect(await vault.load('a1')).toMatchObject({ accessToken: 'access' })
    db.close()
  })
})

describe('archive store', () => {
  it('deduplicates messages and keeps attachments addressable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simplemail-archive-'))
    const store = new ArchiveStore(join(dir, 'archive.db'))
    store.addFolder({ path: 'Inbox', name: 'Inbox', depth: 0, messageCount: 1, mailCount: 1 })
    const message = {
      uid: 1,
      subject: 'Legacy',
      from: [{ address: 'a@b.test' }],
      to: [{ address: 'c@d.test' }],
      date: 1,
      size: 10,
      flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
      hasAttachments: true,
      snippet: 'legacy',
      messageClass: 'IPM.Note',
      folderPath: 'Inbox',
      messageId: 'm1',
      html: '<p>Legacy</p>',
      text: 'Legacy',
      attachments: [],
      headers: {}
    }
    expect(store.insertMessage(message, 'key-1', 1).inserted).toBe(true)
    expect(store.insertMessage(message, 'key-1', 1).duplicate).toBe(true)
    expect(store.listMessages('Inbox', 0, 10)).toHaveLength(1)
    expect(store.search('"legacy"', 10)).toHaveLength(1)
    expect(store.countMessages('Inbox')).toBe(1)
    store.close()
  })

  it('filters and sorts imported archive messages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simplemail-archive-filter-'))
    const store = new ArchiveStore(join(dir, 'archive.db'))
    store.addFolder({ path: 'Inbox', name: 'Inbox', depth: 0, messageCount: 3, mailCount: 3 })
    const base = {
      to: [{ address: 'c@d.test' }],
      size: 10,
      messageClass: 'IPM.Note',
      folderPath: 'Inbox',
      html: '<p>body</p>',
      text: 'body',
      attachments: [],
      headers: {}
    }
    store.insertMessage(
      {
        ...base,
        uid: 1,
        subject: 'Zebra',
        from: [{ name: 'Zed', address: 'zed@test.test' }],
        date: 300,
        flags: { seen: false, flagged: true, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: false,
        snippet: 'z',
        messageId: 'z@test'
      },
      'z',
      1
    )
    store.insertMessage(
      {
        ...base,
        uid: 2,
        subject: 'Alpha',
        from: [{ name: 'Alice', address: 'alice@test.test' }],
        date: 100,
        flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: true,
        snippet: 'a',
        messageId: 'a@test'
      },
      'a',
      1
    )
    store.insertMessage(
      {
        ...base,
        uid: 3,
        subject: 'Middle',
        from: [{ name: 'Mia', address: 'mia@test.test' }],
        date: 200,
        flags: { seen: true, flagged: true, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: false,
        snippet: 'm',
        messageId: 'm@test'
      },
      'm',
      1
    )

    expect(store.listMessages('Inbox', 0, 10, { sort: 'newest' }).map((m) => m.uid)).toEqual([1, 3, 2])
    expect(store.listMessages('Inbox', 0, 10, { sort: 'oldest' }).map((m) => m.uid)).toEqual([2, 3, 1])
    expect(store.listMessages('Inbox', 0, 10, { sort: 'sender' }).map((m) => m.uid)).toEqual([2, 3, 1])
    expect(store.listMessages('Inbox', 0, 10, { sort: 'subject' }).map((m) => m.uid)).toEqual([2, 3, 1])
    expect(store.listMessages('Inbox', 0, 10, { unreadOnly: true }).map((m) => m.uid)).toEqual([1])
    expect(store.countMessages('Inbox', { unreadOnly: true })).toBe(1)
    expect(store.listMessages('Inbox', 0, 10, { starredOnly: true }).map((m) => m.uid)).toEqual([1, 3])
    expect(store.countMessages('Inbox', { starredOnly: true })).toBe(2)
    expect(store.listMessages('Inbox', 0, 10, { hasAttachments: true }).map((m) => m.uid)).toEqual([2])
    expect(store.countMessages('Inbox', { hasAttachments: true })).toBe(1)
    expect(store.listMessages('Inbox', 1, 1, { sort: 'oldest' }).map((m) => m.uid)).toEqual([3])
    store.close()
  })

  it('reclassifies legacy inline images and removes their paperclip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simplemail-archive-migrate-'))
    const path = join(dir, 'archive.db')
    const store = new ArchiveStore(path)
    store.addFolder({ path: 'Inbox', name: 'Inbox', depth: 0, messageCount: 1, mailCount: 1 })
    store.insertMessage(
      {
        uid: 1,
        subject: 'Newsletter',
        from: [{ address: 'news@list.test' }],
        to: [{ address: 'a@b.test' }],
        date: 1,
        size: 10,
        flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        hasAttachments: false,
        snippet: 'news',
        messageClass: 'IPM.Note',
        folderPath: 'Inbox',
        messageId: 'legacy-inline@test',
        html: '<p>news</p>',
        text: 'news',
        attachments: [],
        headers: {}
      },
      'legacy-inline',
      1
    )
    store.close()

    const raw = new Database(path)
    raw
      .prepare(`UPDATE archive_messages SET attachments_json = ?, has_attachments = 1`)
      .run(
        JSON.stringify([
          {
            id: '1-0',
            filename: 'image001.png',
            mimeType: 'image/png',
            size: 3000,
            embeddedMessage: false
          }
        ])
      )
    raw.pragma('user_version = 0')
    raw.close()

    const reopened = new ArchiveStore(path)
    const list = reopened.listMessages('Inbox', 0, 10)
    expect(list[0].hasAttachments).toBe(false)
    const detail = reopened.getMessage(1, 'Inbox')!
    expect(detail.attachments[0].kind).toBe('inline')
    reopened.close()
  })
})
