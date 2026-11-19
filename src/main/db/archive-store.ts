import Database from 'better-sqlite3'
import { classifyAttachment } from '@shared/mail/attachments'
import type { MessageDetail, MessageFlags, MessageSummary, PstFolderInfo, PstMessage } from '@shared/types'
import { addressesToText } from '@shared/mail/addresses'

const ARCHIVE_SCHEMA = `
CREATE TABLE IF NOT EXISTS archive_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS archive_folders (
  path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  mail_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS archive_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  folder_path TEXT NOT NULL,
  message_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  from_json TEXT NOT NULL DEFAULT '[]',
  to_json TEXT NOT NULL DEFAULT '[]',
  date INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  flags_json TEXT NOT NULL DEFAULT '{}',
  has_attachments INTEGER NOT NULL DEFAULT 0,
  snippet TEXT NOT NULL DEFAULT '',
  html TEXT,
  text TEXT,
  headers_json TEXT NOT NULL DEFAULT '{}',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archive_folder ON archive_messages(folder_path, date DESC);
CREATE TABLE IF NOT EXISTS archive_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_uid INTEGER NOT NULL,
  folder_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  blob_path TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS archive_fts USING fts5(
  subject, body_text, from_text, to_text, content='', contentless_delete=1
);
`

export interface ArchiveInsertResult {
  inserted: boolean
  duplicate: boolean
}

export interface ArchiveListOptions {
  unreadOnly?: boolean
  starredOnly?: boolean
  hasAttachments?: boolean
  sort?: 'newest' | 'oldest' | 'sender' | 'subject'
}

/**
 * Per-archive storage (PST-09). Archives are not disposable: they are never
 * rebuilt automatically and are only removed by an explicit user action.
 */
export class ArchiveStore {
  private db: Database.Database
  readonly path: string

  constructor(
    path: string,
    private readonly archiveId: string = path
  ) {
    this.path = path
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(ARCHIVE_SCHEMA)
    this.migrateAttachmentMetadata()
  }

  /**
   * Older archives stored every MIME part as an attachment and marked the
   * message as having attachments. Reclassify once so logos/background images
   * stop showing as documents (schema version 1).
   */
  private migrateAttachmentMetadata(): void {
    const version = Number(this.db.pragma('user_version', { simple: true }) ?? 0)
    if (version >= 1) return
    const rows = this.db
      .prepare(`SELECT id, attachments_json FROM archive_messages`)
      .all() as Array<{ id: number; attachments_json: string }>
    if (rows.length) {
      const update = this.db.prepare(
        `UPDATE archive_messages SET attachments_json = ?, has_attachments = ? WHERE id = ?`
      )
      const tx = this.db.transaction(() => {
        for (const row of rows) {
          let attachments: any[]
          try {
            attachments = JSON.parse(row.attachments_json)
          } catch {
            continue
          }
          const classified = attachments.map((a) => {
            const related = a.related ?? Boolean(a.contentId)
            const disposition = a.disposition ?? 'unknown'
            return {
              ...a,
              disposition,
              related,
              kind:
                a.kind ??
                classifyAttachment({
                  filename: String(a.filename ?? ''),
                  mimeType: String(a.mimeType ?? ''),
                  size: Number(a.size ?? 0),
                  contentId: a.contentId,
                  disposition,
                  related,
                  embeddedMessage: Boolean(a.embeddedMessage)
                })
            }
          })
          const hasDocuments = classified.some((a) => a.kind === 'attachment')
          update.run(JSON.stringify(classified), hasDocuments ? 1 : 0, row.id)
        }
      })
      tx()
    }
    this.db.pragma('user_version = 1')
  }

  close(): void {
    this.db.close()
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(`INSERT INTO archive_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value)
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare(`SELECT value FROM archive_meta WHERE key = ?`).get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  addFolder(folder: PstFolderInfo): void {
    this.db
      .prepare(
        `INSERT INTO archive_folders (path, name, depth, mail_count) VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name, depth = excluded.depth, mail_count = excluded.mail_count`
      )
      .run(folder.path, folder.name, folder.depth, folder.mailCount)
  }

  listFolders(): PstFolderInfo[] {
    const rows = this.db
      .prepare(`SELECT * FROM archive_folders ORDER BY path`)
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      path: String(r.path),
      name: String(r.name),
      depth: Number(r.depth),
      messageCount: Number(r.mail_count),
      mailCount: Number(r.mail_count)
    }))
  }

  insertMessage(message: PstMessage, dedupeKey: string, createdAt: number): ArchiveInsertResult {
    const existing = this.db.prepare(`SELECT id FROM archive_messages WHERE dedupe_key = ?`).get(dedupeKey)
    if (existing) return { inserted: false, duplicate: true }
    const result = this.db
      .prepare(
        `INSERT INTO archive_messages (
          uid, folder_path, message_id, subject, from_json, to_json, date, size, flags_json,
          has_attachments, snippet, html, text, headers_json, attachments_json, dedupe_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        message.uid,
        message.folderPath,
        message.messageId,
        message.subject,
        JSON.stringify(message.from),
        JSON.stringify(message.to),
        message.date,
        message.size,
        JSON.stringify(message.flags),
        message.hasAttachments ? 1 : 0,
        message.snippet,
        message.html ?? null,
        message.text ?? null,
        JSON.stringify(message.headers ?? {}),
        JSON.stringify(message.attachments.map((a, i) => ({
          id: `${message.uid}-${i}`,
          filename: a.filename,
          mimeType: a.mimeType,
          declaredMimeType: a.declaredMimeType,
          size: a.size,
          contentId: a.contentId,
          embeddedMessage: a.embeddedMessage,
          warning: a.warning
        }))),
        dedupeKey,
        createdAt
      )
    const rowid = Number(result.lastInsertRowid)
    this.db
      .prepare(`INSERT INTO archive_fts (rowid, subject, body_text, from_text, to_text) VALUES (?, ?, ?, ?, ?)`)
      .run(
        rowid,
        message.subject,
        message.text ?? message.html ?? '',
        addressesToText(message.from),
        addressesToText(message.to)
      )
    return { inserted: true, duplicate: false }
  }

  private mapSummary(row: Record<string, unknown>): MessageSummary {
    return {
      id: Number(row.id),
      accountId: 'archive',
      folderPath: String(row.folder_path),
      uid: Number(row.uid),
      messageId: String(row.message_id),
      subject: String(row.subject),
      from: JSON.parse(String(row.from_json)) as MessageSummary['from'],
      to: JSON.parse(String(row.to_json)) as MessageSummary['to'],
      date: Number(row.date),
      size: Number(row.size),
      flags: JSON.parse(String(row.flags_json)) as MessageFlags,
      snippet: String(row.snippet),
      hasAttachments: Boolean(row.has_attachments),
      archiveId: this.archiveId
    }
  }

  listMessages(
    folderPath: string,
    offset: number,
    limit: number,
    options: ArchiveListOptions = {}
  ): MessageSummary[] {
    const conditions = ['folder_path = ?']
    const params: unknown[] = [folderPath]
    if (options.unreadOnly) conditions.push(`(flags_json NOT LIKE '%"seen":true%')`)
    if (options.starredOnly) conditions.push(`(flags_json LIKE '%"flagged":true%')`)
    if (options.hasAttachments) conditions.push('has_attachments = 1')
    const order =
      options.sort === 'oldest'
        ? 'date ASC, id ASC'
        : options.sort === 'sender'
          ? `json_extract(from_json, '$[0].name') COLLATE NOCASE ASC, date DESC`
          : options.sort === 'subject'
            ? 'subject COLLATE NOCASE ASC, date DESC'
            : 'date DESC, id DESC'
    params.push(limit, offset)
    const rows = this.db
      .prepare(
        `SELECT * FROM archive_messages WHERE ${conditions.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`
      )
      .all(...params) as Array<Record<string, unknown>>
    return rows.map((r) => this.mapSummary(r))
  }

  countMessages(folderPath: string, options: ArchiveListOptions = {}): number {
    const conditions = ['folder_path = ?']
    const params: unknown[] = [folderPath]
    if (options.unreadOnly) conditions.push(`(flags_json NOT LIKE '%"seen":true%')`)
    if (options.starredOnly) conditions.push(`(flags_json LIKE '%"flagged":true%')`)
    if (options.hasAttachments) conditions.push('has_attachments = 1')
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM archive_messages WHERE ${conditions.join(' AND ')}`)
      .get(...params) as { n: number }
    return row.n
  }

  getMessage(uid: number, folderPath?: string): MessageDetail | null {
    const row = (folderPath
      ? this.db.prepare(`SELECT * FROM archive_messages WHERE uid = ? AND folder_path = ? LIMIT 1`).get(uid, folderPath)
      : this.db.prepare(`SELECT * FROM archive_messages WHERE uid = ? LIMIT 1`).get(uid)) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    return {
      ...this.mapSummary(row),
      html: (row.html as string | null) ?? undefined,
      text: (row.text as string | null) ?? undefined,
      headers: JSON.parse(String(row.headers_json)) as MessageDetail['headers'],
      attachments: JSON.parse(String(row.attachments_json)) as MessageDetail['attachments'],
      sanitizerVersion: 0
    }
  }

  search(match: string, limit: number): MessageSummary[] {
    if (!match) return []
    try {
      const rows = this.db
        .prepare(
          `SELECT m.* FROM archive_messages m JOIN archive_fts ON archive_fts.rowid = m.id
           WHERE archive_fts MATCH ? ORDER BY m.date DESC LIMIT ?`
        )
        .all(match, limit) as Array<Record<string, unknown>>
      return rows.map((r) => this.mapSummary(r))
    } catch {
      return []
    }
  }

  addAttachment(input: {
    messageUid: number
    folderPath: string
    filename: string
    mimeType: string
    size: number
    blobPath: string
  }): void {
    this.db
      .prepare(
        `INSERT INTO archive_attachments (message_uid, folder_path, filename, mime_type, size, blob_path)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(input.messageUid, input.folderPath, input.filename, input.mimeType, input.size, input.blobPath)
  }

  getAttachmentBlob(uid: number, attachmentId: string): { filename: string; mimeType: string; blobPath: string } | null {
    const index = Number(attachmentId.split('-').pop())
    const rows = this.db
      .prepare(`SELECT * FROM archive_attachments WHERE message_uid = ? ORDER BY id ASC`)
      .all(uid) as Array<Record<string, unknown>>
    const row = rows[index]
    if (!row) return null
    return { filename: String(row.filename), mimeType: String(row.mime_type), blobPath: String(row.blob_path) }
  }
}
