import createDOMPurify from 'dompurify'
import type { HtmlSanitizer, SanitizerConfig } from '../types'
import { buildAllowedAttributeList } from './sanitize'

type WindowLike = Parameters<typeof createDOMPurify>[0]

/**
 * Adapters for the injected HtmlSanitizer. The renderer passes the browser
 * window object, the main process passes a jsdom one. The configuration comes from the shared
 * policy, so both passes behave identically (HTML-01 / HTML-10).
 */
export function createDomPurifySanitizer(windowLike: WindowLike): HtmlSanitizer {
  const purify = createDOMPurify(windowLike as never)
  return {
    sanitize(html: string, config: SanitizerConfig): string {
      const result = purify.sanitize(html, {
        ALLOWED_TAGS: config.allowedTags,
        ALLOWED_ATTR: buildAllowedAttributeList(),
        FORBID_TAGS: config.forbiddenTags,
        FORBID_ATTR: config.forbiddenAttributes,
        ALLOW_DATA_ATTR: config.allowDataAttributes,
        // Allow the app's own image protocol; data: images are handled by DOMPurify's
        // built-in data-URI rules for <img> only.
        ALLOWED_URI_REGEXP:
          /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|simplemail-img):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
        KEEP_CONTENT: true,
        SANITIZE_DOM: true,
        RETURN_TRUSTED_TYPE: false
      })
      return typeof result === 'string' ? result : String(result)
    }
  }
}
