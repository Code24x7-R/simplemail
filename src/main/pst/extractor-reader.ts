import type { PstFolderInfo, PstItemSummary, PstMessage, PstReader, PstScanResult, RemoteAttachment } from '@shared/types'
import { mapPstMessage, isMailMessageClass, type RawPstItem } from '@shared/pst/map'
import { estimateImportSeconds } from '@shared/pst/import-planner'
import { isDefaultExcludedPstFolder, isMailFolderContainerClass } from '@shared/pst/folders'

export interface FolderRecord {
  path: string
  name: string
  depth: number
  folder: any
  items?: Array<{ uid: number; node: any }>
  messageCount?: number
  mailCount?: number
  /** Source row for each yielded child, used to page over placeholder rows. */
  rows?: number[]
  mailFolder?: boolean
  excludeByDefault?: boolean
}

export interface FolderWalkResult {
  folders: FolderRecord[]
  warnings: string[]
  skippedFolders: string[]
}

export interface FolderItemsResult {
  items: Array<{ uid: number; node: any }>
  warnings: string[]
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The PST worker is started with --expose-gc; tests and direct use no-op. */
function collectGarbage(): void {
  const gc = (globalThis as { gc?: () => void }).gc
  if (gc) gc()
}

/**
 * pst-extractor caches the full email table (and sometimes a descriptor-tree
 * fallback) on each folder object. Releasing those tables is required for a
 * multi-GB archive, otherwise the folder records alone retain every node.
 */
function childUid(child: any, fallback: number): number {
  try {
    const candidate = Number(child?.descriptorNodeId ?? fallback)
    if (Number.isFinite(candidate) && candidate >= 0) return candidate
  } catch {
    /* fall through */
  }
  return fallback
}

/**
 * pst-extractor trusts the folder's stored PR_CONTENT_COUNT, which can be stale
 * after deletions/sync. Its email table has the real row count. Align the
 * cursor limit with the table so rows before a stale count are not skipped.
 */
function prepareFolderChildren(folder: any): number | null {
  let count: number | null = null
  try {
    folder?.initEmailsTable?.()
  } catch {
    /* getNextChild will report the failure */
  }
  try {
    if (folder?.emailsTable) count = Number(folder.emailsTable.rowCount ?? 0)
    else if (Array.isArray(folder?.fallbackEmailsTable)) count = folder.fallbackEmailsTable.length
  } catch {
    count = null
  }
  if (count == null || !Number.isFinite(count)) {
    try {
      const declared = Number(folder?.contentCount)
      if (Number.isFinite(declared) && declared >= 0) count = declared
    } catch {
      count = null
    }
  }
  if (count != null) {
    try {
      if (Number(folder.contentCount) !== count) {
        Object.defineProperty(folder, 'contentCount', { configurable: true, value: count })
      }
    } catch {
      /* leave the parser's value */
    }
  }
  return count
}

/**
 * Yields children in source-row order. A null at a placeholder row advances
 * to the next row instead of silently ending the folder, which is how an
 * otherwise healthy Inbox can appear empty in pst-extractor.
 */
function* iterateFolderChildren(
  folder: any,
  startRow = 0
): Generator<{ child: any; row: number }> {
  const count = prepareFolderChildren(folder)
  let row = Math.max(0, startRow)
  try {
    folder?.moveChildCursorTo?.(row)
  } catch {
    return
  }
  for (;;) {
    const child = folder?.getNextChild?.()
    if (child) {
      let current = row
      try {
        const cursor = Number(folder?.currentEmailIndex)
        if (Number.isFinite(cursor) && cursor > 0) current = cursor - 1
      } catch {
        /* use the requested row */
      }
      yield { child, row: current }
      row = current + 1
      continue
    }
    let current = row
    try {
      const cursor = Number(folder?.currentEmailIndex)
      if (Number.isFinite(cursor) && cursor >= 0) current = cursor
    } catch {
      /* use the requested row */
    }
    if (count == null || current >= count) return
    const next = Math.max(row + 1, current + 1)
    try {
      folder?.moveChildCursorTo?.(next)
    } catch {
      return
    }
    row = next
  }
}

function releaseFolderCache(record: FolderRecord): void {
  record.items = undefined
  try {
    const folder = record.folder
    if (folder && typeof folder === 'object') {
      folder.emailsTable = null
      folder.fallbackEmailsTable = null
      folder.subfoldersTable = null
      folder.currentEmailIndex = 0
    }
  } catch {
    /* pst-extractor internals are best-effort */
  }
}

/** Maps pst-extractor's file type to the user-facing PST format (PST-02). */
export function pstFormatForFileType(fileType: number): 'ansi' | 'unicode' | 'unknown' {
  // 14/15 = ANSI; 23 = Unicode; 36 = Outlook 2013+ Unicode.
  if (fileType === 14 || fileType === 15) return 'ansi'
  if (fileType === 23 || fileType === 36) return 'unicode'
  return 'unknown'
}

/**
 * Outlook search/configuration containers and non-mail item folders carry no
 * mail. Failing to enumerate their children is not mail data loss, so it is
 * reported as a skipped folder rather than a read warning.
 */
export function isNonMailOrInternalFolder(folder: any, name: string): boolean {
  let containerClass = ''
  try {
    containerClass = String(folder?.containerClass ?? '')
  } catch {
    containerClass = ''
  }
  if (/^Outlook\./i.test(containerClass)) return true
  if (
    /^(IPF\.(Appointment|Contact|Task|StickyNote|Journal|Configuration)|IPF\.Note\.OutlookHomepage)$/i.test(
      containerClass
    )
  ) {
    return true
  }
  return /search folder|itemproc|finder|search root/i.test(name)
}

/**
 * Walks the PST folder tree without letting one unreadable branch abort the
 * whole file. A damaged B-tree (pst-extractor's "findBtreeItem Unable to find"
 * error) is recorded as a warning and the remaining siblings are still read.
 */
export function collectPstFolders(root: any): FolderWalkResult {
  const folders: FolderRecord[] = []
  const warnings: string[] = []
  const skippedFolders: string[] = []
  const report = (folder: any, name: string, detail: string): void => {
    if (isNonMailOrInternalFolder(folder, name)) skippedFolders.push(detail)
    else warnings.push(detail)
  }
  const visit = (folder: any, prefix: string, depth: number): void => {
    let name = 'Folder'
    try {
      name = String(folder?.displayName ?? folder?.name ?? 'Folder')
    } catch {
      name = 'Folder'
    }
    const folderPath = prefix ? `${prefix}/${name}` : name
    folders.push({ path: folderPath, name, depth, folder })
    let children: unknown[] = []
    try {
      const result = folder?.getSubFolders?.()
      if (Array.isArray(result)) children = result
      else if (result != null) report(folder, name, `${folderPath}: folder list could not be read`)
    } catch (err) {
      report(folder, name, `${folderPath}: subfolders could not be read (${errorText(err)})`)
      return
    }
    for (const child of children) {
      if (child && typeof child === 'object') visit(child, folderPath, depth + 1)
    }
  }
  if (!root || typeof root !== 'object') {
    return { folders, warnings: ['The PST root folder could not be read.'], skippedFolders }
  }
  visit(root, '', 0)
  return { folders, warnings, skippedFolders }
}

/**
 * Reads one folder's child list. If pst-extractor hits an inconsistent index
 * node part-way through, the items already read are kept and the truncation is
 * recorded instead of discarding the folder.
 */
export function readFolderItems(record: FolderRecord): FolderItemsResult {
  if (record.items) return { items: record.items, warnings: [] }
  const items: Array<{ uid: number; node: any }> = []
  const warnings: string[] = []
  try {
    for (const { child, row } of iterateFolderChildren(record.folder)) {
      items.push({ uid: childUid(child, row), node: child })
      if (items.length > 500_000) {
        warnings.push(`${record.path}: item limit reached (500,000)`)
        break
      }
    }
  } catch (err) {
    warnings.push(`${record.path}: reading stopped after ${items.length} item(s) (${errorText(err)})`)
  }
  record.items = items
  return { items, warnings }
}

function readStream(attachment: any): Uint8Array {
  try {
    const stream = attachment.fileInputStream
    if (!stream) return new Uint8Array()
    const size = attachment.filesize ?? 0
    if (size <= 0 || size > 100 * 1024 * 1024) return new Uint8Array()
    const buffer = Buffer.alloc(size)
    stream.readCompletely(buffer)
    return new Uint8Array(buffer)
  } catch {
    return new Uint8Array()
  }
}

/**
 * pst-extractor adapter (PST-05/PST-06). Runs inside the utility process only.
 * It never writes to the PST file and converts every message through the pure
 * mapping functions in shared/. Damaged index nodes are skipped and reported
 * instead of failing the entire archive (PST-12).
 */
export class ExtractorPstReader implements PstReader {
  private pst: any = null
  private folderRecords: FolderRecord[] = []
  /**
   * Lightweight uid -> (folder, position) index. Folder item nodes are kept
   * only for the active folder, so a 1.6 GB archive does not retain every
   * message object in the worker and trip the 768 MB working-set guard.
   */
  private uidIndex = new Map<number, { folder: FolderRecord; index: number; row: number }>()
  private activeFolder: FolderRecord | null = null
  private activePage: Array<{ uid: number; node: any }> = []
  private warnings: string[] = []
  private skippedFolders: string[] = []

  async open(path: string): Promise<PstScanResult> {
    const { PSTFile } = await import('pst-extractor')
    try {
      this.pst = new PSTFile(path)
    } catch (err) {
      throw new Error(`The PST file could not be opened (${errorText(err)})`)
    }
    let root: any
    try {
      root = this.pst.getRootFolder()
    } catch (err) {
      throw new Error(`The PST file's root folder could not be read (${errorText(err)})`)
    }
    this.folderRecords = []
    this.uidIndex.clear()
    this.activeFolder = null
    this.activePage = []
    this.warnings = []
    this.skippedFolders = []
    const walked = collectPstFolders(root)
    this.folderRecords = walked.folders
    this.warnings.push(...walked.warnings)
    this.skippedFolders.push(...walked.skippedFolders)

    let mail = 0
    const skipped: Record<string, number> = {}
    let total = 0
    for (const record of this.folderRecords) {
      let folderMail = 0
      let index = 0
      let containerClass = ''
      try {
        containerClass = String(record.folder?.containerClass ?? '')
      } catch {
        containerClass = ''
      }
      record.mailFolder = isMailFolderContainerClass(containerClass)
      record.excludeByDefault = isDefaultExcludedPstFolder(record.name)
      record.rows = []
      try {
        for (const { child, row } of iterateFolderChildren(record.folder)) {
          const uid = childUid(child, row)
          total += 1
          let messageClass = ''
          try {
            messageClass = String(child?.messageClass ?? '')
          } catch {
            messageClass = ''
          }
          if (record.mailFolder && isMailMessageClass(messageClass)) {
            mail += 1
            folderMail += 1
          } else {
            skipped[messageClass || 'unknown'] = (skipped[messageClass || 'unknown'] ?? 0) + 1
          }
          record.rows.push(row)
          this.uidIndex.set(uid, { folder: record, index, row })
          index += 1
          if (index > 500_000) {
            this.warnings.push(`${record.path}: item limit reached (500,000)`)
            break
          }
        }
      } catch (err) {
        this.warnings.push(
          `${record.path}: reading stopped after ${index} item(s) (${errorText(err)})`
        )
      }
      record.messageCount = index
      record.mailCount = folderMail
      // Release this folder's nodes and parser tables before walking the next
      // one; the uid index and counts are enough for the later paged import.
      releaseFolderCache(record)
      collectGarbage()
    }
    // The fallback descriptor tree is only needed while walking folders; it
    // can be large on a damaged/large archive and is rebuilt on demand.
    try {
      if (this.pst && typeof this.pst === 'object') this.pst.childrenDescriptorTree = null
    } catch {
      /* best effort */
    }
    const totalBytes = this.folderRecords.reduce((n, f) => n + (f.messageCount ?? 0) * 4096, 0)
    const folderInfos = this.folderRecords
      .filter((f) => (f.messageCount ?? 0) > 0)
      .map((f) => ({
        path: f.path,
        name: f.name,
        depth: f.depth,
        messageCount: f.messageCount ?? 0,
        mailCount: f.mailCount ?? 0,
        mailFolder: f.mailFolder ?? true,
        excludeByDefault: Boolean(f.excludeByDefault)
      }))
    return {
      format: pstFormatForFileType(Number(this.pst?.pstFileType ?? 0)),
      folders: folderInfos,
      totalMessages: total,
      mailMessages: mail,
      skippedClasses: skipped,
      totalBytes,
      estimatedSeconds: estimateImportSeconds(mail, totalBytes),
      warnings: [...this.warnings],
      skippedFolders: [...this.skippedFolders]
    }
  }

  /** Read one cursor page; only this page's message nodes are retained. */
  private readPage(
    record: FolderRecord,
    offset: number,
    limit: number
  ): Array<{ uid: number; node: any }> {
    if (this.activeFolder !== record) {
      if (this.activeFolder) releaseFolderCache(this.activeFolder)
      this.activeFolder = record
      this.activePage = []
    }
    const page: Array<{ uid: number; node: any }> = []
    const start = Math.max(0, Math.floor(offset))
    const startRow = record.rows?.[start] ?? start
    try {
      for (const { child, row } of iterateFolderChildren(record.folder, startRow)) {
        page.push({ uid: childUid(child, row), node: child })
        if (page.length >= limit) break
      }
    } catch (err) {
      this.warnings.push(
        `${record.path}: reading stopped after ${start + page.length} item(s) (${errorText(err)})`
      )
    }
    this.activePage = page
    return page
  }

  async folders(): Promise<PstFolderInfo[]> {
    return this.folderRecords
      .filter((f) => (f.messageCount ?? 0) > 0)
      .map((f) => ({
        path: f.path,
        name: f.name,
        depth: f.depth,
        messageCount: f.messageCount ?? 0,
        mailCount: f.mailCount ?? 0,
        mailFolder: f.mailFolder ?? true,
        excludeByDefault: Boolean(f.excludeByDefault)
      }))
  }

  async listMessages(folderPath: string, offset: number, limit: number): Promise<PstItemSummary[]> {
    const record = this.folderRecords.find((f) => f.path === folderPath)
    if (!record) return []
    const items = this.readPage(record, offset, limit)
    const out: PstItemSummary[] = []
    for (const item of items) {
      const mapped = this.mapItem(item.node, item.uid, record.path, false)
      if (!mapped) {
        this.warnings.push(`${record.path}: item ${item.uid} could not be read`)
        continue
      }
      const m = mapped.message
      out.push({
        uid: m.uid,
        subject: m.subject,
        from: m.from,
        to: m.to,
        date: m.date,
        size: m.size,
        flags: m.flags,
        hasAttachments: m.hasAttachments,
        snippet: m.snippet,
        messageClass: m.messageClass,
        folderPath: m.folderPath,
        messageId: m.messageId
      })
    }
    return out
  }

  private mapItem(
    node: any,
    uid: number,
    folderPath: string,
    includeAttachmentContent = true
  ): ReturnType<typeof mapPstMessage> | null {
    try {
      const raw = this.toRaw(node, uid, folderPath, includeAttachmentContent)
      return mapPstMessage(raw)
    } catch {
      return null
    }
  }

  private toRaw(
    node: any,
    uid: number,
    folderPath: string,
    includeAttachmentContent = true
  ): RawPstItem {
    const attachments: RawPstItem['attachments'] = []
    const count = Number(node.numberOfAttachments ?? 0)
    for (let i = 0; i < count; i++) {
      try {
        const attachment = node.getAttachment(i)
        if (!attachment) continue
        const embedded = attachment.embeddedPSTMessage
        // Summaries only need metadata. Reading every attachment here made a
        // single page with 25-31 MB videos block before the next cancel check.
        const content = includeAttachmentContent ? readStream(attachment) : new Uint8Array()
        const reported = Number(attachment.filesize ?? 0)
        const contentId = String(attachment.contentId ?? '').replace(/^<|>$/g, '') || undefined
        attachments.push({
          filename: String(attachment.longFilename ?? attachment.filename ?? `attachment-${i}`),
          mimeType: String(attachment.mimeTag ?? 'application/octet-stream'),
          // Trust the bytes actually decoded; pst-extractor's filesize can be a
          // Long object that stringifies to an absurd number.
          size: content.length || (Number.isFinite(reported) && reported > 0 ? reported : 0),
          content,
          embedded: Boolean(embedded),
          contentId,
          related: Boolean(contentId),
          hiddenInHtml: Boolean(attachment.isAttachmentInvisibleInHtml)
        })
      } catch {
        /* skip unreadable attachment */
      }
    }
    const recipients: RawPstItem['recipients'] = []
    const recipientCount = Number(node.numberOfRecipients ?? 0)
    for (let i = 0; i < recipientCount; i++) {
      try {
        const r = node.getRecipient(i)
        if (!r) continue
        recipients.push({
          name: String(r.displayName ?? ''),
          address: String(r.smtpAddress ?? r.emailAddress ?? ''),
          type: r.recipientType === 2 ? 'cc' : r.recipientType === 3 ? 'bcc' : 'to',
          addressType: String(r.addrType ?? '')
        })
      } catch {
        /* skip */
      }
    }
    return {
      index: uid,
      folderPath,
      messageClass: String(node.messageClass ?? ''),
      subject: String(node.subject ?? ''),
      transportHeaders: String(node.transportMessageHeaders ?? ''),
      senderName: String(node.senderName ?? ''),
      senderEmail: String(node.senderEmailAddress ?? ''),
      senderAddressType: /@/.test(String(node.senderEmailAddress ?? '')) ? 'SMTP' : 'EX',
      recipients,
      submittedAt: node.clientSubmitTime ? new Date(node.clientSubmitTime).getTime() : undefined,
      deliveredAt: node.messageDeliveryTime ? new Date(node.messageDeliveryTime).getTime() : undefined,
      bodyHtml: String(node.bodyHTML ?? '').trim() || undefined,
      bodyText: String(node.body ?? '').trim() || undefined,
      bodyRtf: String(node.bodyRTF ?? '').trim() || undefined,
      attachments,
      read: Boolean(node.isRead),
      importance: Number(node.importance ?? 1),
      size: Number(node.messageSize ?? 0) || undefined
    }
  }

  async message(uid: number): Promise<PstMessage> {
    const entry = this.uidIndex.get(uid)
    if (!entry) throw new Error(`Item ${uid} not found`)
    let item =
      this.activeFolder === entry.folder
        ? this.activePage.find((candidate) => candidate.uid === uid)
        : undefined
    if (!item) {
      const start = Math.max(0, entry.index - (entry.index % 50))
      item = this.readPage(entry.folder, start, 50).find((candidate) => candidate.uid === uid)
    }
    if (!item) item = this.readPage(entry.folder, entry.index, 1)[0]
    if (!item || item.uid !== uid) throw new Error(`Item ${uid} could not be read`)
    const mapped = this.mapItem(item.node, uid, entry.folder.path)
    if (!mapped) throw new Error(`Item ${uid} could not be read`)
    const raw = this.toRaw(item.node, uid, entry.folder.path)
    const attachments: RemoteAttachment[] = (raw.attachments ?? []).map((a) => ({
      filename: a.filename,
      mimeType: a.mimeType ?? 'application/octet-stream',
      size: a.size,
      content: a.content ?? new Uint8Array(),
      embeddedMessage: a.embedded
    }))
    return { ...mapped.message, attachments }
  }

  /** Non-fatal warnings collected so far (damaged index nodes, skipped items). */
  getWarnings(): string[] {
    return [...this.warnings]
  }

  async close(): Promise<void> {
    try {
      this.pst?.close?.()
    } catch {
      /* ignore */
    }
    this.pst = null
    this.folderRecords = []
    this.uidIndex.clear()
    this.activeFolder = null
    this.activePage = []
    this.warnings = []
    this.skippedFolders = []
  }
}
