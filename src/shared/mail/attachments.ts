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
