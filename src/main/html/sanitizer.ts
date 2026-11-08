import { JSDOM } from 'jsdom'
import { createDomPurifySanitizer } from '@shared/html/purify-adapter'
import { sanitizeMessageHtml, textToHtml, type SanitizeOptions } from '@shared/html/sanitize'
import type { SanitizeResult } from '@shared/types'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
export const mainSanitizer = createDomPurifySanitizer(dom.window as never)

/** Main-process sanitization pass, run again before storage (HTML-02 step 4). */
export function sanitizeForStorage(
  html: string | undefined,
  text: string | undefined,
  options: Omit<SanitizeOptions, 'sanitizer'>
): SanitizeResult {
  const source = html?.trim() ? html : textToHtml(text ?? '')
  return sanitizeMessageHtml(source, { ...options, sanitizer: mainSanitizer })
}
