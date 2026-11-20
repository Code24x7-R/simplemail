import { describe, expect, it } from 'vitest'
import { htmlToPlainText } from '@shared/html/text'
import { buildReplyQuote, replyQuoteBody } from '@shared/mail/reply'

describe('reply quoting', () => {
  it('extracts readable text from HTML-only bodies', () => {
    const html =
      '<style>p{color:red}</style><p>Hello&nbsp;<strong>world</strong><br>second line &amp; more</p><blockquote>Quoted</blockquote><ul><li>One</li><li>Two</li></ul>'
    expect(htmlToPlainText(html)).toBe('Hello world\nsecond line & more\nQuoted\n• One\n• Two')
    expect(htmlToPlainText('<p>A &mdash; B &rsquo; C</p>')).toBe('A — B ’ C')
    expect(htmlToPlainText(undefined)).toBe('')
  })

  it('quotes an HTML-only message instead of leaving an empty > line', () => {
    const quote = buildReplyQuote({
      date: Date.UTC(2026, 10, 20, 17, 26, 7),
      from: 'username@example.com',
      html: '<p>Original <strong>HTML</strong> body</p>'
    })
    expect(quote).toContain('username@example.com wrote:')
    expect(quote).toContain('> Original HTML body')
    expect(quote).not.toMatch(/wrote:\n>$/)
  })

  it('prefers plain text, then HTML, then the snippet', () => {
    expect(replyQuoteBody({ text: 'plain', html: '<p>html</p>', snippet: 'snippet' })).toBe('plain')
    expect(replyQuoteBody({ html: '<p>html</p>', snippet: 'snippet' })).toBe('html')
    expect(replyQuoteBody({ snippet: 'snippet' })).toBe('snippet')
    expect(replyQuoteBody({})).toBe('')
  })

  it('omits the empty > marker when there is no body at all', () => {
    const quote = buildReplyQuote({ date: 0, from: 'a@test.test', text: '  ' })
    expect(quote).toContain('a@test.test wrote:')
    expect(quote).not.toContain('>')
  })
})
