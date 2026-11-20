import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  Clock,
  HtmlSanitizer,
  ImportCursor,
  Logger,
  MessageDetail,
  MessageSummary,
  PstFolderInfo,
  PstReader,
  PstScanResult
} from '@shared/types'
import { ArchiveStore, type ArchiveListOptions } from '../db/archive-store'
import type { Repository } from '../db/repository'
import { sanitizeForStorage } from '../html/sanitizer'
import { htmlToPlainText } from '@shared/html/text'
import { advanceProgress, emptyProgress, planImport } from '@shared/pst/import-planner'
import { isMailMessageClass, stableHash } from '@shared/pst/map'
import { inlineCidImages } from '@shared/pst/inline'
import { PstParserUnavailableError } from '@shared/pst/errors'

export interface PstServiceDeps {
  repo: Repository
  archivesDir: string
  clock: Clock
  logger: Logger
  emit: (channel: string, payload: unknown) => void
  createReader: (path: string) => Promise<PstReader>
  createArchivePath: (archiveId: string) => string
  pickFile: () => Promise<string | null>
  sanitizer: HtmlSanitizer
}

export interface ArchiveInfo {
  id: string
  name: string
  sourcePath: string
  mode: 'import' | 'attach'
  pstFormat: string
  totalMessages: number
  mailMessages: number
  skipped: Record<string, number>
  createdAt: number
  complete: boolean
  available: boolean
}

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024
const PST_MAGIC = Buffer.from('!BDN', 'ascii')

/**
 * PST attach/import lifecycle (PST-01..PST-12). Imported archives live in a
 * separate archive.db and are never touched by "Clear local cache".
 */
export class PstService {
  private readonly attached = new Map<string, PstReader>()
  private readonly attachedMailCounts = new Map<string, Map<string, number>>()
  private readonly stores = new Map<string, ArchiveStore>()
  private readonly cancelled = new Set<string>()
  private readonly running = new Set<string>()
  private readonly activeReaders = new Map<string, PstReader>()

  constructor(private readonly deps: PstServiceDeps) {}

  private async validatePath(path: string): Promise<void> {
    if (!path || !path.toLowerCase().endsWith('.pst')) {
      if (path.toLowerCase().endsWith('.ost')) {
        throw new Error(
          'Outlook OST files are tied to an Exchange profile and cannot be read. Connect the account with OAuth, or export a PST from Outlook.'
        )
      }
      throw new Error('Choose an Outlook data file with the .pst extension.')
    }
    let info
    try {
      info = await stat(path)
    } catch {
      throw new Error('The file could not be found. It may have been moved or deleted.')
    }
    if (!info.isFile()) throw new Error('The selected path is not a file.')
    const handle = await open(path, 'r').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EPERM' || err.code === 'EBUSY') {
        throw new Error('The file is locked, probably because Outlook has it open. Close Outlook and try again.')
      }
      throw new Error('The file could not be opened.')
    })
    try {
      const header = Buffer.alloc(4)
      await handle.read(header, 0, 4, 0)
      if (!header.equals(PST_MAGIC)) {
        throw new Error('This file is not a valid Outlook PST file (the header is missing).')
      }
    } finally {
      await handle.close()
    }
  }

  async pickFile(): Promise<string | null> {
    return this.deps.pickFile()
  }

  async scan(path: string): Promise<PstScanResult> {
    await this.validatePath(path)
    let reader: PstReader | null = null
    try {
      reader = await this.deps.createReader(path)
      return await reader.open(path)
    } catch (err) {
      throw new Error(this.describeReaderError(err))
    } finally {
      await reader?.close().catch(() => {})
    }
  }

  private describeReaderError(err: unknown): string {
    if (err instanceof PstParserUnavailableError) return err.message
    const message = err instanceof Error ? err.message : 'The PST file could not be read.'
    if (/password|encrypt|crypt/i.test(message)) {
      return 'This PST file is password-protected or encrypted, which SimpleMail cannot read. Export an unencrypted copy from Outlook.'
    }
    if (/findBtreeItem|unable to find .*is desc|b-?tree|descriptor index|internal index/i.test(message)) {
      return 'This PST file has an inconsistent internal index, so some items cannot be read. You can still import the readable parts, or repair/export the file from Outlook (ScanPST) and try again.'
    }
    if (/truncat|corrupt|invalid|out of range|unexpected end/i.test(message)) {
      return 'The PST file appears to be damaged. SimpleMail can only import the parts that are readable.'
    }
    return message
  }

  listArchives(): ArchiveInfo[] {
    return this.deps.repo.listArchives().map((row) => this.archiveInfo(row))
  }

  private archiveInfo(row: Record<string, unknown>): ArchiveInfo {
    const id = String(row.id)
    const mode = String(row.mode) === 'attach' ? 'attach' : 'import'
    const store = mode === 'import' ? this.store(id) : null
    return {
      id,
      name: String(row.name),
      sourcePath: String(row.source_path),
      mode,
      pstFormat: String(row.pst_format ?? 'unknown'),
      totalMessages: Number(row.total_messages ?? 0),
      mailMessages: Number(row.mail_messages ?? 0),
      skipped: JSON.parse(String(row.skipped_json ?? '{}')) as Record<string, number>,
      createdAt: Number(row.created_at ?? 0),
      complete: store ? store.getMeta('complete') === '1' : true,
      available:
        mode === 'import'
          ? true
          : this.attached.has(id) || existsSync(String(row.source_path ?? ''))
    }
  }

  private store(archiveId: string): ArchiveStore {
    let store = this.stores.get(archiveId)
    if (!store) {
      store = new ArchiveStore(this.deps.createArchivePath(archiveId), archiveId)
      this.stores.set(archiveId, store)
    }
    return store
  }

  async attach(path: string): Promise<{ archive: ArchiveInfo; scan: PstScanResult }> {
    await this.validatePath(path)
    let reader: PstReader | null = null
    let scan: PstScanResult
    try {
      reader = await this.deps.createReader(path)
      scan = await reader.open(path)
    } catch (err) {
      await reader?.close().catch(() => {})
      throw new Error(this.describeReaderError(err))
    }
    const archiveId = stableHash(`attach:${path}:${scan.totalMessages}`)
    this.attached.set(archiveId, reader)
    this.deps.repo.addArchive({
      id: archiveId,
      name: path.split(/[\\/]/).pop() ?? 'Outlook archive',
      sourcePath: path,
      mode: 'attach',
      pstFormat: scan.format,
      totalMessages: scan.totalMessages,
      mailMessages: scan.mailMessages,
      skipped: scan.skippedClasses,
      createdAt: this.deps.clock.now()
    })
    this.deps.emit('archives:changed', {})
    return { archive: this.archiveInfo(this.deps.repo.getArchive(archiveId) ?? {}), scan }
  }

  /**
   * Re-points an attached archive at a moved/copied PST file. The old reader is
   * closed first so the file can be reopened even when Outlook has it locked on
   * a different drive. Imported archives are storage-owned and cannot relocate.
   */
  async relocate(archiveId: string, path?: string): Promise<{ archive: ArchiveInfo; cancelled: boolean }> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) !== 'attach') {
      throw new Error('Only linked (read-only) PST archives can be relocated')
    }
    const chosen = path ?? (await this.deps.pickFile())
    if (!chosen) return { archive: this.archiveInfo(row), cancelled: true }
    await this.validatePath(chosen)
    const previous = this.attached.get(archiveId)
    if (previous) await previous.close().catch(() => {})
    this.attached.delete(archiveId)
    let reader: PstReader | null = null
    let scan: PstScanResult
    try {
      reader = await this.deps.createReader(chosen)
      scan = await reader.open(chosen)
    } catch (err) {
      await reader?.close().catch(() => {})
      throw new Error(this.describeReaderError(err))
    }
    this.attached.set(archiveId, reader)
    this.attachedMailCounts.delete(archiveId)
    const name = chosen.split(/[\\/]/).pop() ?? 'Outlook archive'
    this.deps.repo.updateArchiveSource({
      id: archiveId,
      name,
      sourcePath: chosen,
      pstFormat: scan.format,
      totalMessages: scan.totalMessages,
      mailMessages: scan.mailMessages,
      skipped: scan.skippedClasses
    })
    this.deps.emit('archives:changed', { archiveId })
    return { archive: this.archiveInfo(this.deps.repo.getArchive(archiveId) ?? {}), cancelled: false }
  }

  async import(path: string, folderSubset?: string[]): Promise<{ archiveId: string; resume: boolean }> {
    await this.validatePath(path)
    const existing = this.deps.repo
      .listArchives()
      .find(
        (row) =>
          String(row.source_path) === path &&
          String(row.mode) === 'import' &&
          this.store(String(row.id)).getMeta('complete') !== '1'
      )
    const archiveId = existing ? String(existing.id) : stableHash(`import:${path}:${this.deps.clock.now()}`)
    if (this.running.has(archiveId)) throw new Error('This archive is already being imported')
    this.running.add(archiveId)
    this.cancelled.delete(archiveId)
    const store = this.store(archiveId)
    let reader: PstReader
    try {
      reader = await this.deps.createReader(path)
    } catch (err) {
      this.running.delete(archiveId)
      throw new Error(this.describeReaderError(err))
    }
    this.activeReaders.set(archiveId, reader)
    void this.runImport(archiveId, path, reader, store, folderSubset).finally(() => {
      this.running.delete(archiveId)
      this.activeReaders.delete(archiveId)
    })
    return { archiveId, resume: Boolean(existing) }
  }

  private async runImport(
    archiveId: string,
    sourcePath: string,
    reader: PstReader,
    store: ArchiveStore,
    folderSubset?: string[]
  ): Promise<void> {
    const now = this.deps.clock.now()
    let progress = emptyProgress(0)
    try {
      const scan = await reader.open(sourcePath)
      if (scan.warnings?.length) {
        this.deps.emit('pst:warning', {
          archiveId,
          warnings: scan.warnings,
          message: `${scan.warnings.length} part(s) of the archive could not be read. The readable items will still be imported.`
        })
      }
      this.deps.repo.addArchive({
        id: archiveId,
        name: sourcePath.split(/[\\/]/).pop() ?? 'Outlook archive',
        sourcePath,
        mode: 'import',
        pstFormat: scan.format,
        totalMessages: scan.totalMessages,
        mailMessages: scan.mailMessages,
        skipped: scan.skippedClasses,
        createdAt: now
      })
      // Make the archive visible in the sidebar immediately, not only after a restart.
      this.deps.emit('archives:changed', { archiveId })
      store.setMeta('source', sourcePath)
      store.setMeta('complete', '0')
      const folders = (await reader.folders())
        .filter((f) => f.mailFolder !== false)
        .filter((f) => !folderSubset?.length || folderSubset.includes(f.path))
      for (const folder of folders) store.addFolder(folder)
      const cursors: ImportCursor[] = folders.map((f) => ({
        folderPath: f.path,
        lastIndex: Number(store.getMeta(`cursor:${f.path}`) ?? -1)
      }))
      const plan = planImport(
        folders.map((f) => ({ folderPath: f.path, total: f.messageCount })),
        cursors
      )
      progress = emptyProgress(folders.length, scan.mailMessages)
      let foldersDone = 0
      const blobDir = join(this.deps.archivesDir, archiveId, 'blobs')
      await mkdir(blobDir, { recursive: true })

      for (const item of plan.items) {
        if (this.cancelled.has(archiveId)) {
          this.deps.emit('pst:cancelled', { archiveId, progress })
          await reader.close().catch(() => {})
          return
        }
        let index = item.startIndex
        while (index < item.total) {
          if (this.cancelled.has(archiveId)) {
            this.deps.emit('pst:cancelled', { archiveId, progress })
            await reader.close().catch(() => {})
            return
          }
          let page: import('@shared/types').PstItemSummary[]
          try {
            page = await reader.listMessages(item.folderPath, index, 50)
          } catch (err) {
            if (this.cancelled.has(archiveId)) {
              this.deps.emit('pst:cancelled', { archiveId, progress })
              await reader.close().catch(() => {})
              return
            }
            if (err instanceof PstParserUnavailableError) throw err
            this.deps.logger.warn('PST folder page failed', {
              folder: item.folderPath,
              reason: err instanceof Error ? err.message : 'unknown'
            })
            break
          }
          if (!page.length) break
          for (let j = 0; j < page.length; j++) {
            if (this.cancelled.has(archiveId)) {
              this.deps.emit('pst:cancelled', { archiveId, progress })
              await reader.close().catch(() => {})
              return
            }
            const itemIndex = index + j
            const summary = page[j]
            try {
              const summaryClass = (summary as { messageClass?: string }).messageClass
              if (!summaryClass || !isMailMessageClass(summaryClass)) {
                progress = advanceProgress(progress, { messagesSkipped: 1 })
              } else {
                const message = await reader.message(summary.uid)
                const html = message.html ? inlineCidImages(message.html, message.attachments) : message.html
                const sanitized = sanitizeForStorage(html, message.text, {
                  allowRemoteImages: false,
                  messageRef: `archive|${archiveId}|${message.uid}`
                })
                const stored = { ...message, html: sanitized.html }
                const result = store.insertMessage(
                  stored,
                  stableHash(`${message.messageId}|${message.date}|${message.size}`),
                  this.deps.clock.now()
                )
                if (result.duplicate) {
                  progress = advanceProgress(progress, { duplicates: 1 })
                } else {
                  progress = advanceProgress(
                    progress,
                    { messagesImported: 1, bytes: message.size },
                    item.folderPath
                  )
                  for (const attachment of message.attachments) {
                    if (attachment.size > MAX_ATTACHMENT_BYTES || !attachment.content.length) continue
                    const hash = createHash('sha256').update(attachment.content).digest('hex')
                    const blobPath = join(blobDir, hash)
                    try {
                      await writeFile(blobPath, attachment.content, { flag: 'wx' })
                    } catch {
                      /* content-addressed file already exists */
                    }
                    store.addAttachment({
                      messageUid: message.uid,
                      folderPath: item.folderPath,
                      filename: attachment.filename,
                      mimeType: attachment.mimeType,
                      size: attachment.size,
                      blobPath
                    })
                  }
                }
              }
            } catch (err) {
              if (this.cancelled.has(archiveId)) {
                this.deps.emit('pst:cancelled', { archiveId, progress })
                await reader.close().catch(() => {})
                return
              }
              if (err instanceof PstParserUnavailableError) throw err
              progress = advanceProgress(progress, { failed: 1 })
              this.deps.logger.warn('PST item failed', {
                folder: item.folderPath,
                reason: err instanceof Error ? err.message : 'unknown'
              })
            }
            store.setMeta(`cursor:${item.folderPath}`, String(itemIndex))
          }
          index += page.length
          this.deps.emit('pst:progress', { archiveId, progress })
          if (page.length < 50) break
        }
        foldersDone += 1
        progress = { ...progress, foldersDone }
        this.deps.emit('pst:progress', { archiveId, progress })
      }
      store.setMeta('complete', '1')
      this.deps.emit('archives:changed', { archiveId })
      this.deps.emit('pst:done', { archiveId, progress })
    } catch (err) {
      if (this.cancelled.has(archiveId)) {
        this.deps.emit('pst:cancelled', { archiveId, progress })
        return
      }
      this.deps.logger.warn('PST import failed', {
        archiveId,
        reason: err instanceof Error ? err.message : 'unknown'
      })
      this.deps.emit('pst:error', {
        archiveId,
        message: this.describeReaderError(err)
      })
    } finally {
      await reader.close().catch(() => {})
    }
  }

  async cancel(archiveId: string): Promise<void> {
    this.cancelled.add(archiveId)
    const reader = this.activeReaders.get(archiveId)
    if (reader) void reader.close().catch(() => {})
  }

  async remove(archiveId: string, confirm: boolean): Promise<void> {
    if (!confirm) throw new Error('Removing an archive needs confirmation')
    const reader = this.attached.get(archiveId)
    if (reader) {
      await reader.close().catch(() => {})
      this.attached.delete(archiveId)
    }
    this.attachedMailCounts.delete(archiveId)
    const store = this.stores.get(archiveId)
    if (store) {
      store.close()
      this.stores.delete(archiveId)
    }
    this.deps.repo.removeArchive(archiveId)
    const archivePath = this.deps.createArchivePath(archiveId)
    try {
      await unlink(archivePath)
    } catch (err) {
      this.warnArchiveCleanup(archiveId, archivePath, err)
    }
    for (const suffix of ['-wal', '-shm']) {
      const file = `${archivePath}${suffix}`
      try {
        await unlink(file)
      } catch (err) {
        this.warnArchiveCleanup(archiveId, file, err)
      }
    }
    const archiveDir = join(this.deps.archivesDir, archiveId)
    try {
      await rm(archiveDir, { recursive: true, force: true })
    } catch (err) {
      this.warnArchiveCleanup(archiveId, archiveDir, err)
    }
    this.deps.emit('archives:changed', {})
  }

  private warnArchiveCleanup(archiveId: string, path: string, err: unknown): void {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') return
    this.deps.logger.warn('archive cleanup failed', {
      archiveId,
      path,
      reason: err instanceof Error ? err.message : String(err)
    })
  }

  private async readerFor(archiveId: string): Promise<PstReader> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) === 'attach') {
      let reader = this.attached.get(archiveId)
      if (!reader) {
        try {
          reader = await this.deps.createReader(String(row.source_path))
          await reader.open(String(row.source_path))
          this.attached.set(archiveId, reader)
        } catch {
          throw new Error('Archive unavailable. Locate the PST file or detach this archive.')
        }
      }
      return reader
    }
    throw new Error('Imported archives are read from local storage')
  }

  async archiveFolders(archiveId: string): Promise<PstFolderInfo[]> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) === 'import') return this.store(archiveId).listFolders()
    const reader = await this.readerFor(archiveId)
    return reader.folders()
  }

  private mapAttachedSummary(item: import('@shared/types').PstItemSummary, archiveId: string): MessageSummary {
    return {
      id: item.uid,
      accountId: 'archive',
      folderPath: item.folderPath,
      uid: item.uid,
      messageId: item.messageId,
      subject: item.subject,
      from: item.from,
      to: item.to,
      date: item.date,
      size: item.size,
      flags: item.flags,
      snippet: item.snippet,
      hasAttachments: item.hasAttachments,
      archiveId
    }
  }

  private filterArchiveItems(items: MessageSummary[], options: ArchiveListOptions): MessageSummary[] {
    return items.filter((item) => {
      if (options.unreadOnly && item.flags.seen) return false
      if (options.starredOnly && !item.flags.flagged) return false
      if (options.hasAttachments && !item.hasAttachments) return false
      return true
    })
  }

  private sortArchiveItems(items: MessageSummary[], sort: ArchiveListOptions['sort']): MessageSummary[] {
    const sorted = [...items]
    if (sort === 'oldest') {
      sorted.sort((a, b) => a.date - b.date || a.uid - b.uid)
    } else if (sort === 'sender') {
      sorted.sort((a, b) => {
        const left = a.from[0]?.name || a.from[0]?.address || ''
        const right = b.from[0]?.name || b.from[0]?.address || ''
        const compared = left.localeCompare(right, undefined, { sensitivity: 'base' })
        return compared !== 0 ? compared : b.date - a.date
      })
    } else if (sort === 'subject') {
      sorted.sort(
        (a, b) =>
          a.subject.localeCompare(b.subject, undefined, { sensitivity: 'base' }) || b.date - a.date
      )
    } else {
      sorted.sort((a, b) => b.date - a.date || b.uid - a.uid)
    }
    return sorted
  }

  private async attachedMailItems(archiveId: string, folderPath: string): Promise<MessageSummary[]> {
    const reader = await this.readerFor(archiveId)
    const collected: import('@shared/types').PstItemSummary[] = []
    let index = 0
    while (index < 100_000) {
      const page = await reader.listMessages(folderPath, index, 500)
      if (!page.length) break
      for (const item of page) {
        if (isMailMessageClass(item.messageClass)) collected.push(item)
      }
      index += page.length
      if (page.length < 500) break
    }
    return collected.map((item) => this.mapAttachedSummary(item, archiveId))
  }

  async archiveCount(
    archiveId: string,
    folderPath: string,
    options: ArchiveListOptions = {}
  ): Promise<number> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) === 'import') return this.store(archiveId).countMessages(folderPath, options)
    const reader = await this.readerFor(archiveId)
    const filtered = Boolean(options.unreadOnly || options.starredOnly || options.hasAttachments)
    if (!filtered) {
      let counts = this.attachedMailCounts.get(archiveId)
      if (!counts) {
        counts = new Map()
        this.attachedMailCounts.set(archiveId, counts)
      }
      const cached = counts.get(folderPath)
      if (cached != null) return cached
      let total = 0
      let index = 0
      while (index < 100_000) {
        const page = await reader.listMessages(folderPath, index, 500)
        if (!page.length) break
        total += page.filter((item) => isMailMessageClass(item.messageClass)).length
        index += page.length
        if (page.length < 500) break
      }
      counts.set(folderPath, total)
      return total
    }
    const items = await this.attachedMailItems(archiveId, folderPath)
    return this.filterArchiveItems(items, options).length
  }

  async archiveMessages(
    archiveId: string,
    folderPath: string,
    offset: number,
    limit: number,
    options: ArchiveListOptions = {}
  ): Promise<MessageSummary[]> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) === 'import') {
      return this.store(archiveId).listMessages(folderPath, offset, limit, options)
    }
    const filtered = Boolean(options.unreadOnly || options.starredOnly || options.hasAttachments)
    const sorted = Boolean(options.sort && options.sort !== 'newest')
    if (!filtered && !sorted) {
      const reader = await this.readerFor(archiveId)
      // Offsets are in *mail* items, but the reader pages over every item in
      // the folder (contacts, appointments, …). Scan forward so pagination
      // stays correct instead of silently skipping messages.
      const collected: import('@shared/types').PstItemSummary[] = []
      const need = offset + limit
      let index = 0
      while (collected.length < need && index < 100_000) {
        const page = await reader.listMessages(folderPath, index, 500)
        if (!page.length) break
        for (const item of page) {
          if (isMailMessageClass(item.messageClass)) collected.push(item)
        }
        index += page.length
        if (page.length < 500) break
      }
      return collected.slice(offset, offset + limit).map((item) => this.mapAttachedSummary(item, archiveId))
    }
    const all = await this.attachedMailItems(archiveId, folderPath)
    return this.sortArchiveItems(this.filterArchiveItems(all, options), options.sort).slice(offset, offset + limit)
  }

  /** Full-text search inside one imported archive (linked PSTs are not indexed). */
  searchArchive(archiveId: string, match: string, limit: number): MessageSummary[] {
    if (!match) return []
    const row = this.deps.repo.getArchive(archiveId)
    if (!row || String(row.mode) !== 'import') return []
    return this.store(archiveId)
      .search(match, limit)
      .map((hit) => ({ ...hit, archiveId }))
  }

  /** Full-text search across imported archives (attached archives are not indexed). */
  searchArchives(match: string, limit: number): MessageSummary[] {
    if (!match) return []
    const results: MessageSummary[] = []
    for (const row of this.deps.repo.listArchives()) {
      if (String(row.mode) !== 'import') continue
      results.push(...this.searchArchive(String(row.id), match, limit - results.length))
      if (results.length >= limit) break
    }
    return results.slice(0, limit)
  }

  async archiveMessage(archiveId: string, uid: number, folderPath?: string): Promise<MessageDetail> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) === 'import') {
      const stored = this.store(archiveId).getMessage(uid, folderPath)
      if (!stored) throw new Error('Archived message not found')
      const html = await this.inlineArchivedImages(archiveId, uid, stored.html, stored.attachments)
      const sanitized = sanitizeForStorage(html, stored.text, {
        allowRemoteImages: false,
        messageRef: `archive|${archiveId}|${uid}`
      })
      return {
        ...stored,
        text: stored.text?.trim() || htmlToPlainText(sanitized.html) || undefined,
        html: sanitized.html,
        archiveId,
        sanitizerVersion: sanitized.version
      }
    }
    const reader = await this.readerFor(archiveId)
    const message = await reader.message(uid)
    const html = message.html ? inlineCidImages(message.html, message.attachments) : message.html
    const sanitized = sanitizeForStorage(html, message.text, {
      allowRemoteImages: false,
      messageRef: `archive|${archiveId}|${uid}`
    })
    return {
      id: message.uid,
      accountId: 'archive',
      folderPath: message.folderPath,
      uid: message.uid,
      messageId: message.messageId,
      subject: message.subject,
      from: message.from,
      to: message.to,
      date: message.date,
      size: message.size,
      flags: message.flags,
      snippet: message.snippet,
      hasAttachments: message.hasAttachments,
      headers: message.headers,
      attachments: message.attachments.map((a, i) => ({
        id: `${message.uid}-${i}`,
        filename: a.filename,
        mimeType: a.mimeType,
        declaredMimeType: a.declaredMimeType,
        size: a.size,
        contentId: a.contentId,
        embeddedMessage: a.embeddedMessage
      })),
      archiveId,
      sanitizerVersion: sanitized.version,
      text: message.text?.trim() || htmlToPlainText(sanitized.html) || undefined,
      html: sanitized.html
    }
  }

  /**
   * Existing imported archives stored cid references as simplemail-img URLs,
   * but that protocol only serves account-message inline caches. Resolve them
   * from the archive's own content-addressed blobs so old and new archives
   * render inline images.
   */
  private async inlineArchivedImages(
    archiveId: string,
    uid: number,
    html: string | undefined,
    attachments: MessageDetail['attachments']
  ): Promise<string | undefined> {
    if (!html || !html.includes('simplemail-img://cid/')) return html
    const store = this.store(archiveId)
    const byName = new Map<string, string>()
    for (const attachment of attachments) {
      if (!/^image\//i.test(attachment.mimeType) || attachment.size > MAX_INLINE_IMAGE_BYTES) continue
      const blob = store.getAttachmentBlob(uid, attachment.id)
      if (!blob) continue
      try {
        const bytes = await readFile(blob.blobPath)
        const dataUrl = `data:${attachment.mimeType};base64,${Buffer.from(bytes).toString('base64')}`
        byName.set(attachment.filename.toLowerCase(), dataUrl)
        byName.set(attachment.filename.split('@')[0].toLowerCase(), dataUrl)
      } catch {
        /* leave the reference untouched if the blob is missing */
      }
    }
    if (!byName.size) return html
    return html.replace(/simplemail-img:\/\/cid\/[^"'\s)>]+/gi, (match) => {
      const encoded = match.slice('simplemail-img://cid/'.length)
      let decoded = encoded
      try {
        decoded = decodeURIComponent(encoded)
      } catch {
        /* keep the encoded form */
      }
      const cid = decoded.split('|').at(-1) ?? ''
      return (
        byName.get(cid.toLowerCase()) ??
        byName.get(cid.split('@')[0].toLowerCase()) ??
        match
      )
    })
  }

  async archiveAttachment(
    archiveId: string,
    uid: number,
    attachmentId: string
  ): Promise<{ filename: string; mimeType: string; content: Uint8Array }> {
    const row = this.deps.repo.getArchive(archiveId)
    if (!row) throw new Error('Archive not found')
    if (String(row.mode) === 'import') {
      const attachment = this.store(archiveId).getAttachmentBlob(uid, attachmentId)
      if (!attachment) throw new Error('Attachment not found')
      const content = await readFile(attachment.blobPath)
      return {
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        content: new Uint8Array(content)
      }
    }
    const reader = await this.readerFor(archiveId)
    const message = await reader.message(uid)
    const index = Number(attachmentId.split('-').pop())
    const attachment = message.attachments[index]
    if (!attachment) throw new Error('Attachment not found')
    return {
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      content: attachment.content
    }
  }

  async close(): Promise<void> {
    for (const reader of this.attached.values()) await reader.close().catch(() => {})
    this.attached.clear()
    for (const reader of this.activeReaders.values()) await reader.close().catch(() => {})
    this.activeReaders.clear()
    for (const store of this.stores.values()) store.close()
    this.stores.clear()
  }
}
