/**
 * Network guard for unsubscribe requests and remote images (SORT-13, HTML-05).
 * Pure with an injectable resolver so SSRF checks are testable without DNS.
 */

export interface DnsResolver {
  lookup(hostname: string): Promise<Array<{ address: string; family: number }>>
}

export interface GuardResult {
  allowed: boolean
  reason?: string
  hostname?: string
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data'
])

export function parseIPv4(ip: string): number[] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null
  return nums
}

export function isBlockedIp(ip: string): boolean {
  const v4 = parseIPv4(ip)
  if (v4) {
    const [a, b] = v4
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
    if (a >= 224) return true // multicast/reserved
    return false
  }
  const lower = ip.toLowerCase().split('%')[0]
  if (lower === '::1' || lower === '::') return true
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7)
    return isBlockedIp(mapped)
  }
  return false
}

export async function checkUnsubscribeUrl(raw: string, resolver: DnsResolver): Promise<GuardResult> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { allowed: false, reason: 'invalid URL' }
  }
  if (url.protocol !== 'https:') return { allowed: false, reason: 'HTTPS required', hostname: url.hostname }
  if (url.username || url.password) return { allowed: false, reason: 'credentials in URL', hostname: url.hostname }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { allowed: false, reason: 'private hostname', hostname }
  }
  if (isBlockedIp(hostname)) return { allowed: false, reason: 'private address', hostname }
  if (parseIPv4(hostname)) return { allowed: true, hostname }

  let addresses: Array<{ address: string; family: number }>
  try {
    addresses = await resolver.lookup(hostname)
  } catch {
    return { allowed: false, reason: 'DNS lookup failed', hostname }
  }
  if (!addresses.length) return { allowed: false, reason: 'no DNS records', hostname }
  if (addresses.some((a) => isBlockedIp(a.address))) {
    return { allowed: false, reason: 'resolves to a private address', hostname }
  }
  return { allowed: true, hostname }
}

export interface ParsedMailto {
  to: string[]
  subject?: string
  body?: string
}

export function parseMailtoUnsubscribe(raw: string): ParsedMailto | null {
  if (!/^mailto:/i.test(raw)) return null
  const withoutScheme = raw.slice(7)
  const [recipients, query = ''] = withoutScheme.split('?')
  if (!recipients) return null
  const to: string[] = []
  for (const piece of recipients.split(',')) {
    let address: string
    try {
      address = decodeURIComponent(piece.trim())
    } catch {
      address = piece.trim()
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) to.push(address)
  }
  if (!to.length) return null
  const params = new URLSearchParams(query)
  const subject = params.get('subject') ?? undefined
  const body = params.get('body') ?? undefined
  return { to, subject, body }
}
