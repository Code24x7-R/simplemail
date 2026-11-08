import type { MailAddress } from '../types'

const ENCODED_WORD = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g

function decodeBase64(value: string): string {
  try {
    return atob(value.replace(/\s+/g, ''))
  } catch {
    return value
  }
}

function decodeQuotedPrintable(value: string): string {
  try {
    return decodeURIComponent(
      value.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, '%$1')
    )
  } catch {
    return value
  }
}

function bytesToUtf8(binary: string): string {
  try {
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch {
    return binary
  }
}

/** Decodes RFC 2047 encoded words (best effort, UTF-8 and latin1). */
export function decodeMimeWords(input: string): string {
  if (!input || !input.includes('=?')) return input
  return input.replace(ENCODED_WORD, (_m, charset: string, enc: string, text: string) => {
    const bytes = enc.toLowerCase() === 'b' ? decodeBase64(text) : decodeQuotedPrintable(text)
    const cs = charset.toLowerCase().replace('*', '')
    if (cs === 'utf-8' || cs === 'utf8') return bytesToUtf8(bytes)
    if (cs === 'iso-8859-1' || cs === 'latin1' || cs === 'windows-1252') {
      try {
        return new TextDecoder('windows-1252').decode(
          Uint8Array.from(bytes, (c) => c.charCodeAt(0))
        )
      } catch {
        return bytes
      }
    }
    return bytesToUtf8(bytes)
  })
}

function splitOutsideQuotes(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  let depth = 0
  for (const ch of value) {
    if (ch === '"' && depth === 0) inQuotes = !inQuotes
    if (ch === '<' && !inQuotes) depth += 1
    if (ch === '>' && !inQuotes) depth = Math.max(0, depth - 1)
    if (ch === ',' && !inQuotes && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) parts.push(current)
  return parts
}

const EMAIL_RE = /[^\s<>()",;:]+@[^\s<>()",;:]+\.[^\s<>()",;:]+/

export function isValidAddress(address: string): boolean {
  if (!address || address.length > 320) return false
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return false
  return !/[\r\n]/.test(address)
}

/** Parses a raw address header value into normalized addresses. */
export function parseAddressList(value: string | string[] | undefined | null): MailAddress[] {
  if (!value) return []
  const raw = Array.isArray(value) ? value.join(', ') : value
  const out: MailAddress[] = []
  for (const part of splitOutsideQuotes(raw)) {
    let text = decodeMimeWords(part.trim())
    if (!text) continue
    // Strip group wrappers: "Friends: a@b, c@d;" is split by commas already.
    text = text.replace(/^[^:<>]*:\s*/, '').replace(/;$/, '').trim()
    if (!text) continue
    const angle = text.match(/^(.*)<([^>]+)>\s*$/)
    if (angle) {
      const address = angle[2].trim()
      if (!isValidAddress(address)) continue
      let name = angle[1].trim().replace(/^["']|["']$/g, '').trim()
      if (name.toLowerCase() === address.toLowerCase()) name = ''
      out.push(name ? { name, address } : { address })
      continue
    }
    const match = text.match(EMAIL_RE)
    if (!match) continue
    const address = match[0].trim()
    if (!isValidAddress(address)) continue
    const name = text.replace(address, '').replace(/[<>"']/g, '').trim()
    out.push(name ? { name, address } : { address })
  }
  return dedupeAddresses(out)
}

export function dedupeAddresses(list: MailAddress[]): MailAddress[] {
  const seen = new Set<string>()
  const out: MailAddress[] = []
  for (const item of list) {
    const key = item.address.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

export function formatAddress(address: MailAddress): string {
  return address.name ? `${address.name} <${address.address}>` : address.address
}

export function addressesToText(list: MailAddress[]): string {
  return list.map(formatAddress).join(', ')
}

export function emailDomain(address: string): string {
  const at = address.lastIndexOf('@')
  return at < 0 ? '' : address.slice(at + 1).toLowerCase()
}

/** Builds a Reply-To style list from recipients. */
export function addressesFromRawHeaders(value: string | string[] | undefined): MailAddress[] {
  return parseAddressList(value)
}
