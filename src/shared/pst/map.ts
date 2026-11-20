import type { MailAddress, MessageFlags, PstMessage, RemoteAttachment } from '../types'
import { parseAddressList, isValidAddress, decodeMimeWords } from '../mail/addresses'
import { classifyAttachment } from '../mail/attachments'
import { headerValue, type HeaderMap } from '../mail/headers'

export interface RawPstRecipient {
  name?: string
  address?: string
  type?: 'to' | 'cc' | 'bcc'
  addressType?: string
}

export interface RawPstAttachment {
  filename: string
  mimeType?: string
  size: number
  contentId?: string
  embedded?: boolean
  content?: Uint8Array
  disposition?: 'inline' | 'attachment' | 'unknown'
  related?: boolean
  hiddenInHtml?: boolean
}

export interface RawPstItem {
  index: number
  folderPath: string
  messageClass: string
  subject?: string
  transportHeaders?: HeaderMap | string
  senderName?: string
  senderEmail?: string
  senderAddressType?: string
  recipients?: RawPstRecipient[]
  submittedAt?: number
  deliveredAt?: number
  bodyHtml?: string
  bodyText?: string
  bodyRtf?: string
  attachments?: RawPstAttachment[]
  read?: boolean
  flagged?: boolean
  importance?: number
  size?: number
}

// Outlook's normal mail classes, plus legacy Exchange classes and meeting
// requests/responses that live in Inbox/Sent folders. REPORT.* receipts and
// NDRs remain separate report items.
export const MAIL_CLASSES =
  /^(IPM\.Note|IPM\.Microsoft Mail\.Note|IPM\.Mail|IPM\.Schedule\.Meeting)(\.|$)/i

export function isMailMessageClass(messageClass: string): boolean {
  return MAIL_CLASSES.test(messageClass.trim())
}

export function normalizeTransportHeaders(input: HeaderMap | string | undefined): HeaderMap {
  if (!input) return {}
  if (typeof input !== 'string') return input
  const out: HeaderMap = {}
  let current: string | null = null
  for (const line of input.split(/\r?\n/)) {
    if (/^\s/.test(line) && current) {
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

/** FNV-1a 32-bit hex; deterministic across runs and platforms. */
export function stableHash(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Best-effort RTF -> plain text for RTF-only bodies (PST-06). */
export function rtfToText(rtf: string): string {
  let out = ''
  let i = 0
  let skipGroup = 0
  const stack: number[] = []
  const ignorable = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'themedata', 'datastore', 'latentstyles'])
  while (i < rtf.length) {
    const ch = rtf[i]
    if (ch === '{') {
      stack.push(skipGroup)
      i += 1
      // Detect destinations that must be skipped entirely.
      const dest = rtf.slice(i, i + 12).match(/^\\([a-z]+)/i)
      if (dest && ignorable.has(dest[1].toLowerCase())) skipGroup += 1
      continue
    }
    if (ch === '}') {
      skipGroup = stack.pop() ?? 0
      i += 1
      continue
    }
    if (ch === '\\') {
      const rest = rtf.slice(i + 1)
      const word = rest.match(/^([a-zA-Z]+)(-?\d+)? ?/)
      if (word) {
        const name = word[1].toLowerCase()
        if (skipGroup === 0) {
          if (name === 'par' || name === 'line') out += '\n'
          else if (name === 'tab') out += '\t'
          else if (name === 'u' && word[2]) {
            let code = Number(word[2])
            if (code < 0) code += 65536
            out += String.fromCharCode(code)
            i += 1 + word[0].length
            // RTF emits a fallback char after \uN; skip it when it is a plain char.
            if (rtf[i] === '?') i += 1
            continue
          }
        }
        i += 1 + word[0].length
        continue
      }
      const hex = rest.match(/^'([0-9a-fA-F]{2})/)
      if (hex) {
        if (skipGroup === 0) {
          try {
            out += new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(hex[1], 16)]))
          } catch {
            /* ignore */
          }
        }
        i += 1 + hex[0].length
        continue
      }
      if (skipGroup === 0 && /^\\[*\\{}]/.test(rest)) out += rest[0]
      i += 2
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (skipGroup === 0) out += ch
    i += 1
  }
  return out.replace(/\n{3,}/g, '\n\n').trim()
}

export interface MappedMessage {
  message: PstMessage
  flags: MessageFlags
  bodySource: 'html' | 'text' | 'rtf'
  unresolvedAddresses: boolean
  synthesizedMessageId: boolean
  dedupeKey: string
}

export function mapPstMessage(raw: RawPstItem): MappedMessage {
  const headers = normalizeTransportHeaders(raw.transportHeaders)

  const subject = decodeMimeWords(
    headerValue(headers, 'subject') ?? raw.subject ?? '(no subject)'
  )
  const from = resolveSender(raw, headers)
  const recipients = resolveRecipients(raw, headers)
  const date = normalizeDate(raw, headers)

  const bodyHtml = raw.bodyHtml?.trim()
  const bodyText = raw.bodyText?.trim()
  const bodyRtf = raw.bodyRtf?.trim()
  let bodySource: 'html' | 'text' | 'rtf' = 'text'
  let html: string | undefined
  let text: string | undefined
  if (bodyHtml) {
    html = bodyHtml
    bodySource = 'html'
  } else if (bodyText) {
    text = bodyText
    bodySource = 'text'
  } else if (bodyRtf) {
    text = rtfToText(bodyRtf)
    bodySource = 'rtf'
  }

  const providedId = headerValue(headers, 'message-id')
  const synthesizedMessageId = !providedId
  const messageId =
    providedId?.replace(/^<|>$/g, '') ??
    `pst-${stableHash(`${raw.folderPath}|${raw.index}|${subject}|${date}`)}@simplemail.local`

  const attachments: RemoteAttachment[] = (raw.attachments ?? []).map((a) => {
    const filename = a.filename || 'attachment'
    const mimeType = a.mimeType || 'application/octet-stream'
    const related = a.related ?? Boolean(a.contentId)
    const disposition = a.disposition ?? 'unknown'
    return {
      filename,
      mimeType,
      size: a.size,
      contentId: a.contentId,
      content: a.content ?? new Uint8Array(),
      embeddedMessage: a.embedded,
      disposition,
      related,
      kind: classifyAttachment({
        filename,
        mimeType,
        size: a.size,
        contentId: a.contentId,
        disposition,
        related,
        embeddedMessage: a.embedded,
        hiddenInHtml: a.hiddenInHtml
      })
    }
  })

  const size =
    raw.size ??
    new TextEncoder().encode(`${html ?? ''}${text ?? ''}`).length +
      attachments.reduce((n, a) => n + a.size, 0)

  const flags: MessageFlags = {
    seen: Boolean(raw.read),
    flagged: Boolean(raw.flagged),
    answered: false,
    deleted: false,
    draft: false,
    junk: false,
    notJunk: false
  }

  const to = recipients.to.length ? recipients.to : [{ address: 'undisclosed-recipients:;' }]

  const message: PstMessage = {
    uid: raw.index,
    subject,
    from,
    to,
    date,
    size,
    flags,
    hasAttachments: attachments.some((a) => a.kind === 'attachment'),
    snippet: (text ?? html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180),
    messageClass: raw.messageClass,
    folderPath: raw.folderPath,
    messageId,
    html,
    text,
    attachments,
    headers
  }

  const exchangeSender =
    raw.senderAddressType?.toUpperCase() === 'EX' || Boolean(raw.senderEmail?.startsWith('/O='))
  return {
    message,
    flags,
    bodySource,
    unresolvedAddresses:
      recipients.unresolved || exchangeSender || !from.length || from.some((a) => !isValidAddress(a.address)),
    synthesizedMessageId,
    dedupeKey: stableHash(`${messageId}|${date}|${size}`)
  }
}

function resolveSender(raw: RawPstItem, headers: HeaderMap): MailAddress[] {
  const headerFrom = parseAddressList(headerValue(headers, 'from'))
  if (headerFrom.length) return headerFrom
  const smtp =
    raw.senderAddressType?.toUpperCase() === 'SMTP' && raw.senderEmail && isValidAddress(raw.senderEmail)
      ? raw.senderEmail
      : raw.senderEmail && isValidAddress(raw.senderEmail)
        ? raw.senderEmail
        : undefined
  if (smtp) return [{ address: smtp, ...(raw.senderName ? { name: raw.senderName } : {}) }]
  // Exchange DN / unresolved: keep display name, flag the address.
  const fallback = raw.senderEmail?.trim() || raw.senderName?.trim() || 'unknown@invalid'
  return [{ address: fallback.includes('@') ? fallback : `${stableHash(fallback)}@exchange.invalid`, ...(raw.senderName ? { name: raw.senderName } : {}) }]
}

function resolveRecipients(
  raw: RawPstItem,
  headers: HeaderMap
): { to: MailAddress[]; cc: MailAddress[]; bcc: MailAddress[]; unresolved: boolean } {
  let unresolved = false
  const to = parseAddressList(headerValue(headers, 'to'))
  const cc = parseAddressList(headerValue(headers, 'cc'))
  const bcc = parseAddressList(headerValue(headers, 'bcc'))
  if (to.length || cc.length || bcc.length) return { to, cc, bcc, unresolved }

  const result = { to: [] as MailAddress[], cc: [] as MailAddress[], bcc: [] as MailAddress[], unresolved: false }
  for (const r of raw.recipients ?? []) {
    const address = r.address && isValidAddress(r.address) ? r.address : undefined
    if (!address) {
      unresolved = true
      continue
    }
    const entry: MailAddress = { address, ...(r.name ? { name: r.name } : {}) }
    if (r.type === 'cc') result.cc.push(entry)
    else if (r.type === 'bcc') result.bcc.push(entry)
    else result.to.push(entry)
  }
  result.unresolved = unresolved
  return result
}

function normalizeDate(raw: RawPstItem, headers: HeaderMap): number {
  const headerDate = headerValue(headers, 'date')
  if (headerDate) {
    const parsed = Date.parse(headerDate)
    if (Number.isFinite(parsed)) return parsed
  }
  const candidates = [raw.submittedAt, raw.deliveredAt].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v)
  )
  if (candidates.length) return Math.min(...candidates)
  return 0
}
