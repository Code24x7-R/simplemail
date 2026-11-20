export interface InlineAttachment {
  filename?: string
  contentId?: string
  mimeType: string
  content: Uint8Array
  size?: number
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/**
 * Replaces cid: image references with data URLs before sanitization.
 * Used for PST/archive HTML where attachment bytes are available locally.
 */
export function inlineCidImages(html: string, attachments: InlineAttachment[], maxBytes = 2 * 1024 * 1024): string {
  if (!html || !attachments.length) return html
  const byCid = new Map<string, InlineAttachment>()
  const byName = new Map<string, InlineAttachment>()
  for (const attachment of attachments) {
    if (!/^image\//i.test(attachment.mimeType)) continue
    if ((attachment.size ?? attachment.content.length) > maxBytes) continue
    const filename = (attachment.filename ?? '').toLowerCase()
    if (filename) {
      byName.set(filename, attachment)
      byName.set(filename.split('@')[0], attachment)
    }
    if (attachment.contentId) {
      const cid = attachment.contentId.replace(/^<|>$/g, '')
      byCid.set(cid, attachment)
      try {
        byCid.set(decodeURIComponent(cid), attachment)
      } catch {
        /* ignore malformed cid */
      }
    }
  }
  if (!byCid.size && !byName.size) return html
  return html.replace(/cid:([^"'\s)>]+)/gi, (match, rawCid: string) => {
    let decoded = rawCid
    try {
      decoded = decodeURIComponent(rawCid)
    } catch {
      /* ignore malformed cid */
    }
    const attachment =
      byCid.get(rawCid) ??
      byCid.get(rawCid.replace(/^<|>$/g, '')) ??
      byName.get(decoded.toLowerCase()) ??
      byName.get(decoded.split('@')[0].toLowerCase())
    if (!attachment) return match
    return `data:${attachment.mimeType};base64,${base64(attachment.content)}`
  })
}
