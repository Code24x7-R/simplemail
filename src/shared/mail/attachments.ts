export type AttachmentKind = 'attachment' | 'inline'

export interface AttachmentClassifyInput {
  filename: string
  mimeType: string
  size: number
  contentId?: string
  disposition?: 'inline' | 'attachment' | 'unknown'
  related?: boolean
  embeddedMessage?: boolean
  hiddenInHtml?: boolean
}

const INLINE_SIZE_LIMIT = 512 * 1024
const TINY_IMAGE_LIMIT = 16 * 1024
const STYLING_IMAGE_NAME = /(^|[-_. ])(logo|signature|spacer|pixel|transparent|icon|banner|background|divider|social|facebook|twitter|linkedin|instagram)([-_. ]|$)/i
const OUTLOOK_INLINE_NAME = /^image\d{1,4}\.(png|gif|jpe?g|webp)$/i

function looksLikeStylingImage(filename: string): boolean {
  return STYLING_IMAGE_NAME.test(filename) || OUTLOOK_INLINE_NAME.test(filename)
}

/**
 * Separates document attachments from images used only to style the HTML body.
 * Conservative: an image explicitly marked as an attachment always stays a
 * document, and large cid images (pasted photos) remain visible attachments.
 */
export function classifyAttachment(input: AttachmentClassifyInput): AttachmentKind {
  if (input.embeddedMessage) return 'attachment'
  const mime = (input.mimeType || '').toLowerCase()
  if (!mime.startsWith('image/')) return 'attachment'
  if (input.disposition === 'attachment') return 'attachment'

  const stylingName = looksLikeStylingImage(input.filename)
  const markedInline =
    Boolean(input.contentId) ||
    input.related === true ||
    input.disposition === 'inline' ||
    input.hiddenInHtml === true

  if (markedInline && input.size <= INLINE_SIZE_LIMIT) return 'inline'
  if (markedInline && stylingName) return 'inline'
  if (input.size <= TINY_IMAGE_LIMIT) return 'inline'
  if (stylingName) return 'inline'
  return 'attachment'
}

export interface AttachmentLike {
  filename: string
  mimeType: string
  size: number
  contentId?: string
  disposition?: 'inline' | 'attachment' | 'unknown'
  related?: boolean
  embeddedMessage?: boolean
  kind?: AttachmentKind
}

/** Group attachments for the reading pane; falls back to the heuristic for older cached rows. */
export function partitionAttachments<T extends AttachmentLike>(
  attachments: T[]
): { documents: T[]; inline: T[] } {
  const documents: T[] = []
  const inline: T[] = []
  for (const attachment of attachments) {
    const kind =
      attachment.kind ??
      classifyAttachment({
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        size: attachment.size,
        contentId: attachment.contentId,
        disposition: attachment.disposition,
        related: attachment.related,
        embeddedMessage: attachment.embeddedMessage
      })
    if (kind === 'inline') inline.push(attachment)
    else documents.push(attachment)
  }
  return { documents, inline }
}

export interface AttachmentAssessment {
  warning?: string
  mismatch: boolean
  executable: boolean
}

const EXECUTABLE_MIME = new Set([
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-sh',
  'application/x-mach-binary',
  'application/vnd.microsoft.portable-executable',
  'application/x-elf',
  'application/java-archive',
  'application/x-msi'
])

const EXECUTABLE_EXT = /\.(exe|com|scr|pif|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msi|msp|hta|cpl|jar|lnk|reg|dll|sys)$/i

export function isExecutableAttachment(filename: string, mimeType: string | undefined): boolean {
  return EXECUTABLE_MIME.has((mimeType ?? '').toLowerCase()) || EXECUTABLE_EXT.test(filename)
}

function family(mime: string | undefined): string {
  if (!mime) return 'unknown'
  const m = mime.toLowerCase().split(';')[0].trim()
  if (m === 'image/jpg') return 'image/jpeg'
  if (m.includes('zip') || m.includes('compressed') || m.includes('officedocument')) return 'archive-like'
  return m
}

/** Compares declared and sniffed MIME types; never opens the attachment (MAIL-08). */
export function assessAttachment(
  filename: string,
  declaredMime: string | undefined,
  sniffedMime?: string | undefined
): AttachmentAssessment {
  const executable = isExecutableAttachment(filename, sniffedMime ?? declaredMime)
  const mismatch =
    Boolean(declaredMime && sniffedMime) && family(declaredMime) !== family(sniffedMime)

  let warning: string | undefined
  if (executable) {
    warning =
      'This file can run code on your computer. It is never opened automatically; save it only if you trust the sender.'
  } else if (mismatch) {
    warning = `The file says it is ${declaredMime}, but its content looks like ${sniffedMime}. Treat it with care.`
  }
  return { warning, mismatch, executable }
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Sanitizes an attachment filename for saving via a dialog (SEC-05). */
export function sanitizeFilename(name: string, fallback = 'attachment'): string {
  let out = (name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/[.\s]+$/, '')
    .trim()
  if (!out || out === '.' || out === '..') out = fallback
  if (RESERVED.test(out)) out = `_${out}`
  if (out.length > 180) {
    const dot = out.lastIndexOf('.')
    const ext = dot > 0 ? out.slice(dot, dot + 12) : ''
    out = out.slice(0, 180 - ext.length) + ext
  }
  return out
}
