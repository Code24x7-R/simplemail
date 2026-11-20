import type { PstFolderInfo, PstItemSummary, PstMessage, PstReader, PstScanResult, RemoteAttachment } from '@shared/types'
import { mapPstMessage, isMailMessageClass, type RawPstItem } from '@shared/pst/map'
import { isDefaultExcludedPstFolder } from '@shared/pst/folders'
import { estimateImportSeconds } from '@shared/pst/import-planner'

export interface FakePstOptions {
  /** Total number of items (mail + non-mail). */
  total?: number
  folders?: string[]
  /** Every Nth mail item gets hostile HTML. */
  xssEvery?: number
  /** Fail open() with this error message. */
  openError?: string
  /** Slow each message read a little (ms), for cancel tests. */
  messageDelayMs?: number
  format?: 'ansi' | 'unicode'
}

const XSS_BODY =
  '<html><body><p>Hostile</p><img src=x onerror="alert(1)"><a href="javascript:alert(2)">click</a><script>alert(3)</script></body></html>'

/**
 * Deterministic in-memory PST reader used by tests, the performance fixture
 * and demo mode. Real files use the pst-extractor adapter in the utility
 * process; this reader exercises the same mapping and import code paths.
 */
export class FakePstReader implements PstReader {
  private raw: RawPstItem[] = []
  private opened = false
  private readonly options: Required<Pick<FakePstOptions, 'total' | 'folders' | 'xssEvery' | 'messageDelayMs' | 'format'>> & FakePstOptions

  constructor(options: FakePstOptions = {}) {
    this.options = {
      total: options.total ?? 60,
      folders: options.folders ?? ['Inbox', 'Sent Items', 'Archive/2023'],
      xssEvery: options.xssEvery ?? 7,
      messageDelayMs: options.messageDelayMs ?? 0,
      format: options.format ?? 'unicode',
      ...options
    }
  }

  async open(path: string): Promise<PstScanResult> {
    if (this.options.openError) throw new Error(this.options.openError)
    if (!path.toLowerCase().endsWith('.pst')) throw new Error('Not a .pst file')
    this.raw = []
    for (let i = 0; i < this.options.total; i++) {
      const folderPath = this.options.folders[i % this.options.folders.length]
      const nonMail = i % 23 === 22
      const withAttachment = i % 11 === 5
      const html = i % this.options.xssEvery === 0 ? XSS_BODY : `<html><body><p>Body of message ${i}</p></body></html>`
      this.raw.push({
        index: i,
        folderPath,
        messageClass: nonMail ? 'IPM.Appointment' : 'IPM.Note',
        subject: nonMail ? `Appointment ${i}` : `Legacy message ${i}`,
        senderName: `Sender ${i % 20}`,
        senderEmail: `sender${i % 20}@legacy.test`,
        senderAddressType: 'SMTP',
        recipients: [{ name: 'Demo User', address: 'demo@simplemail.test', type: 'to' }],
        submittedAt: Date.UTC(2015, 0, 1) + i * 3_600_000,
        bodyHtml: html,
        bodyText: `Plain body of message ${i}`,
        read: i % 3 === 0,
        attachments: withAttachment
          ? [
              {
                filename: `file-${i}.pdf`,
                mimeType: 'application/pdf',
                size: 10,
                content: new TextEncoder().encode('%PDF-1.4 fake')
              }
            ]
          : []
      })
    }
    this.opened = true
    return this.scanResult()
  }

  private scanResult(): PstScanResult {
    const mail = this.raw.filter((r) => isMailMessageClass(r.messageClass))
    const skipped: Record<string, number> = {}
    for (const item of this.raw) {
      if (isMailMessageClass(item.messageClass)) continue
      skipped[item.messageClass] = (skipped[item.messageClass] ?? 0) + 1
    }
    const folders = this.folderInfos()
    const totalBytes = this.raw.reduce((n, r) => n + (r.size ?? 2000), 0)
    return {
      format: this.options.format,
      folders,
      totalMessages: this.raw.length,
      mailMessages: mail.length,
      skippedClasses: skipped,
      totalBytes,
      estimatedSeconds: estimateImportSeconds(mail.length, totalBytes)
    }
  }

  private folderInfos(): PstFolderInfo[] {
    return this.options.folders.map((path) => {
      const items = this.raw.filter((r) => r.folderPath === path)
      const name = path.split('/').pop() ?? path
      return {
        path,
        name,
        depth: path.split('/').length - 1,
        messageCount: items.length,
        mailCount: items.filter((r) => isMailMessageClass(r.messageClass)).length,
        mailFolder: true,
        excludeByDefault: isDefaultExcludedPstFolder(name)
      }
    })
  }

  async folders(): Promise<PstFolderInfo[]> {
    this.assertOpen()
    return this.folderInfos()
  }

  async listMessages(folderPath: string, offset: number, limit: number): Promise<PstItemSummary[]> {
    this.assertOpen()
    const items = this.raw.filter((r) => r.folderPath === folderPath)
    return items.slice(offset, offset + limit).map((r) => {
      const mapped = mapPstMessage(r)
      const m = mapped.message
      return {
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
      }
    })
  }

  async message(uid: number): Promise<PstMessage> {
    this.assertOpen()
    if (this.options.messageDelayMs) await new Promise((r) => setTimeout(r, this.options.messageDelayMs))
    const raw = this.raw.find((r) => r.index === uid)
    if (!raw) throw new Error(`Item ${uid} not found`)
    const mapped = mapPstMessage(raw)
    const attachments: RemoteAttachment[] = raw.attachments?.map((a, i) => ({
      filename: a.filename,
      mimeType: a.mimeType ?? 'application/octet-stream',
      size: a.size,
      content: a.content ?? new TextEncoder().encode(''),
      contentId: `inline-${i}`
    })) ?? []
    return { ...mapped.message, attachments }
  }

  async close(): Promise<void> {
    this.opened = false
  }

  private assertOpen(): void {
    if (!this.opened) throw new Error('PST reader is not open')
  }
}
