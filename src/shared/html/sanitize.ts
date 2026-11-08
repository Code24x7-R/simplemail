import { load } from 'cheerio'
import type { HtmlSanitizer, SanitizeMetadata, SanitizeResult, SanitizerConfig } from '../types'
import {
  ALLOWED_ATTR,
  ALLOWED_DISPLAY_VALUES,
  ALLOWED_STYLE_PROPERTIES,
  ALLOWED_TAGS,
  DANGEROUS_STYLE_PATTERNS,
  FORBID_ATTR,
  FORBID_TAGS,
  MAX_DATA_IMAGE_BYTES,
  MAX_HTML_BYTES,
  MAX_STYLE_VALUE_LENGTH,
  SANITIZER_VERSION,
  VIEWER_CSP
} from './policy'

export interface SanitizeOptions {
  allowRemoteImages: boolean
  sanitizer: HtmlSanitizer
  /** Identifies the message so cid: images can be resolved by the protocol. */
  messageRef?: string
}

export function buildSanitizerConfig(): SanitizerConfig {
  const allowed = new Set<string>()
  for (const list of Object.values(ALLOWED_ATTR)) for (const a of list) allowed.add(a)
  return {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: ALLOWED_ATTR,
    forbiddenTags: [...FORBID_TAGS],
    forbiddenAttributes: [...FORBID_ATTR],
    allowDataAttributes: false
  }
}

export function buildAllowedAttributeList(): string[] {
  const allowed = new Set<string>()
  for (const list of Object.values(ALLOWED_ATTR)) for (const a of list) allowed.add(a)
  for (const a of FORBID_ATTR) allowed.delete(a)
  return [...allowed]
}

const DROP_SELECTOR = [
  'style', 'link', 'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'base', 'meta', 'svg', 'math', 'template', 'noscript', 'form', 'input', 'button',
  'select', 'option', 'textarea', 'video', 'audio', 'source', 'canvas', 'portal', 'dialog'
].join(',')

function decodeForSafety(value: string): string {
  // Strip control characters that can hide schemes from naive checks.
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
}

export function normalizeLink(raw: string): string | null {
  const href = decodeForSafety(raw)
  if (!href) return null
  const lower = href.toLowerCase()
  if (lower.startsWith('mailto:')) {
    const address = href.slice(7).trim()
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/.test(address) ? `mailto:${address}` : null
  }
  if (!/^https?:/i.test(href)) return null
  try {
    const url = new URL(href)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname || url.hostname.includes(' ')) return null
    return url.toString()
  } catch {
    return null
  }
}

function base64urlEncode(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i

export function rewriteImageSrc(
  raw: string,
  allowRemoteImages: boolean,
  messageRef?: string
): string | null {
  const src = decodeForSafety(raw)
  if (!src) return null
  const lower = src.toLowerCase()
  if (lower.startsWith('cid:')) {
    const cid = src.slice(4).replace(/^<|>$/g, '')
    if (!cid) return null
    const value = messageRef ? `${messageRef}|${cid}` : cid
    return `simplemail-img://cid/${encodeURIComponent(value)}`
  }
  if (lower.startsWith('data:')) {
    if (!SAFE_DATA_IMAGE.test(src)) return null
    return src.length <= MAX_DATA_IMAGE_BYTES ? src : null
  }
  if (lower.startsWith('simplemail-img:')) return src
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    if (!allowRemoteImages) return null
    try {
      const url = new URL(src)
      if (!url.hostname) return null
      return `simplemail-img://remote/${base64urlEncode(url.toString())}`
    } catch {
      return null
    }
  }
  return null
}

/** Filters an inline style attribute. Returns '' when nothing survives. */
export function filterInlineStyle(style: string): string {
  const out: string[] = []
  for (const rawDecl of style.split(';')) {
    const idx = rawDecl.indexOf(':')
    if (idx < 0) continue
    const prop = rawDecl.slice(0, idx).trim().toLowerCase()
    const value = rawDecl.slice(idx + 1).trim()
    if (!ALLOWED_STYLE_PROPERTIES.has(prop)) continue
    if (!value || value.length > MAX_STYLE_VALUE_LENGTH) continue
    const lower = value.toLowerCase().replace(/\s+/g, ' ')
    if (DANGEROUS_STYLE_PATTERNS.some((p) => lower.includes(p))) continue
    if (lower.includes('position')) continue
    if (/[<>\\]/.test(value)) continue
    if (prop === 'display' && !ALLOWED_DISPLAY_VALUES.has(lower)) continue
    out.push(`${prop}: ${value}`)
  }
  return out.join('; ')
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

const TEXT_URL_RE = /https?:\/\/[^\s<>"']+/gi
const TEXT_DOMAIN_RE = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})\b/gi

/** Detects anchor text that claims a different destination (SORT-08 signal). */
export function detectLinkMismatch(text: string, href: string): { text: string; href: string } | null {
  const hrefHost = hostOf(href)
  if (!hrefHost) return null
  const claimed = new Set<string>()
  for (const match of text.matchAll(TEXT_URL_RE)) {
    const host = hostOf(match[0])
    if (host) claimed.add(host)
  }
  for (const match of text.matchAll(TEXT_DOMAIN_RE)) {
    claimed.add(match[1].toLowerCase().replace(/^www\./, ''))
  }
  for (const domain of claimed) {
    if (domain === hrefHost) continue
    if (hrefHost.endsWith(`.${domain}`) || domain.endsWith(`.${hrefHost}`)) continue
    return { text: text.slice(0, 200), href }
  }
  return null
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Safe plain-text fallback with optional linkification (HTML-02 step 1). */
export function textToHtml(text: string, linkify = true): string {
  const escaped = escapeHtml(text)
  const withLinks = linkify
    ? escaped
        .replace(/(https?:\/\/[^\s<>"']+)/gi, (url) => {
          const clean = normalizeLink(url.replace(/&amp;/g, '&'))
          return clean ? `<a href="${escapeHtml(clean)}" rel="noopener noreferrer" target="_blank">${url}</a>` : url
        })
        .replace(
          /\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/gi,
          (address) => `<a href="mailto:${escapeHtml(address)}" rel="noopener noreferrer" target="_blank">${address}</a>`
        )
    : escaped
  return withLinks.replace(/\r?\n/g, '<br>')
}

/**
 * The single sanitization entry point (HTML-01).
 * Pure with respect to its inputs: the sanitizer implementation is injected.
 */
export function sanitizeMessageHtml(input: string, options: SanitizeOptions): SanitizeResult {
  const metadata: SanitizeMetadata = {
    linkMismatches: [],
    blockedImages: 0,
    rewrittenImages: 0,
    blockedLinks: 0,
    removedTags: []
  }

  let source = typeof input === 'string' ? input : ''
  if (source.length > MAX_HTML_BYTES) source = source.slice(0, MAX_HTML_BYTES)

  try {
    const $ = load(source, {}, false)

    $(DROP_SELECTOR).each((_, el) => {
      const name = (el as { tagName?: string }).tagName ?? 'unknown'
      if (!metadata.removedTags.includes(name)) metadata.removedTags.push(name)
    })
    $(DROP_SELECTOR).remove()

    $('[style]').each((_, el) => {
      const $el = $(el)
      const filtered = filterInlineStyle($el.attr('style') ?? '')
      if (filtered) $el.attr('style', filtered)
      else $el.removeAttr('style')
    })

    $('a[href]').each((_, el) => {
      const $el = $(el)
      const normalized = normalizeLink($el.attr('href') ?? '')
      if (!normalized) {
        $el.removeAttr('href')
        metadata.blockedLinks += 1
        return
      }
      $el.attr('href', normalized)
      $el.attr('rel', 'noopener noreferrer')
      $el.attr('target', '_blank')
      const mismatch = detectLinkMismatch($el.text(), normalized)
      if (mismatch) metadata.linkMismatches.push(mismatch)
    })
    // Anchors without an allowed href cannot navigate.
    $('a:not([href])').removeAttr('target').removeAttr('rel')

    $('img').each((_, el) => {
      const $el = $(el)
      $el.removeAttr('srcset')
      const rewritten = rewriteImageSrc($el.attr('src') ?? '', options.allowRemoteImages, options.messageRef)
      if (!rewritten) {
        $el.removeAttr('src')
        $el.attr('data-blocked-image', '1')
        metadata.blockedImages += 1
      } else {
        $el.attr('src', rewritten)
        metadata.rewrittenImages += 1
      }
    })

    // Strip inline event handlers and dangerous attributes before DOMPurify.
    $('*').each((_, el) => {
      const attribs = (el as { attribs?: Record<string, string> }).attribs ?? {}
      for (const name of Object.keys(attribs)) {
        const lower = name.toLowerCase()
        if (lower.startsWith('on') || FORBID_ATTR.includes(lower)) {
          $(el).removeAttr(name)
        }
      }
    })

    const cleaned = $.root().html() ?? ''
    const config = buildSanitizerConfig()
    const sanitized = options.sanitizer.sanitize(cleaned, config)

    return {
      html: sanitized,
      metadata,
      version: SANITIZER_VERSION
    }
  } catch {
    // HTML-11: malformed input degrades to escaped text, never throws.
    return {
      html: `<pre>${escapeHtml(source.slice(0, 60000))}</pre>`,
      metadata,
      version: SANITIZER_VERSION
    }
  }
}

export interface ViewerDocumentOptions {
  dark?: boolean
  allowRemoteImages?: boolean
}

/** Wraps sanitized markup in the sandboxed viewer document with a CSP (HTML-06). */
export function buildViewerDocument(bodyHtml: string, options: ViewerDocumentOptions = {}): string {
  const bg = options.dark ? '#14161a' : '#ffffff'
  const fg = options.dark ? '#e6e8eb' : '#1a1c1f'
  const link = options.dark ? '#7fb3ff' : '#0b57d0'
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${VIEWER_CSP}">
<meta name="referrer" content="no-referrer">
<style>
html,body{margin:0;padding:0;background:${bg};color:${fg};}
body{font-family:"Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.45;padding:12px;overflow-wrap:break-word;word-break:break-word;}
img{max-width:100%;height:auto;}
a{color:${link};}
blockquote{border-left:3px solid ${options.dark ? '#3a3f46' : '#d9dde2'};margin:8px 0;padding:2px 0 2px 12px;color:${options.dark ? '#b6bcc4' : '#4a5057'};}
pre{white-space:pre-wrap;font-family:Consolas,monospace;font-size:12.5px;}
table{border-collapse:collapse;max-width:100%;}
img[data-blocked-image]{display:none;}
</style></head><body>${bodyHtml}</body></html>`
}
