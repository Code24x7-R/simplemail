import Database from 'better-sqlite3'
import type { Database as Db } from 'better-sqlite3'
import { existsSync, renameSync } from 'node:fs'
import { threadKeyFor } from '@shared/mail/threading'

export type DbHandle = Db

export interface Migration {
  version: number
  up: (db: Db) => void
}

/**
 * Versioned schema migrations (STORE-01). Each version runs once inside a
 * transaction; `PRAGMA user_version` is the source of truth.
 */
export const migrations: Migration[] = [
  {
    version: 1,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          email TEXT NOT NULL,
          display_name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          path TEXT NOT NULL,
          name TEXT NOT NULL,
          delimiter TEXT NOT NULL DEFAULT '/',
          special_use TEXT NOT NULL DEFAULT 'none',
          uid_validity INTEGER,
          uid_next INTEGER,
          highest_modseq INTEGER,
          total INTEGER,
          unread INTEGER,
          last_synced_at INTEGER,
          UNIQUE(account_id, path)
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          folder_id INTEGER NOT NULL,
          uid INTEGER NOT NULL,
          uid_validity INTEGER NOT NULL,
          message_id TEXT NOT NULL,
          in_reply_to TEXT,
          refs TEXT NOT NULL DEFAULT '[]',
          subject TEXT NOT NULL DEFAULT '',
          from_json TEXT NOT NULL DEFAULT '[]',
          to_json TEXT NOT NULL DEFAULT '[]',
          cc_json TEXT NOT NULL DEFAULT '[]',
          date INTEGER NOT NULL DEFAULT 0,
          size INTEGER NOT NULL DEFAULT 0,
          flags_json TEXT NOT NULL DEFAULT '{}',
          snippet TEXT NOT NULL DEFAULT '',
          has_attachments INTEGER NOT NULL DEFAULT 0,
          headers_json TEXT NOT NULL DEFAULT '{}',
          html TEXT,
          text TEXT,
          sanitized_html TEXT,
          sanitizer_version INTEGER,
          attachments_json TEXT NOT NULL DEFAULT '[]',
          category TEXT,
          category_confidence REAL,
          category_signals TEXT,
          classifier_version INTEGER,
          body_fetched INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          UNIQUE(account_id, folder_id, uid, uid_validity)
        );
        CREATE INDEX IF NOT EXISTS idx_messages_folder ON messages(account_id, folder_id, date DESC);
        CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(account_id, message_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          subject, body_text, from_text, to_text, content='', contentless_delete=1
        );
        CREATE TABLE IF NOT EXISTS outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          op TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sender_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          sender_key TEXT NOT NULL,
          folder TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          last_at INTEGER NOT NULL,
          UNIQUE(account_id, sender_key, folder)
        );
        CREATE TABLE IF NOT EXISTS tokens (
          account_id TEXT PRIMARY KEY,
          access_cipher TEXT NOT NULL,
          refresh_cipher TEXT,
          expires_at INTEGER NOT NULL,
          scope TEXT,
          token_type TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS archives (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          source_path TEXT NOT NULL,
          mode TEXT NOT NULL,
          pst_format TEXT NOT NULL DEFAULT 'unknown',
          total_messages INTEGER NOT NULL DEFAULT 0,
          mail_messages INTEGER NOT NULL DEFAULT 0,
          skipped_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS schema_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 2,
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>
      if (!cols.some((c) => c.name === 'suspicious_json')) {
        db.exec(`ALTER TABLE messages ADD COLUMN suspicious_json TEXT`)
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS moves (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          source_folder TEXT NOT NULL,
          target_folder TEXT NOT NULL,
          message_ids_json TEXT NOT NULL,
          copy_uid_map_json TEXT,
          undone INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          match_type TEXT NOT NULL,
          match_value TEXT NOT NULL,
          target_folder TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS unsubscribes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          sender_key TEXT NOT NULL,
          requested_at INTEGER NOT NULL,
          method TEXT NOT NULL,
          UNIQUE(account_id, sender_key)
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_account ON outbox(account_id, status, id);
        CREATE INDEX IF NOT EXISTS idx_history_lookup ON sender_history(account_id, sender_key);
        CREATE TABLE IF NOT EXISTS image_allowances (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          value TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(account_id, scope, value)
        );
      `)
    }
  },
  {
    version: 3,
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(accounts)`).all() as Array<{ name: string }>
      const names = new Set(cols.map((column) => column.name))
      if (!names.has('username')) db.exec(`ALTER TABLE accounts ADD COLUMN username TEXT`)
      if (!names.has('imap_json')) db.exec(`ALTER TABLE accounts ADD COLUMN imap_json TEXT`)
      if (!names.has('smtp_json')) db.exec(`ALTER TABLE accounts ADD COLUMN smtp_json TEXT`)
    }
  },
  {
    version: 4,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS message_tags (
          account_id TEXT NOT NULL,
          message_key TEXT NOT NULL,
          tag TEXT NOT NULL COLLATE NOCASE,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (account_id, message_key, tag)
        );
        CREATE INDEX IF NOT EXISTS idx_message_tags_tag ON message_tags(account_id, tag);
        CREATE TABLE IF NOT EXISTS read_receipts (
          account_id TEXT NOT NULL,
          message_key TEXT NOT NULL,
          sent_at INTEGER NOT NULL,
          PRIMARY KEY (account_id, message_key)
        );
      `)
    }
  },
  {
    version: 5,
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(folders)`).all() as Array<{ name: string }>
      if (!cols.some((c) => c.name === 'backfill_uid')) {
        db.exec(`ALTER TABLE folders ADD COLUMN backfill_uid INTEGER`)
      }
      // Existing caches only hold the newest bounded window. Resume backfill
      // from the oldest cached UID so older server messages are not skipped.
      db.exec(`
        UPDATE folders SET backfill_uid = COALESCE((
          SELECT MIN(m.uid) - 1 FROM messages m
          WHERE m.folder_id = folders.id AND m.uid_validity = folders.uid_validity
        ), 0)
        WHERE backfill_uid IS NULL
      `)
    }
  },
  {
    version: 6,
    up: (db) => {
      // Moved messages used to keep the UIDVALIDITY of their source mailbox, so
      // cached rows could sit in a folder under a foreign UID space. That left
      // duplicate UIDs behind and made later moves/undo fail the unique index on
      // (account_id, folder_id, uid, uid_validity). Re-align those rows with the
      // folder they live in, dropping copies that already have a current row.
      const folders = db
        .prepare(`SELECT id, uid_validity FROM folders WHERE uid_validity IS NOT NULL`)
        .all() as Array<{ id: number; uid_validity: number }>
      const staleRows = db.prepare(
        `SELECT id, uid FROM messages WHERE folder_id = ? AND uid_validity != ? ORDER BY id ASC`
      )
      const occupant = db.prepare(
        `SELECT id FROM messages WHERE folder_id = ? AND uid = ? AND uid_validity = ?`
      )
      const adopt = db.prepare(`UPDATE messages SET uid_validity = ? WHERE id = ?`)
      const remove = db.prepare(`DELETE FROM messages WHERE id = ?`)
      const removeFts = db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`)
      for (const folder of folders) {
        const rows = staleRows.all(folder.id, folder.uid_validity) as Array<{ id: number; uid: number }>
        for (const row of rows) {
          const existing = occupant.get(folder.id, row.uid, folder.uid_validity) as
            | { id: number }
            | undefined
          if (existing) {
            removeFts.run(row.id)
            remove.run(row.id)
          } else {
            adopt.run(folder.uid_validity, row.id)
          }
        }
      }
    }
  },
  {
    version: 7,
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>
      if (!cols.some((c) => c.name === 'thread_key')) {
        db.exec(`ALTER TABLE messages ADD COLUMN thread_key TEXT NOT NULL DEFAULT ''`)
      }
      // Backfill existing caches so cross-folder grouping works without a
      // full re-sync. New rows are written with the same helper.
      const rows = db
        .prepare(`SELECT id, message_id, in_reply_to, refs FROM messages WHERE thread_key = ''`)
        .all() as Array<{ id: number; message_id: string; in_reply_to: string | null; refs: string }>
      if (rows.length) {
        const update = db.prepare(`UPDATE messages SET thread_key = ? WHERE id = ?`)
        for (const row of rows) {
          let references: string[] = []
          try {
            const parsed = JSON.parse(row.refs) as unknown
            if (Array.isArray(parsed)) references = parsed.filter((value): value is string => typeof value === 'string')
          } catch {
            /* malformed legacy row: fall back to Message-ID */
          }
          update.run(
            threadKeyFor({
              messageId: row.message_id,
              inReplyTo: row.in_reply_to ?? undefined,
              references
            }),
            row.id
          )
        }
      }
      db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_thread_key ON messages(account_id, thread_key, date DESC)`)
    }
  }
]

export function migrate(db: Db): number {
  const current = Number((db.pragma('user_version', { simple: true }) as number) ?? 0)
  let version = current
  for (const migration of migrations) {
    if (migration.version <= version) continue
    const run = db.transaction(() => {
      migration.up(db)
      db.pragma(`user_version = ${migration.version}`)
    })
    run()
    version = migration.version
  }
  return version
}

export interface DatabaseRecovery {
  path: string
  backupPath: string
  reason: string
}

export interface OpenOptions {
  /** Skip WAL for in-memory test databases. */
  memory?: boolean
  /**
   * Run `PRAGMA quick_check` after opening. Main-process startup enables this
   * so silent page corruption is also backed up and discarded (STORE-02).
   */
  integrityCheck?: boolean
  /** Called before the corrupt file is recreated with an empty cache. */
  onRecovery?: (info: DatabaseRecovery) => void
  /** Injectable time source for deterministic backup names in tests. */
  now?: () => number
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** SQLite errors that mean the cache file cannot be trusted (STORE-02). */
export function isDatabaseCorruptionError(err: unknown): boolean {
  const value = err as { code?: unknown; message?: unknown }
  const code = String(value?.code ?? '').toUpperCase()
  if (code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB') return true
  const message = String(value?.message ?? err ?? '')
  return /database disk image is malformed|file is not a database|not a database|malformed database|database corruption|file is encrypted or is not a database/i.test(
    message
  )
}

function corruptionError(reason: string): Error {
  const err = new Error(`Local cache integrity check failed: ${reason}`)
  ;(err as NodeJS.ErrnoException).code = 'SQLITE_CORRUPT'
  return err
}

function backupCorruptDatabase(path: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  const backupPath = `${path}.corrupt-${stamp}`
  if (existsSync(path)) renameSync(path, backupPath)
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${path}${suffix}`
    if (existsSync(sidecar)) renameSync(sidecar, `${backupPath}${suffix}`)
  }
  return backupPath
}

function openAndMigrate(path: string, options: OpenOptions): Db {
  const db = new Database(path)
  try {
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    if (!options.memory) db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    migrate(db)
    return db
  } catch (err) {
    try {
      db.close()
    } catch {
      /* opening failed before a usable handle existed */
    }
    throw err
  }
}

function verifyIntegrity(db: Db): void {
  // quick_check(1) stops after the first reported problem but still verifies
  // page structure without the expensive index/content comparison.
  const result = String(db.pragma('quick_check(1)', { simple: true }) ?? 'ok')
  if (result.toLowerCase() !== 'ok') throw corruptionError(result)
}

export function openDatabase(path: string, options: OpenOptions = {}): Db {
  const recoverable = !options.memory && path !== ':memory:'
  let db: Db | null = null
  try {
    db = openAndMigrate(path, options)
    if (recoverable && options.integrityCheck) verifyIntegrity(db)
    return db
  } catch (err) {
    try {
      db?.close()
    } catch {
      /* already closed */
    }
    if (!recoverable || !isDatabaseCorruptionError(err)) throw err
    const reason = errorText(err)
    const backupPath = backupCorruptDatabase(path, options.now?.() ?? Date.now())
    options.onRecovery?.({ path, backupPath, reason })
    return openAndMigrate(path, options)
  }
}
