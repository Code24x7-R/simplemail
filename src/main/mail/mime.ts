import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser'
import type { MailAddress, MessageFlags, RemoteAttachment, RemoteHeader, RemoteMessage } from '@shared/types'
import { dedupeAddresses } from '@shared/mail/addresses'
import { assessAttachment, classifyAttachment } from '@shared/mail/attachments'
import type { HeaderMap } from '@shared/mail/headers'

function headerToString(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(headerToString).join(', ')
  if (typeof value === 'object') {
    const v = value as { text?: string; value?: unknown; html?: string }
    if (typeof v.text === 'string') return v.text
    if (typeof v.value === 'string') return v.value
    if (Array.isArray(v.value)) return v.value.map(headerToString).join(', ')
  }
  return String(value)
}

export function headersToMap(headers: ParsedMail['headers'] | undefined): HeaderMap {
  const out: HeaderMap = {}
  if (!headers) return out
  for (const [key, value] of headers) {
    const name = key.toLowerCase()
    const list = Array.isArray(value) ? value : [value]
    out[name] = list.map(headerToString).filter(Boolean)
  }
  return out
}

function addressList(value: AddressObject | AddressObject[] | undefined): MailAddress[] {
  if (!value) return []
  const list = Array.isArray(value) ? value : [value]
  const out: MailAddress[] = []
  for (const group of list) {
    for (const entry of group.value ?? []) {
      if ('group' in entry && entry.group) continue
      const address = (entry as { address?: string }).address
      if (!address) continue
      const name = (entry as { name?: string }).name
      out.push(name ? { name, address } : { address })
    }
  }
  return dedupeAddresses(out)
}

export const DEFAULT_FLAGS: MessageFlags = {
  seen: false,
  flagged: false,
  answered: false,
  deleted: false,
  draft: false,
  junk: false,
  notJunk: false
}

function htmlOf(value: ParsedMail['html']): string | undefined {
  if (!value) return undefined
  if (typeof value === 'string') return value
  return String(value)
}

export function snippetOf(text: string | undefined, html: string | undefined): string {
  const source = text ?? html?.replace(/<[^>]+>/g, ' ')
  if (!source) return ''
  return source.replace(/\s+/g, ' ').trim().slice(0, 180)
}

let fileTypePromise: Promise<typeof import('file-type')> | null = null
async function sniff(buffer: Uint8Array): Promise<string | undefined> {
  try {
    fileTypePromise ??= import('file-type')
    const { fileTypeFromBuffer } = await fileTypePromise
    const result = await fileTypeFromBuffer(buffer.subarray(0, 8192))
    return result?.mime
  } catch {
    return undefined
  }
}

export interface ParseOptions {
  uid: number
  flags?: MessageFlags
  folderPath?: string
}

/**
 * Maps a raw RFC 822 message to the internal model. Attachments are sniffed
 * from magic bytes and compared to the declared type (MAIL-08).
 */
export async function parseRawMessage(raw: Buffer, options: ParseOptions): Promise<RemoteMessage> {
  const parsed = await simpleParser(raw, { skipHtmlToText: false, skipTextToHtml: false })
  const headers = headersToMap(parsed.headers)
  const html = htmlOf(parsed.html)
  const text = parsed.text ?? undefined
  const attachments: RemoteAttachment[] = []
  for (const attachment of parsed.attachments ?? []) {
    const content = attachment.content ?? Buffer.alloc(0)
    const declared = attachment.contentType ?? 'application/octet-stream'
    const sniffed = await sniff(content)
    const filename = attachment.filename ?? `attachment-${attachments.length + 1}`
    const assessment = assessAttachment(filename, declared, sniffed)
    const mimeType = sniffed ?? declared
    const embeddedMessage = declared === 'message/rfc822'
    const disposition =
      attachment.contentDisposition === 'inline' || attachment.contentDisposition === 'attachment'
        ? attachment.contentDisposition
        : 'unknown'
    const related = Boolean(attachment.related)
    const size = content.length || attachment.size || 0
    attachments.push({
      filename,
      mimeType,
      declaredMimeType: declared,
      size,
      contentId: attachment.cid ?? undefined,
      content: new Uint8Array(content),
      embeddedMessage,
      warning: assessment.warning,
      disposition,
      related,
      kind: classifyAttachment({
        filename,
        mimeType,
        size,
        contentId: attachment.cid ?? undefined,
        disposition,
        related,
        embeddedMessage
      })
    })
  }

  const references = typeof parsed.references === 'string'
    ? parsed.references.split(/\s+/).filter(Boolean)
    : parsed.references ?? []

  return {
    uid: options.uid,
    messageId: parsed.messageId?.replace(/^<|>$/g, '') ?? '',
    subject: parsed.subject ?? '',
    from: addressList(parsed.from),
    to: addressList(parsed.to),
    cc: addressList(parsed.cc),
    date: parsed.date ? parsed.date.getTime() : 0,
    size: raw.length,
    flags: options.flags ?? DEFAULT_FLAGS,
    hasAttachments: attachments.some((a) => a.kind === 'attachment'),
    snippet: snippetOf(text, html),
    inReplyTo: parsed.inReplyTo,
    references,
    headers,
    html,
    text,
    attachments
  }
}

export function headerFromParsed(parsed: RemoteMessage): RemoteHeader {
  const { html: _html, text: _text, attachments: _attachments, ...header } = parsed
  void _html
  void _text
  void _attachments
  return header
}

export interface ComposeInput {
  from: string
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text: string
  html?: string
  inReplyTo?: string
  references?: string[]
  headers?: Record<string, string>
  attachments?: Array<{ filename: string; content: Uint8Array; contentType: string }>
  /** Drafts keep the Bcc header so reopening them restores blind recipients. */
  keepBcc?: boolean
}

/**
 * Builds a raw MIME message. Used for SMTP sending and for the Sent-folder
 * APPEND copy (MAIL-06). Imported lazily so the renderer bundle stays clean.
 */
export async function composeRawMessage(input: ComposeInput): Promise<Buffer> {
  const { default: MailComposer } = await import('nodemailer/lib/mail-composer/index.js')
  const composer = new (MailComposer as unknown as new (mail: unknown) => {
    compile(): { build(cb: (err: Error | null, message: Buffer) => void): void }
  })({
    from: input.from,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    text: input.text,
    html: input.html,
    inReplyTo: input.inReplyTo,
    references: input.references,
    headers: input.headers,
    attachments: input.attachments?.map((a) => ({
      filename: a.filename,
      content: Buffer.from(a.content),
      contentType: a.contentType
    }))
  })
  const compiled = await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((err, message) => {
      if (err) reject(err)
      else resolve(message)
    })
  })
  if (!input.keepBcc || !input.bcc?.length) return compiled
  // Nodemailer strips Bcc from generated MIME (so SMTP cannot leak blind
  // recipients). A saved draft needs it back for editing.
  const value = input.bcc
    .map((address) => address.replace(/[\r\n]/g, '').trim())
    .filter(Boolean)
    .join(', ')
  if (!value) return compiled
  return Buffer.concat([Buffer.from(`Bcc: ${value}\r\n`, 'utf8'), compiled])
}

export interface DispositionNotificationInput {
  from: string
  to: string
  subject: string
  originalMessageId: string
  originalSubject: string
  originalDate: number
}

function headerSafe(value: string): string {
  return String(value).replace(/[\r\n]+/g, ' ').slice(0, 900)
}

/**
 * Builds an RFC 8098 message/disposition-notification report. Kept separate
 * from MailComposer because report-type=multipart/report is not a standard
 * MailComposer option.
 */
export function composeDispositionNotification(input: DispositionNotificationInput): Buffer {
  const boundary = `simplemail-${stableNotificationId(input.originalMessageId)}`
  const messageId = `<${stableNotificationId(`${input.originalMessageId}:${input.to}`)}@simplemail.local>`
  const original = input.originalMessageId
    ? `<${input.originalMessageId.replace(/^<|>$/g, '')}>`
    : ''
  const lines = [
    `From: ${headerSafe(input.from)}`,
    `To: ${headerSafe(input.to)}`,
    `Subject: ${headerSafe(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'Auto-Submitted: auto-replied',
    'X-SimpleMail-Read-Receipt: 1',
    ...(original ? [`In-Reply-To: ${original}`, `References: ${original}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/report; report-type=disposition-notification; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    `A read receipt was sent for "${headerSafe(input.originalSubject)}"`,
    `(received ${new Date(input.originalDate || Date.now()).toUTCString()}).`,
    '',
    `--${boundary}`,
    'Content-Type: message/disposition-notification',
    '',
    'Reporting-UA: SimpleMail',
    `Final-Recipient: rfc822; ${headerSafe(input.to)}`,
    `Original-Message-ID: ${original || 'unknown'}`,
    'Disposition: manual-action/MDN-sent-manually; displayed',
    '',
    `--${boundary}--`,
    ''
  ]
  return Buffer.from(lines.join('\r\n'), 'utf8')
}

function stableNotificationId(value: string): string {
  let hash = 0
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Parses a raw header block into a lowercase header map. */
export function parseHeaderBlock(buffer: Buffer | Uint8Array): HeaderMap {
  const text = Buffer.from(buffer).toString('utf8')
  const out: HeaderMap = {}
  let current: string | null = null
  for (const line of text.split(/\r?\n/)) {
    if (!line) break
    if (/^[\t ]/.test(line) && current) {
      const values = out[current]
      values[values.length - 1] += ` ${line.trim()}`
      continue
    }
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const name = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    ;(out[name] ??= []).push(value)
    current = name
  }
  return out
}

export interface BodyNode {
  type?: string
  disposition?: string
  dispositionParameters?: { filename?: string }
  parameters?: { name?: string }
  childNodes?: BodyNode[]
}

export function structureHasAttachments(node: BodyNode | undefined): boolean {
  if (!node) return false
  if (Array.isArray(node.childNodes) && node.childNodes.some((c) => structureHasAttachments(c))) return true
  const type = (node.type ?? '').toLowerCase()
  if (type.startsWith('text/')) return false
  if (type.startsWith('multipart/')) return false
  const filename = node.dispositionParameters?.filename ?? node.parameters?.name
  return node.disposition === 'attachment' || Boolean(filename) || type === 'message/rfc822'
}
