import { lookup } from 'node:dns/promises'
import type { DnsResolver } from '@shared/sort/network-guard'
import { checkUnsubscribeUrl } from '@shared/sort/network-guard'

export const dnsResolver: DnsResolver = {
  async lookup(hostname: string) {
    const results = await lookup(hostname, { all: true })
    return results.map((r) => ({ address: r.address, family: r.family }))
  }
}

const MAX_REDIRECTS = 3
const MAX_BODY_BYTES = 5 * 1024 * 1024
const USER_AGENT = 'SimpleMail/0.1 (+local desktop client)'

export class NetworkGuardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NetworkGuardError'
  }
}

export interface GuardedResponse {
  status: number
  headers: Record<string, string>
  body: Uint8Array
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.length
    if (total > maxBytes) {
      await reader.cancel()
      throw new NetworkGuardError('Response exceeded the size limit')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * HTTP client with the anti-SSRF guard (SORT-13, HTML-05): HTTPS only for
 * unsubscribe, no cookies/credentials/referrer, every redirect re-checked,
 * bounded size and time.
 */
export class GuardedHttpClient {
  constructor(private readonly resolver: DnsResolver = dnsResolver) {}

  private async guard(url: string): Promise<void> {
    const result = await checkUnsubscribeUrl(url, this.resolver)
    if (!result.allowed) throw new NetworkGuardError(`Blocked ${new URL(url).hostname}: ${result.reason}`)
  }

  async request(req: {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
    maxRedirects?: number
    maxBytes?: number
  }): Promise<GuardedResponse> {
    let current = req.url
    let method = req.method ?? 'GET'
    let body = req.body
    const maxRedirects = req.maxRedirects ?? MAX_REDIRECTS
    for (let hop = 0; hop <= maxRedirects; hop++) {
      await this.guard(current)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 10_000)
      try {
        const response = await fetch(current, {
          method,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          headers: {
            'user-agent': USER_AGENT,
            ...(method !== 'GET' && method !== 'HEAD'
              ? { 'content-type': 'application/x-www-form-urlencoded' }
              : {}),
            ...(req.headers ?? {})
          },
          redirect: 'manual',
          signal: controller.signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer'
        })
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location')
          if (!location) throw new NetworkGuardError('Redirect without a location')
          current = new URL(location, current).toString()
          if (response.status === 303) method = 'GET'
          if (method === 'GET') body = undefined
          continue
        }
        const headers: Record<string, string> = {}
        response.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v
        })
        const bytes = await readCapped(response, req.maxBytes ?? 1_000_000)
        return { status: response.status, headers, body: bytes }
      } finally {
        clearTimeout(timer)
      }
    }
    throw new NetworkGuardError('Too many redirects')
  }

  /** Fetches a remote image with strict limits and no cookies. */
  async fetchImage(url: string): Promise<{ contentType: string; bytes: Uint8Array }> {
    const response = await this.request({
      url,
      method: 'GET',
      timeoutMs: 10_000,
      maxBytes: MAX_BODY_BYTES,
      maxRedirects: 3
    })
    if (response.status !== 200) throw new NetworkGuardError(`Image request failed (${response.status})`)
    const contentType = response.headers['content-type'] ?? 'application/octet-stream'
    if (!/^image\//i.test(contentType)) throw new NetworkGuardError('Response is not an image')
    return { contentType, bytes: response.body }
  }
}
