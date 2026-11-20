import { describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { createDomPurifySanitizer } from '@shared/html/purify-adapter'
import { buildViewerDocument, filterInlineStyle, normalizeLink, sanitizeMessageHtml, textToHtml } from '@shared/html/sanitize'
import { SANITIZER_VERSION } from '@shared/html/policy'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
const sanitizer = createDomPurifySanitizer(dom.window as never)

const XSS_CORPUS = [
  '<img onerror="alert(1)" src=x>',
  '<svg onload="alert(1)"></svg>',
  '<a href="javascript:alert(1)">x</a>',
  '<style>@import url(https://evil.test/a.css)</style>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<math><mtext><script>alert(1)</script></mtext></math>',
  '<table background="javascript:alert(1)"><tr><td>x</td></tr></table>',
  '<form action="https://evil.test" method=post><input name=x></form>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<base href="https://evil.test/"> <meta http-equiv="refresh" content="0;url=https://evil.test">',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<svg><style><img src=x onerror=alert(1)></style></svg>',
  '<object data="evil.swf"></object><embed src="evil.swf">',
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">click</a>',
  '<img src="cid:ok" onload="alert(1)">',
  '<p style="position: fixed; top: 0; color: red">fixed</p>',
  '<a href="JaVaScRiPt:alert(1)">mixed case</a>',
  '<div style="width: expression(alert(1))">expr</div>'
]

function runCorpus(input: string): { html: string; repr: string } {
  const result = sanitizeMessageHtml(input, { allowRemoteImages: false, sanitizer })
  return { html: result.html, repr: result.html.toLowerCase() }
}

describe('sanitizeMessageHtml — mandatory XSS corpus', () => {
  for (const payload of XSS_CORPUS) {
    it(`neutralizes ${payload.slice(0, 48)}`, () => {
      const { repr } = runCorpus(payload)
      expect(repr).not.toMatch(/<script/)
      expect(repr).not.toMatch(/on[a-z]+\s*=/)
      expect(repr).not.toMatch(/javascript:/)
      expect(repr).not.toMatch(/vbscript:/)
      expect(repr).not.toMatch(/<iframe/)
      expect(repr).not.toMatch(/<object/)
      expect(repr).not.toMatch(/<embed/)
      expect(repr).not.toMatch(/<form/)
      expect(repr).not.toMatch(/<style/)
      expect(repr).not.toMatch(/srcdoc/)
      expect(repr).not.toMatch(/expression\(/)
      expect(repr).not.toMatch(/position:\s*fixed/)
    })
  }
})

describe('sanitizeMessageHtml — policy', () => {
  it('blocks remote images by default and rewrites them when allowed', () => {
    const blocked = sanitizeMessageHtml('<img src="https://tracker.test/p.gif" alt="x">', {
      allowRemoteImages: false,
      sanitizer
    })
    expect(blocked.html).not.toContain('tracker.test')
    expect(blocked.metadata.blockedImages).toBe(1)

    const allowed = sanitizeMessageHtml('<img src="https://tracker.test/p.gif" alt="x">', {
      allowRemoteImages: true,
      sanitizer
    })
    expect(allowed.html).toContain('simplemail-img://remote/')
    expect(allowed.html).not.toContain('tracker.test"')
    expect(allowed.metadata.rewrittenImages).toBe(1)
  })

  it('rewrites cid images and keeps safe data images', () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const result = sanitizeMessageHtml(`<img src="cid:abc123"><img src="${png}">`, {
      allowRemoteImages: false,
      sanitizer
    })
    expect(result.html).toContain('simplemail-img://cid/abc123')
    expect(result.html).toContain('data:image/png;base64,')
  })

  it('drops svg data images', () => {
    const svg = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+'
    const result = sanitizeMessageHtml(`<img src="${svg}">`, { allowRemoteImages: false, sanitizer })
    expect(result.html).not.toContain('image/svg')
  })

  it('adds rel and target to safe links and records mismatches', () => {
    const result = sanitizeMessageHtml('<a href="https://evil.test/login">https://bank.example.com</a>', {
      allowRemoteImages: false,
      sanitizer
    })
    expect(result.html).toContain('rel="noopener noreferrer"')
    expect(result.html).toContain('target="_blank"')
    expect(result.metadata.linkMismatches.length).toBe(1)
  })

  it('keeps allowlisted inline styles only', () => {
    const result = sanitizeMessageHtml('<p style="color: red; background-image: url(x); font-weight: bold">x</p>', {
      allowRemoteImages: false,
      sanitizer
    })
    expect(result.html).toContain('color: red')
    expect(result.html).toContain('font-weight: bold')
    expect(result.html).not.toContain('url(')
  })

  it('is idempotent and mXSS-safe', () => {
    const payloads = [
      '<div><p>hello <b>world</b></p><img src="https://x.test/a.png"></div>',
      '<a href="https://ok.test">ok</a>',
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>">'
    ]
    for (const payload of payloads) {
      const once = sanitizeMessageHtml(payload, { allowRemoteImages: true, sanitizer })
      const twice = sanitizeMessageHtml(once.html, { allowRemoteImages: true, sanitizer })
      expect(twice.html).toBe(once.html)
      const reparsed = new JSDOM(`<body>${once.html}</body>`)
      expect(reparsed.window.document.querySelectorAll('script').length).toBe(0)
      const html = reparsed.window.document.body.innerHTML.toLowerCase()
      expect(html).not.toMatch(/on[a-z]+\s*=/)
    }
  })

  it('records the sanitizer version', () => {
    const result = sanitizeMessageHtml('<p>x</p>', { allowRemoteImages: false, sanitizer })
    expect(result.version).toBe(SANITIZER_VERSION)
  })

  it('degrades on oversized and malformed input without throwing', () => {
    const deep = '<div>'.repeat(20000) + 'x'
    expect(() => sanitizeMessageHtml(deep, { allowRemoteImages: false, sanitizer })).not.toThrow()
    const huge = `<p>${'a'.repeat(9 * 1024 * 1024)}</p>`
    const result = sanitizeMessageHtml(huge, { allowRemoteImages: false, sanitizer })
    expect(result.html.length).toBeLessThanOrEqual(9 * 1024 * 1024)
  }, 60_000)
})

describe('link, style and text helpers', () => {
  it('normalizes only http, https and valid mailto links', () => {
    expect(normalizeLink('https://example.com/a')).toBe('https://example.com/a')
    expect(normalizeLink('mailto:a@b.test')).toBe('mailto:a@b.test')
    expect(normalizeLink('javascript:alert(1)')).toBeNull()
    expect(normalizeLink('file:///etc/passwd')).toBeNull()
    expect(normalizeLink('/relative')).toBeNull()
    expect(normalizeLink('mailto:not-an-address')).toBeNull()
  })

  it('filters dangerous style declarations', () => {
    expect(filterInlineStyle('color: red; position: fixed; background: url(x)')).toBe('color: red')
    expect(filterInlineStyle('display: nonsense')).toBe('')
  })

  it('escapes text and linkifies safely', () => {
    const html = textToHtml('<script>alert(1)</script> see https://example.com')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('<a href="https://example.com/"')
  })

  it('hoists safe class-based colours from style blocks', () => {
    const result = sanitizeMessageHtml(
      '<style>.alert{background-color:#202124;color:#ffffff}.plain{color:#333333}</style><table class="alert"><tr><td class="plain">Security alert</td></tr></table>',
      { allowRemoteImages: false, sanitizer }
    )
    expect(result.html).not.toContain('<style')
    expect(result.html).toMatch(/background-color:\s*#202124/i)
    expect(result.html).toMatch(/color:\s*#ffffff/i)
    expect(result.metadata.removedTags).toContain('style')
  })

  it('enforces readable contrast on dark backgrounds', () => {
    const result = sanitizeMessageHtml(
      '<table bgcolor="#202124"><tr><td style="color:#000000">Black on charcoal</td></tr></table>',
      { allowRemoteImages: false, sanitizer }
    )
    expect(result.html).toContain('Black on charcoal')
    expect(result.html).toMatch(/color:\s*#ffffff/i)
  })

  it('keeps deliberately readable text colours', () => {
    const result = sanitizeMessageHtml('<p style="background:#ffffff;color:#333333">Readable</p>', {
      allowRemoteImages: false,
      sanitizer
    })
    expect(result.html).toMatch(/color:\s*#333333/i)
  })

  it('leaves intentional muted text on the default white surface alone', () => {
    const result = sanitizeMessageHtml('<p style="color:#b0b0b0">Muted footer</p>', {
      allowRemoteImages: false,
      sanitizer
    })
    expect(result.html).toMatch(/color:\s*#b0b0b0/i)
  })

  it('does not hoist dangerous style block declarations', () => {
    const result = sanitizeMessageHtml(
      '<style>@import url(https://evil.test/a.css); .x{background:url(javascript:alert(1));color:#ff0000}</style><p class="x">Safe</p>',
      { allowRemoteImages: false, sanitizer }
    )
    expect(result.html).not.toContain('<style')
    expect(result.html.toLowerCase()).not.toContain('javascript:')
    expect(result.html.toLowerCase()).not.toContain('evil.test')
  })

  it('builds a viewer document with a strict CSP', () => {
    const doc = buildViewerDocument('<p>x</p>', { dark: true })
    expect(doc).toContain('Content-Security-Policy')
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain('simplemail-img:')
    expect(doc).toContain("script-src 'none'")
    expect(doc).toContain('background:#ffffff')
    expect(doc).toContain('color:#1a1c1f')
  })
})
