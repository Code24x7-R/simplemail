import type { DbHandle } from './database'
import { statSync } from 'node:fs'
import type {
  Account,
  Category,
  Folder,
  MailAddress,
  MessageDetail,
  MessageFlags,
  MessageSummary,
  MailServerConfig,
  MailRule,
  OutboxItem,
  MoveHistoryEntry,
  RemoteHeader,
  RemoteMessage
} from '@shared/types'
import { addressesToText } from '@shared/mail/addresses'
import type { HeaderMap } from '@shared/mail/headers'
import { threadKeyFor } from '@shared/mail/threading'
import { normalizeTag, normalizeTags } from '@shared/mail/tags'

const EMPTY_FLAGS: MessageFlags = {
  seen: false,
  flagged: false,
  answered: false,
  deleted: false,
  draft: false,
  junk: false,
  notJunk: false
}

export type ListSort = 'newest' | 'oldest' | 'sender' | 'subject'

export interface ListOptions {
  accountId?: string
  folderPath?: string
  offset?: number
  limit?: number
  unreadOnly?: boolean
  starredOnly?: boolean
  hasAttachments?: boolean
  category?: Category
  /** Exclude one folder path, e.g. Trash in the Promotions smart view. */
  excludeFolderPath?: string
  hidePromotions?: boolean
  tag?: string
  sort?: ListSort
}

export interface SearchOptions {
  accountId?: string
  match: string
  archiveOnly?: boolean
  inFolder?: string
  unread?: boolean
  hasAttachment?: boolean
  before?: number
  after?: number
  isSubscription?: boolean
  isPromo?: boolean
  list?: string
  tags?: string[]
  limit?: number
}

export interface MessageRow {
  id: number
  account_id: string
  folder_id: number
  uid: number
  uid_validity: number
  message_id: string
  in_reply_to: string | null
  refs: string
  thread_key: string
  subject: string
  from_json: string
  to_json: string
  cc_json: string
  date: number
  size: number
  flags_json: string
  snippet: string
  has_attachments: number
  headers_json: string
  html: string | null
  text: string | null
  sanitized_html: string | null
  sanitizer_version: number | null
  attachments_json: string
  category: string | null
  category_confidence: number | null
  category_signals: string | null
  classifier_version: number | null
  suspicious_json: string | null
  body_fetched: number
  created_at: number
  folder_path?: string
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function messageKeyOf(row: MessageRow): string {
  return row.message_id || `${row.folder_path ?? ''}:${row.uid}`
}

function mapSummary(row: MessageRow, tags: string[] = []): MessageSummary {
  return {
    id: row.id,
    accountId: row.account_id,
    folderPath: row.folder_path ?? '',
    uid: row.uid,
    messageId: row.message_id,
    subject: row.subject,
    from: parseJson<MailAddress[]>(row.from_json, []),
    to: parseJson<MailAddress[]>(row.to_json, []),
    date: row.date,
    size: row.size,
    flags: parseJson<MessageFlags>(row.flags_json, EMPTY_FLAGS),
    snippet: row.snippet,
    hasAttachments: Boolean(row.has_attachments),
    category: (row.category as Category) ?? undefined,
    categoryConfidence: row.category_confidence ?? undefined,
    ...(tags.length ? { tags } : {}),
    threadKey:
      row.thread_key ||
      threadKeyFor({
        messageId: row.message_id,
        inReplyTo: row.in_reply_to ?? undefined,
        references: parseJson<string[]>(row.refs, [])
      }),
    inReplyTo: row.in_reply_to ?? undefined,
    references: parseJson<string[]>(row.refs, [])
  }
}

function parseServerConfig(value: unknown): MailServerConfig | undefined {
  if (typeof value !== 'string' || !value) return undefined
  try {
    const parsed = JSON.parse(value) as Partial<MailServerConfig>
    if (
      typeof parsed.host === 'string' &&
      parsed.host.length > 0 &&
      typeof parsed.port === 'number' &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0 &&
      parsed.port <= 65535 &&
      typeof parsed.secure === 'boolean'
    ) {
      return { host: parsed.host, port: parsed.port, secure: parsed.secure }
    }
  } catch {
    /* ignore malformed legacy rows */
  }
  return undefined
}

function accountFromRow(r: Record<string, unknown>): Account {
  return {
    id: String(r.id),
    provider: r.provider as Account['provider'],
    email: String(r.email),
    displayName: String(r.display_name),
    createdAt: Number(r.created_at),
    ...(r.username ? { username: String(r.username) } : {}),
    ...(parseServerConfig(r.imap_json) ? { imap: parseServerConfig(r.imap_json) } : {}),
    ...(parseServerConfig(r.smtp_json) ? { smtp: parseServerConfig(r.smtp_json) } : {})
  }
}

export class Repository {
  constructor(private readonly db: DbHandle) {}

  // ---------------------------------------------------------------- accounts

  listAccounts(): Account[] {
    const rows = this.db
      .prepare(`SELECT * FROM accounts ORDER BY sort_order ASC, created_at ASC`)
      .all() as Array<Record<string, unknown>>
    return rows.map(accountFromRow)
  }

  getAccount(id: string): Account | null {
    const r = this.db.prepare(`SELECT * FROM accounts WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined
    if (!r) return null
    return accountFromRow(r)
  }

  upsertAccount(account: Account): void {
    this.db
      .prepare(
        `INSERT INTO accounts (id, provider, email, display_name, created_at, username, imap_json, smtp_json)
         VALUES (@id, @provider, @email, @displayName, @createdAt, @username, @imapJson, @smtpJson)
         ON CONFLICT(id) DO UPDATE SET provider=excluded.provider, email=excluded.email,
           display_name=excluded.display_name, username=excluded.username,
           imap_json=excluded.imap_json, smtp_json=excluded.smtp_json`
      )
      .run({
        ...account,
        username: account.username ?? null,
        imapJson: account.imap ? JSON.stringify(account.imap) : null,
        smtpJson: account.smtp ? JSON.stringify(account.smtp) : null
      })
  }

  removeAccount(id: string): void {
    const ids = this.db.prepare(`SELECT id FROM messages WHERE account_id = ?`).all(id) as Array<{ id: number }>
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM folders WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM outbox WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM tokens WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM sender_history WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM rules WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM unsubscribes WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM message_tags WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM read_receipts WHERE account_id = ?`).run(id)
      this.db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id)
    })
    tx()
    for (const row of ids) {
      try {
        this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(row.id)
      } catch {
        /* contentless index may not contain the row */
      }
    }
  }

  // ----------------------------------------------------------------- folders

  upsertFolders(accountId: string, folders: Folder[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO folders (account_id, path, name, delimiter, special_use, uid_validity, uid_next, highest_modseq, total, unread)
       VALUES (@accountId, @path, @name, @delimiter, @specialUse, @uidValidity, @uidNext, @highestModSeq, @total, @unread)
       ON CONFLICT(account_id, path) DO UPDATE SET
         name=excluded.name, delimiter=excluded.delimiter, special_use=excluded.special_use,
         uid_validity=COALESCE(excluded.uid_validity, folders.uid_validity),
         uid_next=COALESCE(excluded.uid_next, folders.uid_next),
         highest_modseq=COALESCE(excluded.highest_modseq, folders.highest_modseq),
         total=COALESCE(excluded.total, folders.total),
         unread=COALESCE(excluded.unread, folders.unread)`
    )
    const tx = this.db.transaction(() => {
      for (const f of folders) {
        stmt.run({
          accountId,
          path: f.path,
          name: f.name,
          delimiter: f.delimiter,
          specialUse: f.specialUse,
          uidValidity: f.uidValidity ?? null,
          uidNext: f.uidNext ?? null,
          highestModSeq: f.highestModSeq ?? null,
          total: f.total ?? null,
          unread: f.unread ?? null
        })
      }
    })
    tx()
  }

  listFolders(accountId: string): Folder[] {
    const rows = this.db
      .prepare(
        `SELECT f.*, 
          (SELECT COUNT(*) FROM messages m WHERE m.folder_id = f.id) AS cached_count
         FROM folders f WHERE f.account_id = ? ORDER BY f.name COLLATE NOCASE`
      )
      .all(accountId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      accountId,
      path: String(r.path),
      name: String(r.name),
      delimiter: String(r.delimiter),
      specialUse: r.special_use as Folder['specialUse'],
      attributes: [],
      uidValidity: r.uid_validity == null ? undefined : Number(r.uid_validity),
      uidNext: r.uid_next == null ? undefined : Number(r.uid_next),
      highestModSeq: r.highest_modseq == null ? undefined : Number(r.highest_modseq),
      total: r.total == null ? undefined : Number(r.total),
      unread: r.unread == null ? undefined : Number(r.unread),
      backfillUid: r.backfill_uid == null ? undefined : Number(r.backfill_uid)
    }))
  }

  /** Renames a cached folder and all cached descendants after an IMAP RENAME. */
  renameFolderPath(accountId: string, oldPath: string, newPath: string, delimiter: string): void {
    const rows = this.db
      .prepare(`SELECT id, path FROM folders WHERE account_id = ?`)
      .all(accountId) as Array<{ id: number; path: string }>
    const update = this.db.prepare(`UPDATE folders SET path = ?, name = ? WHERE id = ?`)
    const tx = this.db.transaction(() => {
      for (const row of rows) {
        if (row.path !== oldPath && !row.path.startsWith(`${oldPath}${delimiter}`)) continue
        const suffix = row.path === oldPath ? '' : row.path.slice(oldPath.length)
        const nextPath = `${newPath}${suffix}`
        const leaf = nextPath.slice(nextPath.lastIndexOf(delimiter) + 1) || nextPath
        update.run(nextPath, leaf, row.id)
      }
    })
    tx()
  }

  /** Drops cached folders and their messages after an IMAP DELETE. */
  deleteFolderLocal(accountId: string, path: string, delimiter: string): void {
    const folders = this.db
      .prepare(`SELECT id, path FROM folders WHERE account_id = ?`)
      .all(accountId) as Array<{ id: number; path: string }>
    const targets = folders.filter(
      (folder) => folder.path === path || folder.path.startsWith(`${path}${delimiter}`)
    )
    const tx = this.db.transaction(() => {
      for (const folder of targets) {
        const ids = this.db
          .prepare(`SELECT id FROM messages WHERE folder_id = ?`)
          .all(folder.id) as Array<{ id: number }>
        this.db.prepare(`DELETE FROM messages WHERE folder_id = ?`).run(folder.id)
        for (const row of ids) {
          try {
            this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(row.id)
          } catch {
            /* ignore missing fts rows */
          }
        }
        this.db.prepare(`DELETE FROM folders WHERE id = ?`).run(folder.id)
      }
    })
    tx()
  }

  getFolder(accountId: string, path: string): Folder | null {
    return this.listFolders(accountId).find((f) => f.path === path) ?? null
  }

  /**
   * Removes cached folders that no longer exist in the server's LIST response.
   * Ancestors of a kept path are preserved as containers, so a server that
   * omits an intermediate node cannot make its children disappear.
   */
  pruneFolders(accountId: string, keepPaths: readonly string[]): string[] {
    const keep = new Set(keepPaths)
    const stale = this.listFolders(accountId).filter((folder) => {
      if (keep.has(folder.path)) return false
      for (const kept of keep) {
        if (kept.startsWith(`${folder.path}${folder.delimiter}`)) return false
      }
      return true
    })
    for (const folder of stale) {
      this.deleteFolderLocal(accountId, folder.path, folder.delimiter)
    }
    return stale.map((folder) => folder.path)
  }

  updateFolderState(
    accountId: string,
    path: string,
    state: {
      uidValidity?: number
      uidNext?: number
      highestModSeq?: number
      total?: number
      unread?: number
      backfillUid?: number
    }
  ): void {
    this.db
      .prepare(
        `UPDATE folders SET
          uid_validity = COALESCE(@uidValidity, uid_validity),
          uid_next = COALESCE(@uidNext, uid_next),
          highest_modseq = COALESCE(@highestModSeq, highest_modseq),
          total = COALESCE(@total, total),
          unread = COALESCE(@unread, unread),
          backfill_uid = COALESCE(@backfillUid, backfill_uid),
          last_synced_at = @now
         WHERE account_id = @accountId AND path = @path`
      )
      .run({
        accountId,
        path,
        uidValidity: state.uidValidity ?? null,
        uidNext: state.uidNext ?? null,
        highestModSeq: state.highestModSeq ?? null,
        total: state.total ?? null,
        unread: state.unread ?? null,
        backfillUid: state.backfillUid ?? null,
        now: Date.now()
      })
  }

  /** Drops cached mail for a folder (UIDVALIDITY change or reset). */
  resetFolder(accountId: string, path: string): void {
    const fid = this.folderId(accountId, path)
    const rows = this.db.prepare(`SELECT id FROM messages WHERE folder_id = ?`).all(fid) as Array<{ id: number }>
    this.db.prepare(`DELETE FROM messages WHERE folder_id = ?`).run(fid)
    for (const row of rows) {
      try {
        this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(row.id)
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Drops locally cached messages that no longer exist on the server. Called
   * only when the remote UID list is known, so local-only queued actions are
   * never guessed away with a range approximation.
   */
  deleteMessagesNotIn(
    accountId: string,
    path: string,
    uidValidity: number,
    keepUids: number[]
  ): number {
    const fid = this.folderId(accountId, path)
    const run = this.db.transaction(() => {
      this.db.exec(`CREATE TEMP TABLE IF NOT EXISTS _simplemail_keep_uids (uid INTEGER PRIMARY KEY)`)
      this.db.prepare(`DELETE FROM _simplemail_keep_uids`).run()
      const insert = this.db.prepare(`INSERT OR IGNORE INTO _simplemail_keep_uids (uid) VALUES (?)`)
      for (let i = 0; i < keepUids.length; i += 500) {
        for (const uid of keepUids.slice(i, i + 500)) insert.run(uid)
      }
      const rows = this.db
        .prepare(
          `SELECT id FROM messages
           WHERE account_id = ? AND folder_id = ? AND uid_validity = ?
             AND uid NOT IN (SELECT uid FROM _simplemail_keep_uids)`
        )
        .all(accountId, fid, uidValidity) as Array<{ id: number }>
      const remove = this.db.prepare(`DELETE FROM messages WHERE id = ?`)
      const removeFts = this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`)
      for (const row of rows) {
        removeFts.run(row.id)
        remove.run(row.id)
      }
      this.db.exec(`DROP TABLE IF EXISTS _simplemail_keep_uids`)
      return rows.length
    })
    return run()
  }

  // ---------------------------------------------------------------- messages

  private folderId(accountId: string, path: string): number {
    const row = this.db
      .prepare(`SELECT id FROM folders WHERE account_id = ? AND path = ?`)
      .get(accountId, path) as { id: number } | undefined
    if (!row) throw new Error(`Unknown folder ${path}`)
    return row.id
  }

  private reindex(rowid: number, subject: string, bodyText: string, fromText: string, toText: string): void {
    try {
      this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(rowid)
    } catch {
      /* ignore missing rows */
    }
    this.db
      .prepare(
        `INSERT INTO messages_fts (rowid, subject, body_text, from_text, to_text) VALUES (?, ?, ?, ?, ?)`
      )
      .run(rowid, subject, bodyText, fromText, toText)
  }

  /** Removes a cached row and its search index entry. */
  private dropCachedRow(id: number): void {
    try {
      this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(id)
    } catch {
      /* ignore missing fts rows */
    }
    this.db.prepare(`DELETE FROM messages WHERE id = ?`).run(id)
  }

  /** The UIDVALIDITY the folder currently reports, if it has been synced. */
  private folderUidValidity(folderId: number): number | null {
    const row = this.db.prepare(`SELECT uid_validity FROM folders WHERE id = ?`).get(folderId) as
      | { uid_validity: number | null }
      | undefined
    if (!row || row.uid_validity == null) return null
    return Number(row.uid_validity)
  }

  upsertHeaders(
    accountId: string,
    folderPath: string,
    uidValidity: number,
    headers: RemoteHeader[],
    createdAt: number
  ): RemoteHeader[] {
    const fid = this.folderId(accountId, folderPath)
    const find = this.db.prepare(
      `SELECT id FROM messages WHERE account_id = ? AND folder_id = ? AND uid = ? AND uid_validity = ?`
    )
    // A row moved in from another mailbox keeps the old UID space until the next
    // sync. Adopt it instead of inserting a second row for the same UID, which
    // would leave duplicate messages behind and make later moves fail.
    const findByUid = this.db.prepare(
      `SELECT id FROM messages WHERE account_id = ? AND folder_id = ? AND uid = ? ORDER BY id ASC`
    )
    // Local moves/undoes can insert a row for a message that was already cached
    // elsewhere. Those are not new arrivals and must not trigger an alert.
    const findByMessageId = this.db.prepare(
      `SELECT 1 FROM messages WHERE account_id = ? AND message_id = ? LIMIT 1`
    )
    const insert = this.db.prepare(
      `INSERT INTO messages (
        account_id, folder_id, uid, uid_validity, message_id, in_reply_to, refs, thread_key, subject,
        from_json, to_json, cc_json, date, size, flags_json, snippet, has_attachments,
        headers_json, created_at
      ) VALUES (
        @accountId, @folderId, @uid, @uidValidity, @messageId, @inReplyTo, @refs, @threadKey, @subject,
        @fromJson, @toJson, @ccJson, @date, @size, @flagsJson, @snippet, @hasAttachments,
        @headersJson, @createdAt
      )`
    )
    const update = this.db.prepare(
      `UPDATE messages SET uid_validity=@uidValidity, message_id=@messageId,
        in_reply_to=@inReplyTo, refs=@refs, thread_key=@threadKey, subject=@subject, from_json=@fromJson,
        to_json=@toJson, cc_json=@ccJson, date=@date, size=@size, flags_json=@flagsJson,
        snippet=@snippet, has_attachments=@hasAttachments, headers_json=@headersJson
       WHERE id = @id`
    )
    const inserted: RemoteHeader[] = []
    const tx = this.db.transaction(() => {
      for (const h of headers) {
        const params = {
          accountId,
          folderId: fid,
          uid: h.uid,
          uidValidity,
          messageId: h.messageId,
          inReplyTo: h.inReplyTo ?? null,
          refs: JSON.stringify(h.references ?? []),
          threadKey: threadKeyFor({
            messageId: h.messageId,
            inReplyTo: h.inReplyTo,
            references: h.references
          }),
          subject: h.subject,
          fromJson: JSON.stringify(h.from),
          toJson: JSON.stringify(h.to),
          ccJson: JSON.stringify(h.cc ?? []),
          date: h.date,
          size: h.size,
          flagsJson: JSON.stringify(h.flags),
          snippet: h.snippet,
          hasAttachments: h.hasAttachments ? 1 : 0,
          headersJson: JSON.stringify(h.headers ?? {}),
          createdAt
        }
        const existing = find.get(accountId, fid, h.uid, uidValidity) as { id: number } | undefined
        let id: number
        if (existing) {
          update.run({ ...params, id: existing.id })
          id = existing.id
        } else {
          const stale = findByUid.all(accountId, fid, h.uid) as Array<{ id: number }>
          if (stale.length) {
            id = stale[0].id
            for (const duplicate of stale.slice(1)) this.dropCachedRow(duplicate.id)
            update.run({ ...params, id })
          } else {
            const alreadyCached =
              h.messageId !== '' && Boolean(findByMessageId.get(accountId, h.messageId))
            const result = insert.run(params)
            id = Number(result.lastInsertRowid)
            if (!alreadyCached) inserted.push(h)
          }
        }
        this.reindex(
          id,
          h.subject,
          h.snippet,
          addressesToText(h.from),
          addressesToText([...h.to, ...(h.cc ?? [])])
        )
      }
    })
    tx()
    return inserted
  }

  upsertMessageDetail(
    accountId: string,
    folderPath: string,
    uidValidity: number,
    uid: number,
    detail: RemoteMessage,
    sanitizedHtml: string | null,
    sanitizerVersion: number,
    suspiciousJson: string | null
  ): void {
    const fid = this.folderId(accountId, folderPath)
    const attachments = detail.attachments.map((a, i) => ({
      id: `${uid}-${i}`,
      filename: a.filename,
      mimeType: a.mimeType,
      declaredMimeType: a.declaredMimeType,
      size: a.size,
      contentId: a.contentId,
      embeddedMessage: a.embeddedMessage,
      warning: a.warning,
      kind: a.kind,
      disposition: a.disposition,
      related: a.related
    }))
    this.db
      .prepare(
        `UPDATE messages SET
          html = @html, text = @text, sanitized_html = @sanitizedHtml,
          sanitizer_version = @sanitizerVersion, attachments_json = @attachmentsJson,
          headers_json = @headersJson, body_fetched = 1, suspicious_json = @suspiciousJson
         WHERE account_id = @accountId AND folder_id = @folderId AND uid = @uid AND uid_validity = @uidValidity`
      )
      .run({
        accountId,
        folderId: fid,
        uid,
        uidValidity,
        html: detail.html ?? null,
        text: detail.text ?? null,
        sanitizedHtml,
        sanitizerVersion,
        attachmentsJson: JSON.stringify(attachments),
        headersJson: JSON.stringify(detail.headers ?? {}),
        suspiciousJson
      })
    const row = this.db
      .prepare(
        `SELECT id, subject, from_json, to_json FROM messages
         WHERE account_id = ? AND folder_id = ? AND uid = ? AND uid_validity = ?`
      )
      .get(accountId, fid, uid, uidValidity) as
      | { id: number; subject: string; from_json: string; to_json: string }
      | undefined
    if (row) {
      this.reindex(
        row.id,
        row.subject,
        detail.text ?? sanitizedHtml ?? '',
        addressesToText(parseJson<MailAddress[]>(row.from_json, [])),
        addressesToText(parseJson<MailAddress[]>(row.to_json, []))
      )
    }
  }

  listMessages(options: ListOptions): MessageSummary[] {
    const conditions: string[] = []
    const params: Record<string, unknown> = {
      limit: options.limit ?? 100,
      offset: options.offset ?? 0
    }
    if (options.accountId) {
      conditions.push('m.account_id = @accountId')
      params.accountId = options.accountId
    }
    if (options.folderPath) {
      conditions.push('f.path = @folderPath')
      params.folderPath = options.folderPath
    }
    if (options.unreadOnly) conditions.push(`(m.flags_json NOT LIKE '%"seen":true%')`)
    if (options.starredOnly) conditions.push(`(m.flags_json LIKE '%"flagged":true%')`)
    if (options.hasAttachments) conditions.push('m.has_attachments = 1')
    if (options.category) {
      conditions.push('m.category = @category')
      params.category = options.category
    }
    if (options.excludeFolderPath) {
      conditions.push('f.path != @excludeFolderPath')
      params.excludeFolderPath = options.excludeFolderPath
    }
    if (options.hidePromotions) conditions.push(`(m.category IS NULL OR m.category != 'promotion')`)
    if (options.tag) {
      conditions.push(`EXISTS (SELECT 1 FROM message_tags mt WHERE mt.account_id = m.account_id
        AND mt.message_key = CASE WHEN m.message_id != '' THEN m.message_id ELSE f.path || ':' || m.uid END
        AND mt.tag = @tag COLLATE NOCASE)`)
      params.tag = options.tag
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const order =
      options.sort === 'oldest'
        ? 'm.date ASC, m.id ASC'
        : options.sort === 'sender'
          ? `json_extract(m.from_json, '$[0].name') COLLATE NOCASE ASC, m.date DESC`
          : options.sort === 'subject'
            ? 'm.subject COLLATE NOCASE ASC, m.date DESC'
            : 'm.date DESC, m.id DESC'
    const rows = this.db
      .prepare(
        `SELECT m.*, f.path AS folder_path FROM messages m
         JOIN folders f ON f.id = m.folder_id
         ${where}
         ORDER BY ${order}
         LIMIT @limit OFFSET @offset`
      )
      .all(params) as MessageRow[]
    return this.mapRows(rows)
  }

  private tagsForRows(rows: MessageRow[]): Map<string, string[]> {
    const keysByAccount = new Map<string, Set<string>>()
    for (const row of rows) {
      const set = keysByAccount.get(row.account_id) ?? new Set<string>()
      set.add(messageKeyOf(row))
      keysByAccount.set(row.account_id, set)
    }
    const result = new Map<string, string[]>()
    for (const [accountId, keys] of keysByAccount) {
      const list = [...keys]
      if (!list.length) continue
      const placeholders = list.map(() => '?').join(',')
      const tagRows = this.db
        .prepare(
          `SELECT message_key, tag FROM message_tags
           WHERE account_id = ? AND message_key IN (${placeholders})
           ORDER BY tag COLLATE NOCASE ASC`
        )
        .all(accountId, ...list) as Array<{ message_key: string; tag: string }>
      for (const tagRow of tagRows) {
        const key = `${accountId}::tag::${tagRow.message_key}`
        const tags = result.get(key) ?? []
        tags.push(tagRow.tag)
        result.set(key, tags)
      }
    }
    return result
  }

  private mapRows(rows: MessageRow[]): MessageSummary[] {
    const tags = this.tagsForRows(rows)
    return rows.map((row) => mapSummary(row, tags.get(`${row.account_id}::tag::${messageKeyOf(row)}`) ?? []))
  }

  /**
   * Conversation members across folders for a batch of thread keys. The
   * caller passes keys from the visible list and may exclude the folder it is
   * already showing; results keep every cached folder in the thread.
   */
  listThreadMembers(
    accountId: string,
    threadKeys: string[],
    options: { excludeFolderPath?: string; limit?: number } = {}
  ): MessageSummary[] {
    const keys = [...new Set(threadKeys.filter(Boolean))]
    if (!keys.length) return []
    const placeholders = keys.map(() => '?').join(',')
    const conditions = ['m.account_id = ?', `m.thread_key IN (${placeholders})`]
    const params: unknown[] = [accountId, ...keys]
    if (options.excludeFolderPath) {
      conditions.push('f.path != ?')
      params.push(options.excludeFolderPath)
    }
    params.push(options.limit ?? 2000)
    const rows = this.db
      .prepare(
        `SELECT m.*, f.path AS folder_path FROM messages m
         JOIN folders f ON f.id = m.folder_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY m.date ASC, m.id ASC
         LIMIT ?`
      )
      .all(...params) as MessageRow[]
    return this.mapRows(rows)
  }

  countMessages(options: ListOptions): number {
    const conditions: string[] = []
    const params: Record<string, unknown> = {}
    if (options.accountId) {
      conditions.push('m.account_id = @accountId')
      params.accountId = options.accountId
    }
    if (options.folderPath) {
      conditions.push('f.path = @folderPath')
      params.folderPath = options.folderPath
    }
    if (options.unreadOnly) conditions.push(`(m.flags_json NOT LIKE '%"seen":true%')`)
    if (options.starredOnly) conditions.push(`(m.flags_json LIKE '%"flagged":true%')`)
    if (options.hasAttachments) conditions.push('m.has_attachments = 1')
    if (options.category) {
      conditions.push('m.category = @category')
      params.category = options.category
    }
    if (options.excludeFolderPath) {
      conditions.push('f.path != @excludeFolderPath')
      params.excludeFolderPath = options.excludeFolderPath
    }
    if (options.hidePromotions) conditions.push(`(m.category IS NULL OR m.category != 'promotion')`)
    if (options.tag) {
      conditions.push(`EXISTS (SELECT 1 FROM message_tags mt WHERE mt.account_id = m.account_id
        AND mt.message_key = CASE WHEN m.message_id != '' THEN m.message_id ELSE f.path || ':' || m.uid END
        AND mt.tag = @tag COLLATE NOCASE)`)
      params.tag = options.tag
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM messages m JOIN folders f ON f.id = m.folder_id ${where}`)
      .get(params) as { n: number }
    return row.n
  }

  getMessageRow(
    accountId: string,
    folderPath: string,
    uid: number
  ): (MessageRow & { folder_path: string }) | null {
    const row = this.db
      .prepare(
        `SELECT m.*, f.path AS folder_path FROM messages m
         JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ? AND f.path = ? AND m.uid = ?
         ORDER BY m.uid_validity DESC LIMIT 1`
      )
      .get(accountId, folderPath, uid) as (MessageRow & { folder_path: string }) | undefined
    return row ?? null
  }

  getMessage(accountId: string, folderPath: string, uid: number): MessageDetail | null {
    const row = this.getMessageRow(accountId, folderPath, uid)
    if (!row) return null
    const summary = mapSummary(
      row,
      this.tagsForRows([row]).get(`${row.account_id}::tag::${messageKeyOf(row)}`) ?? []
    )
    return {
      ...summary,
      html: row.sanitized_html ?? row.html ?? undefined,
      text: row.text ?? undefined,
      headers: parseJson<HeaderMap>(row.headers_json, {}),
      attachments: parseJson(row.attachments_json, []),
      sanitizerVersion: row.sanitizer_version ?? 0,
      suspicious: parseJson(row.suspicious_json, undefined)
    }
  }

  // ------------------------------------------------------------------- tags

  private messageKey(accountId: string, folderPath: string, uid: number): string {
    const row = this.db
      .prepare(
        `SELECT m.message_id, m.uid FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ? AND f.path = ? AND m.uid = ?
         ORDER BY m.uid_validity DESC LIMIT 1`
      )
      .get(accountId, folderPath, uid) as { message_id: string; uid: number } | undefined
    if (!row) throw new Error('Message not found in the local cache')
    return row.message_id || `${folderPath}:${row.uid}`
  }

  tagsFor(accountId: string, folderPath: string, uid: number): string[] {
    try {
      const key = this.messageKey(accountId, folderPath, uid)
      return (
        this.db
          .prepare(`SELECT tag FROM message_tags WHERE account_id = ? AND message_key = ? ORDER BY tag COLLATE NOCASE ASC`)
          .all(accountId, key) as Array<{ tag: string }>
      ).map((row) => row.tag)
    } catch {
      return []
    }
  }

  /** Tag names with the number of cached messages that carry them. */
  listTags(accountId: string): Array<{ tag: string; count: number }> {
    const rows = this.db
      .prepare(
        `SELECT mt.tag AS tag, COUNT(*) AS count FROM message_tags mt
         JOIN messages m ON m.account_id = mt.account_id
         JOIN folders f ON f.id = m.folder_id
          AND mt.message_key = CASE WHEN m.message_id != '' THEN m.message_id ELSE f.path || ':' || m.uid END
         WHERE mt.account_id = ?
         GROUP BY mt.tag COLLATE NOCASE
         ORDER BY mt.tag COLLATE NOCASE ASC`
      )
      .all(accountId) as Array<{ tag: string; count: number }>
    return rows.map((row) => ({ tag: row.tag, count: Number(row.count) }))
  }

  addTags(accountId: string, folderPath: string, uid: number, tags: string[], now: number): void {
    const key = this.messageKey(accountId, folderPath, uid)
    const clean = normalizeTags(tags)
    if (!clean.length) return
    const insert = this.db.prepare(
      `INSERT INTO message_tags (account_id, message_key, tag, created_at)
       VALUES (?, ?, ?, ?) ON CONFLICT(account_id, message_key, tag) DO NOTHING`
    )
    const tx = this.db.transaction(() => {
      for (const tag of clean) insert.run(accountId, key, tag, now)
    })
    tx()
  }

  removeTag(accountId: string, folderPath: string, uid: number, tag: string): void {
    const key = this.messageKey(accountId, folderPath, uid)
    const clean = normalizeTag(tag)
    if (!clean) return
    this.db
      .prepare(`DELETE FROM message_tags WHERE account_id = ? AND message_key = ? AND tag = ?`)
      .run(accountId, key, clean)
  }

  /** Merges a classifier category into the local tag list (never removes user tags). */
  addCategoryTag(accountId: string, folderPath: string, uid: number, category: string, now: number): void {
    try {
      this.addTags(accountId, folderPath, uid, [category], now)
    } catch {
      /* a category for an uncached message is not worth failing the request */
    }
  }

  hasReadReceipt(accountId: string, folderPath: string, uid: number): boolean {
    try {
      const key = this.messageKey(accountId, folderPath, uid)
      return Boolean(
        this.db
          .prepare(`SELECT 1 FROM read_receipts WHERE account_id = ? AND message_key = ?`)
          .get(accountId, key)
      )
    } catch {
      return false
    }
  }

  markReadReceipt(accountId: string, folderPath: string, uid: number, now: number): void {
    const key = this.messageKey(accountId, folderPath, uid)
    this.db
      .prepare(
        `INSERT INTO read_receipts (account_id, message_key, sent_at) VALUES (?, ?, ?)
         ON CONFLICT(account_id, message_key) DO UPDATE SET sent_at = excluded.sent_at`
      )
      .run(accountId, key, now)
  }

  setFlags(accountId: string, folderPath: string, uids: number[], flags: Partial<MessageFlags>): void {
    const fid = this.folderId(accountId, folderPath)
    const update = this.db.prepare(`UPDATE messages SET flags_json = ? WHERE id = ?`)
    const tx = this.db.transaction(() => {
      for (const uid of uids) {
        const row = this.db
          .prepare(`SELECT id, flags_json FROM messages WHERE folder_id = ? AND uid = ?`)
          .get(fid, uid) as { id: number; flags_json: string } | undefined
        if (!row) continue
        const merged = { ...EMPTY_FLAGS, ...parseJson<MessageFlags>(row.flags_json, EMPTY_FLAGS), ...flags }
        update.run(JSON.stringify(merged), row.id)
      }
    })
    tx()
  }

  deleteMessages(accountId: string, folderPath: string, uids: number[]): void {
    const fid = this.folderId(accountId, folderPath)
    const tx = this.db.transaction(() => {
      for (const uid of uids) {
        const row = this.db
          .prepare(`SELECT id FROM messages WHERE folder_id = ? AND uid = ?`)
          .get(fid, uid) as { id: number } | undefined
        if (!row) continue
        this.db.prepare(`DELETE FROM messages WHERE id = ?`).run(row.id)
        try {
          this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(row.id)
        } catch {
          /* ignore */
        }
      }
    })
    tx()
  }

  /**
   * Relocates cached rows for a batch of (sourceUid -> destinationUid) pairs and
   * returns the affected message ids (used for undo and optimistic UI).
   *
   * UIDs are allocated by the destination mailbox, so moved rows must adopt the
   * destination UIDVALIDITY. Rows that already occupy the target slot are stale
   * copies of the same message (or leftovers from an earlier unmapped move) and
   * are dropped first: otherwise the unique index on
   * (account_id, folder_id, uid, uid_validity) rejects the UPDATE.
   */
  private relocateCached(
    accountId: string,
    fromPath: string,
    toPath: string,
    pairs: Array<[number, number]>
  ): number[] {
    const fromId = this.folderId(accountId, fromPath)
    const toId = this.folderId(accountId, toPath)
    const targetValidity = this.folderUidValidity(toId)
    const selectRows = this.db.prepare(
      `SELECT id, uid_validity, message_id FROM messages
       WHERE account_id = ? AND folder_id = ? AND uid = ? ORDER BY id ASC`
    )
    const selectOccupant = this.db.prepare(
      `SELECT id, message_id FROM messages
       WHERE account_id = ? AND folder_id = ? AND uid = ? AND uid_validity = ?`
    )
    const update = this.db.prepare(
      `UPDATE messages SET folder_id = ?, uid = ?, uid_validity = ? WHERE id = ?`
    )
    const ids: number[] = []
    const tx = this.db.transaction(() => {
      for (const [fromUid, toUid] of pairs) {
        const rows = selectRows.all(accountId, fromId, fromUid) as Array<{
          id: number
          uid_validity: number
          message_id: string
        }>
        if (!rows.length) continue
        const keep = rows[0]
        const uidValidity = targetValidity ?? keep.uid_validity
        for (const duplicate of rows.slice(1)) this.dropCachedRow(duplicate.id)
        const occupant = selectOccupant.get(accountId, toId, toUid, uidValidity) as
          | { id: number; message_id: string }
          | undefined
        if (occupant && occupant.id !== keep.id) {
          if (occupant.message_id && occupant.message_id === keep.message_id) {
            // The same message is already cached (and probably richer) there.
            this.dropCachedRow(keep.id)
            ids.push(occupant.id)
            continue
          }
          this.dropCachedRow(occupant.id)
        }
        update.run(toId, toUid, uidValidity, keep.id)
        ids.push(keep.id)
      }
    })
    tx()
    return ids
  }

  /** Moves cached rows between folders, keeping their UIDs (no COPYUID map). */
  moveCached(accountId: string, fromPath: string, toPath: string, uids: number[]): number[] {
    return this.relocateCached(
      accountId,
      fromPath,
      toPath,
      uids.map((uid) => [uid, uid] as [number, number])
    )
  }

  /** Moves cached rows using an explicit (sourceUid -> newUid) map (moves/undo). */
  moveCachedMapped(
    accountId: string,
    fromPath: string,
    toPath: string,
    pairs: Array<[number, number]>
  ): void {
    this.relocateCached(accountId, fromPath, toPath, pairs)
  }

  subscriptionAggregates(accountId: string): Array<{
    address: string
    name: string
    count: number
    firstDate: number
    lastDate: number
    unread: number
    folderPath: string
    uid: number
  }> {
    const rows = this.db
      .prepare(
        `SELECT json_extract(m.from_json, '$[0].address') AS address,
                json_extract(m.from_json, '$[0].name') AS name,
                COUNT(*) AS n,
                MIN(m.date) AS first_date,
                MAX(m.date) AS last_date,
                SUM(CASE WHEN m.flags_json LIKE '%"seen":true%' THEN 0 ELSE 1 END) AS unread,
                (SELECT f2.path FROM messages m2 JOIN folders f2 ON f2.id = m2.folder_id
                  WHERE m2.account_id = m.account_id
                    AND json_extract(m2.from_json, '$[0].address') = json_extract(m.from_json, '$[0].address')
                    AND f2.special_use != 'trash'
                  ORDER BY m2.date DESC LIMIT 1) AS folder_path,
                (SELECT m3.uid FROM messages m3 JOIN folders f3 ON f3.id = m3.folder_id
                  WHERE m3.account_id = m.account_id
                    AND json_extract(m3.from_json, '$[0].address') = json_extract(m.from_json, '$[0].address')
                    AND f3.special_use != 'trash'
                  ORDER BY m3.date DESC LIMIT 1) AS uid
         FROM messages m
         JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ? AND m.category IN ('subscription', 'promotion')
           AND f.special_use != 'trash'
         GROUP BY address
         ORDER BY n DESC, last_date DESC
         LIMIT 500`
      )
      .all(accountId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      address: String(r.address ?? ''),
      name: String(r.name ?? ''),
      count: Number(r.n ?? 0),
      firstDate: Number(r.first_date ?? 0),
      lastDate: Number(r.last_date ?? 0),
      unread: Number(r.unread ?? 0),
      folderPath: String(r.folder_path ?? 'INBOX'),
      uid: Number(r.uid ?? 0)
    }))
  }

  /** All cached messages from one sender, used by subscription row actions. */
  listMessagesBySender(accountId: string, address: string, limit = 2000): MessageSummary[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, f.path AS folder_path FROM messages m
         JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ?
           AND lower(json_extract(m.from_json, '$[0].address')) = lower(?)
           AND f.special_use != 'trash'
         ORDER BY m.date DESC, m.id DESC
         LIMIT ?`
      )
      .all(accountId, address, limit) as MessageRow[]
    return this.mapRows(rows)
  }

  recentContacts(accountId: string, limit = 50): Array<{ address: string; name: string; lastDate: number }> {
    const rows = this.db
      .prepare(
        `SELECT MIN(address) AS address, MAX(name) AS name, MAX(date) AS lastDate
         FROM (
           SELECT json_extract(m.from_json, '$[0].address') AS address,
                  json_extract(m.from_json, '$[0].name') AS name, m.date AS date
           FROM messages m WHERE m.account_id = @accountId
           UNION ALL
           SELECT json_extract(j.value, '$.address'), json_extract(j.value, '$.name'), m.date
           FROM messages m, json_each(m.to_json) j WHERE m.account_id = @accountId
           UNION ALL
           SELECT json_extract(j.value, '$.address'), json_extract(j.value, '$.name'), m.date
           FROM messages m, json_each(m.cc_json) j WHERE m.account_id = @accountId
         )
         WHERE address LIKE '%@%' AND address NOT LIKE '%@invalid'
         GROUP BY lower(address)
         ORDER BY lastDate DESC
         LIMIT @limit`
      )
      .all({ accountId, limit }) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      address: String(row.address),
      name: String(row.name ?? ''),
      lastDate: Number(row.lastDate ?? 0)
    }))
  }

  setSuspicious(accountId: string, folderPath: string, uid: number, json: string | null): void {
    const fid = this.folderId(accountId, folderPath)
    this.db
      .prepare(`UPDATE messages SET suspicious_json = ? WHERE folder_id = ? AND uid = ?`)
      .run(json, fid, uid)
  }

  markFolderSeen(accountId: string, folderPath: string): void {
    const folder = this.getFolder(accountId, folderPath)
    if (!folder) return
    const fid = this.folderId(accountId, folderPath)
    this.db
      .prepare(`UPDATE messages SET flags_json = json_set(flags_json, '$.seen', json('true')) WHERE folder_id = ?`)
      .run(fid)
  }

  setClassification(
    accountId: string,
    folderPath: string,
    uid: number,
    category: Category,
    confidence: number,
    signals: string[],
    version: number
  ): void {
    const fid = this.folderId(accountId, folderPath)
    this.db
      .prepare(
        `UPDATE messages SET category = ?, category_confidence = ?, category_signals = ?, classifier_version = ?
         WHERE folder_id = ? AND uid = ?`
      )
      .run(category, confidence, JSON.stringify(signals), version, fid, uid)
  }

  clearClassifications(accountId: string): void {
    this.db
      .prepare(`UPDATE messages SET category = NULL, category_confidence = NULL, category_signals = NULL, classifier_version = NULL WHERE account_id = ?`)
      .run(accountId)
  }

  unclassifiedRows(accountId: string, classifierVersion: number, limit: number): MessageRow[] {
    return this.db
      .prepare(
        `SELECT m.*, f.path AS folder_path FROM messages m
         JOIN folders f ON f.id = m.folder_id
         WHERE m.account_id = ? AND (m.classifier_version IS NULL OR m.classifier_version != ?)
         ORDER BY m.date DESC LIMIT ?`
      )
      .all(accountId, classifierVersion, limit) as MessageRow[]
  }

  messagesNeedingBody(accountId: string, folderPath: string, limit = 20): MessageRow[] {
    const fid = this.folderId(accountId, folderPath)
    return this.db
      .prepare(
        `SELECT m.*, f.path AS folder_path FROM messages m JOIN folders f ON f.id = m.folder_id
         WHERE m.folder_id = ? AND m.body_fetched = 0 ORDER BY m.date DESC LIMIT ?`
      )
      .all(fid, limit) as MessageRow[]
  }

  search(options: SearchOptions): MessageSummary[] {
    const conditions: string[] = []
    const params: Record<string, unknown> = { limit: options.limit ?? 100 }
    if (options.accountId) {
      conditions.push('m.account_id = @accountId')
      params.accountId = options.accountId
    }
    if (options.inFolder) {
      conditions.push('f.path = @inFolder')
      params.inFolder = options.inFolder
    }
    if (options.unread) conditions.push(`(m.flags_json NOT LIKE '%"seen":true%')`)
    if (options.hasAttachment) conditions.push('m.has_attachments = 1')
    if (options.before) {
      conditions.push('m.date < @before')
      params.before = options.before
    }
    if (options.after) {
      conditions.push('m.date >= @after')
      params.after = options.after
    }
    if (options.isSubscription) conditions.push(`m.category = 'subscription'`)
    if (options.isPromo) conditions.push(`m.category = 'promotion'`)
    if (options.list) {
      conditions.push(`m.headers_json LIKE @listLike`)
      params.listLike = `%${options.list}%`
    }
    if (options.tags?.length) {
      const names = options.tags.map((tag, index) => {
        params[`tag${index}`] = tag
        return `@tag${index}`
      })
      conditions.push(`EXISTS (SELECT 1 FROM message_tags mt WHERE mt.account_id = m.account_id
        AND mt.message_key = CASE WHEN m.message_id != '' THEN m.message_id ELSE f.path || ':' || m.uid END
        AND mt.tag IN (${names.join(', ')}) COLLATE NOCASE)`)
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    try {
      if (options.match) {
        params.match = options.match
        const rows = this.db
          .prepare(
            `SELECT m.*, f.path AS folder_path FROM messages m
             JOIN folders f ON f.id = m.folder_id
             JOIN messages_fts ON messages_fts.rowid = m.id
             WHERE messages_fts MATCH @match ${conditions.length ? 'AND ' + conditions.join(' AND ') : ''}
             ORDER BY m.date DESC LIMIT @limit`
          )
          .all(params) as MessageRow[]
        return this.mapRows(rows)
      }
      const rows = this.db
        .prepare(
          `SELECT m.*, f.path AS folder_path FROM messages m
           JOIN folders f ON f.id = m.folder_id
           ${where} ORDER BY m.date DESC LIMIT @limit`
        )
        .all(params) as MessageRow[]
      return this.mapRows(rows)
    } catch {
      // Invalid FTS syntax never surfaces to the user (MAIL-09).
      return []
    }
  }

  // ------------------------------------------------------------------ outbox

  addOutbox(accountId: string, op: string, payload: unknown, now: number): number {
    const result = this.db
      .prepare(
        `INSERT INTO outbox (account_id, op, payload_json, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', 0, ?, ?)`
      )
      .run(accountId, op, JSON.stringify(payload), now, now)
    return Number(result.lastInsertRowid)
  }

  listOutbox(accountId: string, status = 'pending'): Array<{ id: number; accountId: string; op: string; payload: unknown; attempts: number }> {
    const rows = this.db
      .prepare(`SELECT * FROM outbox WHERE account_id = ? AND status = ? ORDER BY id ASC`)
      .all(accountId, status) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id),
      accountId: String(r.account_id),
      op: String(r.op),
      payload: parseJson(r.payload_json as string, {}),
      attempts: Number(r.attempts)
    }))
  }

  markOutbox(id: number, status: string, error: string | null, now: number): void {
    this.db
      .prepare(`UPDATE outbox SET status = ?, last_error = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?`)
      .run(status, error, now, id)
  }

  listOutboxItems(accountId: string): OutboxItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM outbox WHERE account_id = ? AND status != 'done' ORDER BY id ASC`
      )
      .all(accountId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id),
      accountId: String(r.account_id),
      op: String(r.op),
      payload: parseJson<Record<string, unknown>>(r.payload_json as string, {}),
      status: String(r.status) as OutboxItem['status'],
      attempts: Number(r.attempts),
      error: r.last_error == null ? undefined : String(r.last_error),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at)
    }))
  }

  getOutboxItem(accountId: string, id: number): OutboxItem | null {
    return this.listOutboxItems(accountId).find((item) => item.id === id) ?? null
  }

  resetOutbox(id: number, now: number): void {
    this.db
      .prepare(`UPDATE outbox SET status = 'pending', last_error = NULL, updated_at = ? WHERE id = ?`)
      .run(now, id)
  }

  deleteOutbox(id: number): void {
    this.db.prepare(`DELETE FROM outbox WHERE id = ?`).run(id)
  }

  pendingCount(accountId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND status != 'done'`)
      .get(accountId) as { n: number }
    return row.n
  }

  // ------------------------------------------------------------------- moves

  recordMove(
    accountId: string,
    sourceFolder: string,
    targetFolder: string,
    messageIds: number[],
    copyUidMap: Array<[number, number]> | null,
    now: number
  ): number {
    const result = this.db
      .prepare(
        `INSERT INTO moves (account_id, source_folder, target_folder, message_ids_json, copy_uid_map_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        accountId,
        sourceFolder,
        targetFolder,
        JSON.stringify(messageIds),
        copyUidMap ? JSON.stringify(copyUidMap) : null,
        now
      )
    return Number(result.lastInsertRowid)
  }

  getMove(id: number): {
    id: number
    accountId: string
    sourceFolder: string
    targetFolder: string
    messageIds: number[]
    copyUidMap: Array<[number, number]> | null
    undone: boolean
  } | null {
    const row = this.db.prepare(`SELECT * FROM moves WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    return {
      id: Number(row.id),
      accountId: String(row.account_id),
      sourceFolder: String(row.source_folder),
      targetFolder: String(row.target_folder),
      messageIds: parseJson(row.message_ids_json as string, []),
      copyUidMap: parseJson(row.copy_uid_map_json as string | null, null),
      undone: Boolean(row.undone)
    }
  }

  markMoveUndone(id: number): void {
    this.db.prepare(`UPDATE moves SET undone = 1 WHERE id = ?`).run(id)
  }

  // ----------------------------------------------------------------- history

  recordSenderMove(accountId: string, senderKey: string, folder: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO sender_history (account_id, sender_key, folder, count, last_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(account_id, sender_key, folder) DO UPDATE SET
           count = MIN(500, sender_history.count + 1), last_at = excluded.last_at`
      )
      .run(accountId, senderKey, folder, now)
  }

  loadHistory(accountId: string): MoveHistoryEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM sender_history WHERE account_id = ?`)
      .all(accountId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      accountId,
      senderKey: String(r.sender_key),
      folder: String(r.folder),
      count: Number(r.count),
      lastAt: Number(r.last_at)
    }))
  }

  resetSortingData(accountId: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM sender_history WHERE account_id = ?`).run(accountId)
      this.db
        .prepare(`UPDATE messages SET category = NULL, category_confidence = NULL, category_signals = NULL, classifier_version = NULL WHERE account_id = ?`)
        .run(accountId)
    })
    tx()
  }

  // ------------------------------------------------------------------- rules

  listRules(accountId: string): MailRule[] {
    const rows = this.db
      .prepare(`SELECT * FROM rules WHERE account_id = ? ORDER BY id`)
      .all(accountId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id),
      matchType: String(r.match_type) === 'domain' ? 'domain' : 'sender',
      matchValue: String(r.match_value),
      targetFolder: String(r.target_folder),
      enabled: Boolean(r.enabled),
      createdAt: Number(r.created_at)
    }))
  }

  getRule(accountId: string, id: number): MailRule | null {
    return this.listRules(accountId).find((rule) => rule.id === id) ?? null
  }

  setRuleEnabled(accountId: string, id: number, enabled: boolean): void {
    this.db
      .prepare(`UPDATE rules SET enabled = ? WHERE account_id = ? AND id = ?`)
      .run(enabled ? 1 : 0, accountId, id)
  }

  addRule(accountId: string, matchType: string, matchValue: string, targetFolder: string, now: number): number {
    const result = this.db
      .prepare(
        `INSERT INTO rules (account_id, match_type, match_value, target_folder, enabled, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`
      )
      .run(accountId, matchType, matchValue, targetFolder, now)
    return Number(result.lastInsertRowid)
  }

  updateRule(
    accountId: string,
    id: number,
    matchType: string,
    matchValue: string,
    targetFolder: string
  ): void {
    this.db
      .prepare(
        `UPDATE rules SET match_type = ?, match_value = ?, target_folder = ?
         WHERE account_id = ? AND id = ?`
      )
      .run(matchType, matchValue, targetFolder, accountId, id)
  }

  deleteRule(accountId: string, id: number): void {
    this.db.prepare(`DELETE FROM rules WHERE account_id = ? AND id = ?`).run(accountId, id)
  }

  // ------------------------------------------------------------- unsubscribes

  recordUnsubscribe(accountId: string, senderKey: string, method: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO unsubscribes (account_id, sender_key, requested_at, method)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id, sender_key) DO UPDATE SET requested_at = excluded.requested_at, method = excluded.method`
      )
      .run(accountId, senderKey, now, method)
  }

  listUnsubscribes(accountId: string): Array<{ senderKey: string; requestedAt: number; method: string }> {
    const rows = this.db
      .prepare(`SELECT * FROM unsubscribes WHERE account_id = ?`)
      .all(accountId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      senderKey: String(r.sender_key),
      requestedAt: Number(r.requested_at),
      method: String(r.method)
    }))
  }

  // -------------------------------------------------------- image allowances

  hasImageAllowance(accountId: string, scope: 'message' | 'sender', value: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM image_allowances WHERE account_id = ? AND scope = ? AND value = ?`)
      .get(accountId, scope, value) as { ok: number } | undefined
    return Boolean(row)
  }

  addImageAllowance(accountId: string, scope: 'message' | 'sender', value: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO image_allowances (account_id, scope, value, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id, scope, value) DO NOTHING`
      )
      .run(accountId, scope, value, now)
  }

  // ---------------------------------------------------------------- archives

  listArchives(): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM archives ORDER BY created_at DESC`).all() as Array<
      Record<string, unknown>
    >
  }

  addArchive(a: {
    id: string
    name: string
    sourcePath: string
    mode: string
    pstFormat: string
    totalMessages: number
    mailMessages: number
    skipped: Record<string, number>
    createdAt: number
  }): void {
    this.db
      .prepare(
        `INSERT INTO archives (id, name, source_path, mode, pst_format, total_messages, mail_messages, skipped_json, created_at)
         VALUES (@id, @name, @sourcePath, @mode, @pstFormat, @totalMessages, @mailMessages, @skippedJson, @createdAt)
         ON CONFLICT(id) DO UPDATE SET mode=excluded.mode, source_path=excluded.source_path`
      )
      .run({ ...a, skippedJson: JSON.stringify(a.skipped) })
  }

  updateArchiveSource(a: {
    id: string
    name: string
    sourcePath: string
    pstFormat: string
    totalMessages: number
    mailMessages: number
    skipped: Record<string, number>
  }): void {
    this.db
      .prepare(
        `UPDATE archives SET name = @name, source_path = @sourcePath, pst_format = @pstFormat,
          total_messages = @totalMessages, mail_messages = @mailMessages, skipped_json = @skippedJson
         WHERE id = @id`
      )
      .run({ ...a, skippedJson: JSON.stringify(a.skipped) })
  }

  removeArchive(id: string): void {
    this.db.prepare(`DELETE FROM archives WHERE id = ?`).run(id)
  }

  getArchive(id: string): Record<string, unknown> | null {
    return (this.db.prepare(`SELECT * FROM archives WHERE id = ?`).get(id) as Record<string, unknown>) ?? null
  }

  // ------------------------------------------------------------------ tokens

  getTokenRow(accountId: string): { accessCipher: string; refreshCipher: string | null; expiresAt: number; scope?: string; tokenType?: string } | null {
    const row = this.db.prepare(`SELECT * FROM tokens WHERE account_id = ?`).get(accountId) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    return {
      accessCipher: String(row.access_cipher),
      refreshCipher: row.refresh_cipher == null ? null : String(row.refresh_cipher),
      expiresAt: Number(row.expires_at),
      scope: row.scope == null ? undefined : String(row.scope),
      tokenType: row.token_type == null ? undefined : String(row.token_type)
    }
  }

  saveTokenRow(accountId: string, row: { accessCipher: string; refreshCipher: string | null; expiresAt: number; scope?: string; tokenType?: string }, now: number): void {
    this.db
      .prepare(
        `INSERT INTO tokens (account_id, access_cipher, refresh_cipher, expires_at, scope, token_type, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET access_cipher=excluded.access_cipher, refresh_cipher=excluded.refresh_cipher,
           expires_at=excluded.expires_at, scope=excluded.scope, token_type=excluded.token_type, updated_at=excluded.updated_at`
      )
      .run(accountId, row.accessCipher, row.refreshCipher, row.expiresAt, row.scope ?? null, row.tokenType ?? null, now)
  }

  clearTokens(accountId: string): void {
    this.db.prepare(`DELETE FROM tokens WHERE account_id = ?`).run(accountId)
  }

  clearCache(): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM messages`).run()
      this.db.prepare(`DELETE FROM outbox WHERE status = 'done'`).run()
      // Drop the sync cursors too, otherwise a folder with an unchanged
      // UIDNEXT looks fully synced and never repopulates (STORE-03).
      this.db
        .prepare(
          `UPDATE folders SET total = NULL, unread = NULL, last_synced_at = NULL,
            uid_validity = NULL, uid_next = NULL, highest_modseq = NULL, backfill_uid = NULL`
        )
        .run()
    })
    tx()
    try {
      this.db.prepare(`INSERT INTO messages_fts(messages_fts) VALUES('rebuild')`).run()
    } catch {
      /* contentless tables cannot rebuild without content */
    }
  }

  /** Physical cache size for the database plus its WAL sidecar. */
  cacheBytes(): number {
    const name = this.db.name
    if (!name || name === ':memory:') return 0
    let total = 0
    for (const suffix of ['', '-wal']) {
      try {
        total += statSync(`${name}${suffix}`).size
      } catch {
        /* the sidecar may not exist */
      }
    }
    return total
  }

  private liveCacheBytes(): number {
    const pageSize = Number(this.db.pragma('page_size', { simple: true }) ?? 0)
    const pageCount = Number(this.db.pragma('page_count', { simple: true }) ?? 0)
    const free = Number(this.db.pragma('freelist_count', { simple: true }) ?? 0)
    return Math.max(0, pageCount - free) * pageSize
  }

  /**
   * Keeps the disposable cache under its configured cap (STORE-03).
   * Body content is dropped oldest-first so the list and its metadata stay
   * intact; if that is still not enough, the oldest message rows are removed.
   */
  enforceCacheCap(maxBytes: number): {
    beforeBytes: number
    afterBytes: number
    clearedBodies: number
    removedMessages: number
    vacuumed: boolean
  } {
    const beforeBytes = this.cacheBytes()
    const result = {
      beforeBytes,
      afterBytes: beforeBytes,
      clearedBodies: 0,
      removedMessages: 0,
      vacuumed: false
    }
    if (!maxBytes || beforeBytes <= maxBytes) return result
    const target = Math.max(0, Math.floor(maxBytes * 0.9))
    const bodyRows = this.db.prepare(
      `SELECT id, subject, snippet, from_json, to_json FROM messages
       WHERE body_fetched = 1 OR html IS NOT NULL OR text IS NOT NULL OR sanitized_html IS NOT NULL
       ORDER BY date ASC, id ASC LIMIT 200`
    )
    const clearBody = this.db.prepare(
      `UPDATE messages SET html = NULL, text = NULL, sanitized_html = NULL,
        attachments_json = '[]', body_fetched = 0 WHERE id = ?`
    )
    while (this.liveCacheBytes() > target) {
      const rows = bodyRows.all() as Array<{
        id: number
        subject: string
        snippet: string
        from_json: string
        to_json: string
      }>
      if (!rows.length) break
      const tx = this.db.transaction(() => {
        for (const row of rows) {
          clearBody.run(row.id)
          this.reindex(
            row.id,
            row.subject,
            row.snippet,
            addressesToText(parseJson<MailAddress[]>(row.from_json, [])),
            addressesToText(parseJson<MailAddress[]>(row.to_json, []))
          )
        }
      })
      tx()
      result.clearedBodies += rows.length
    }
    if (this.liveCacheBytes() > target) {
      const oldest = this.db.prepare(
        `SELECT id FROM messages ORDER BY date ASC, id ASC LIMIT 500`
      )
      const removeMessage = this.db.prepare(`DELETE FROM messages WHERE id = ?`)
      const removeFts = this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`)
      while (this.liveCacheBytes() > target) {
        const rows = oldest.all() as Array<{ id: number }>
        if (!rows.length) break
        const tx = this.db.transaction(() => {
          for (const row of rows) {
            removeFts.run(row.id)
            removeMessage.run(row.id)
          }
        })
        tx()
        result.removedMessages += rows.length
      }
    }
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)')
    } catch {
      /* checkpoint is best-effort */
    }
    if (result.clearedBodies || result.removedMessages) {
      if (this.cacheBytes() > maxBytes) {
        this.db.exec('VACUUM')
        result.vacuumed = true
      }
    }
    result.afterBytes = this.cacheBytes()
    return result
  }
}
