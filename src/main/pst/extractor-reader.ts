import type { PstFolderInfo, PstItemSummary, PstMessage, PstReader, PstScanResult, RemoteAttachment } from '@shared/types'
import { mapPstMessage, isMailMessageClass, type RawPstItem } from '@shared/pst/map'
import { estimateImportSeconds } from '@shared/pst/import-planner'

interface FolderRecord {
  path: string
  name: string
  depth: number
  folder: any
  items?: Array<{ uid: number; node: any }>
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
 * mapping functions in shared/.
 */
export class ExtractorPstReader implements PstReader {
  private pst: any = null
  private folderRecords: FolderRecord[] = []
  private byUid = new Map<number, { folder: FolderRecord; node: any }>()

  async open(path: string): Promise<PstScanResult> {
    const { PSTFile } = await import('pst-extractor')
    this.pst = new PSTFile(path)
    const root = this.pst.getRootFolder()
    this.folderRecords = []
    this.byUid.clear()
    const walk = (folder: any, prefix: string, depth: number): void => {
      const name = String(folder.displayName ?? folder.name ?? 'Folder')
      const folderPath = prefix ? `${prefix}/${name}` : name
      this.folderRecords.push({ path: folderPath, name, depth, folder })
      for (const child of folder.getSubFolders?.() ?? []) walk(child, folderPath, depth + 1)
    }
    walk(root, '', 0)

    let mail = 0
    const skipped: Record<string, number> = {}
    let total = 0
    for (const record of this.folderRecords) {
      let items: Array<{ uid: number; node: any }>
      try {
        items = this.readItems(record)
      } catch {
        items = []
      }
      for (const item of items) {
        total += 1
        let messageClass = ''
        try {
          messageClass = String(item.node.messageClass ?? '')
        } catch {
          messageClass = ''
        }
        if (isMailMessageClass(messageClass)) mail += 1
        else skipped[messageClass || 'unknown'] = (skipped[messageClass || 'unknown'] ?? 0) + 1
      }
    }
    const totalBytes = this.folderRecords.reduce((n, f) => n + (f.items?.length ?? 0) * 4096, 0)
    const folderInfos = this.folderRecords
      .filter((f) => (f.items?.length ?? 0) > 0)
      .map((f) => ({
        path: f.path,
        name: f.name,
        depth: f.depth,
        messageCount: f.items?.length ?? 0,
        mailCount: f.items?.length ?? 0
      }))
    return {
      format: 'unknown',
      folders: folderInfos,
      totalMessages: total,
      mailMessages: mail,
      skippedClasses: skipped,
      totalBytes,
      estimatedSeconds: estimateImportSeconds(mail, totalBytes)
    }
  }

  private readItems(record: FolderRecord): Array<{ uid: number; node: any }> {
    if (record.items) return record.items
    const items: Array<{ uid: number; node: any }> = []
    const folder = record.folder
    let index = 0
    try {
      folder.moveChildCursorTo?.(0)
    } catch {
      /* ignore */
    }
    for (;;) {
      let child: any
      try {
        child = folder.getNextChild?.()
      } catch {
        break
      }
      if (!child) break
      const nodeId = Number(child.descriptorNodeId ?? index)
      items.push({ uid: nodeId >= 0 ? nodeId : index, node: child })
      index += 1
      if (index > 500_000) break
    }
    record.items = items
    for (const item of items) this.byUid.set(item.uid, { folder: record, node: item.node })
    return items
  }

  async folders(): Promise<PstFolderInfo[]> {
    return this.folderRecords
      .filter((f) => (f.items?.length ?? 0) > 0)
      .map((f) => ({
        path: f.path,
        name: f.name,
        depth: f.depth,
        messageCount: f.items?.length ?? 0,
        mailCount: f.items?.length ?? 0
      }))
  }

  async listMessages(folderPath: string, offset: number, limit: number): Promise<PstItemSummary[]> {
    const record = this.folderRecords.find((f) => f.path === folderPath)
    if (!record) return []
    const items = this.readItems(record).slice(offset, offset + limit)
    const out: PstItemSummary[] = []
    for (const item of items) {
      const mapped = this.mapItem(item.node, item.uid, record.path)
      if (!mapped) continue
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

  private mapItem(node: any, uid: number, folderPath: string): ReturnType<typeof mapPstMessage> | null {
    try {
      const raw = this.toRaw(node, uid, folderPath)
      return mapPstMessage(raw)
    } catch {
      return null
    }
  }

  private toRaw(node: any, uid: number, folderPath: string): RawPstItem {
    const attachments: RawPstItem['attachments'] = []
    const count = Number(node.numberOfAttachments ?? 0)
    for (let i = 0; i < count; i++) {
      try {
        const attachment = node.getAttachment(i)
        if (!attachment) continue
        const embedded = attachment.embeddedPSTMessage
        attachments.push({
          filename: String(attachment.longFilename ?? attachment.filename ?? `attachment-${i}`),
          mimeType: String(attachment.mimeTag ?? 'application/octet-stream'),
          size: Number(attachment.filesize ?? 0),
          content: readStream(attachment),
          embedded: Boolean(embedded)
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
    const entry = this.byUid.get(uid)
    if (!entry) throw new Error(`Item ${uid} not found`)
    const mapped = this.mapItem(entry.node, uid, entry.folder.path)
    if (!mapped) throw new Error(`Item ${uid} could not be read`)
    const raw = this.toRaw(entry.node, uid, entry.folder.path)
    const attachments: RemoteAttachment[] = (raw.attachments ?? []).map((a) => ({
      filename: a.filename,
      mimeType: a.mimeType ?? 'application/octet-stream',
      size: a.size,
      content: a.content ?? new Uint8Array(),
      embeddedMessage: a.embedded
    }))
    return { ...mapped.message, attachments }
  }

  async close(): Promise<void> {
    try {
      this.pst?.close?.()
    } catch {
      /* ignore */
    }
    this.pst = null
    this.folderRecords = []
    this.byUid.clear()
  }
}
