import { protocol } from 'electron'
import { Buffer } from 'node:buffer'
import type { Logger } from '@shared/types'
import type { InlineImageCache } from './inline-cache'
import type { GuardedHttpClient } from '../net/http-client'

/**
 * simplemail-img: the only network-capable resource the message viewer can
 * load. cid: images come from the bounded inline cache; remote images are
 * fetched through the SSRF guard with no cookies or referrer (HTML-05/06/07).
 */
export function registerImageProtocol(
  cache: InlineImageCache,
  http: GuardedHttpClient,
  logger: Logger
): void {
  protocol.handle('simplemail-img', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'cid') {
        const key = decodeURIComponent(url.pathname.replace(/^\//, ''))
        const entry = cache.get(key)
        if (!entry) return new Response('Not found', { status: 404 })
        return new Response(entry.bytes as unknown as BodyInit, {
          headers: {
            'content-type': entry.contentType,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff'
          }
        })
      }
      if (url.hostname === 'remote') {
        const encoded = url.pathname.replace(/^\//, '')
        const target = Buffer.from(encoded, 'base64url').toString('utf8')
        const image = await http.fetchImage(target)
        return new Response(image.bytes as unknown as BodyInit, {
          headers: {
            'content-type': image.contentType,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff'
          }
        })
      }
      return new Response('Bad request', { status: 400 })
    } catch (err) {
      logger.warn('image request blocked', { reason: err instanceof Error ? err.message : 'unknown' })
      return new Response('Blocked', { status: 403 })
    }
  })
}
