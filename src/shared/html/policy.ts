/** Central allowlists for message HTML (HTML-02, HTML-03). */

export const SANITIZER_VERSION = 3

export const ALLOWED_TAGS = [
  'a', 'abbr', 'address', 'b', 'blockquote', 'br', 'caption', 'center', 'cite', 'code',
  'col', 'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'mark', 'ol', 'p',
  'pre', 'q', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul'
]

export const ALLOWED_ATTR: Record<string, string[]> = {
  a: ['href', 'title', 'target', 'rel'],
  img: ['src', 'alt', 'title', 'width', 'height', 'border', 'hspace', 'vspace'],
  table: ['cellpadding', 'cellspacing', 'border', 'width', 'align', 'bgcolor', 'summary'],
  td: ['colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'bgcolor', 'nowrap'],
  th: ['colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'bgcolor', 'nowrap', 'scope'],
  tr: ['align', 'valign', 'bgcolor'],
  font: ['color', 'face', 'size'],
  div: ['align', 'dir', 'lang', 'style', 'title'],
  p: ['align', 'dir', 'lang', 'style', 'title'],
  span: ['dir', 'lang', 'style', 'title'],
  '*': ['style', 'dir', 'lang', 'title']
}

export const FORBID_TAGS = [
  'style', 'link', 'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'base', 'meta', 'form', 'input', 'button', 'select', 'option', 'textarea', 'textarea',
  'video', 'audio', 'source', 'track', 'canvas', 'svg', 'math', 'template', 'noscript',
  'marquee', 'bgsound', 'portal', 'dialog'
]

export const FORBID_ATTR = [
  'srcdoc', 'formaction', 'action', 'xlink:href', 'xmlns', 'ping', 'srcset', 'sizes',
  'background', 'poster', 'autofocus', 'contenteditable', 'draggable', 'onerror',
  'onload', 'onclick', 'onmouseover', 'onfocus', 'onbegin', 'onend'
]

/** Inline CSS properties that survive the cheerio pass. */
export const ALLOWED_STYLE_PROPERTIES = new Set([
  'color', 'background', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style',
  'text-decoration', 'text-align', 'text-transform', 'line-height', 'letter-spacing',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-color', 'border-style', 'border-width', 'border-collapse', 'border-radius',
  'vertical-align', 'width', 'height', 'max-width', 'min-width',
  'display', 'white-space', 'word-break', 'overflow-wrap', 'float', 'clear'
])

/** Property values with any of these substrings are dropped outright. */
export const DANGEROUS_STYLE_PATTERNS = [
  'url(',
  'image-set(',
  'cross-fade(',
  'element(',
  'expression(',
  '@import',
  'javascript:',
  'vbscript:',
  'behavior',
  'binding',
  '-moz-binding',
  'position:fixed',
  'position: fixed'
]

export const ALLOWED_DISPLAY_VALUES = new Set([
  'block', 'inline', 'inline-block', 'table', 'table-row', 'table-cell',
  'table-header-group', 'table-row-group', 'table-footer-group', 'none',
  'list-item', 'flex', 'inline-flex'
])

export type ImagePolicy = 'block' | 'allow'

/** Viewer CSP injected into every message document (HTML-06). */
export const VIEWER_CSP =
  "default-src 'none'; img-src data: simplemail-img:; style-src 'unsafe-inline'; script-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'"

export const MAX_DATA_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_HTML_BYTES = 8 * 1024 * 1024
export const MAX_STYLE_VALUE_LENGTH = 200
