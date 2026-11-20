/** Best-effort plain text for HTML-only messages (reply quotes, LLM input). */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  deg: '°',
  times: '×'
}

function decodeEntity(entity: string): string {
  if (entity[0] === '#') {
    const hex = entity[1]?.toLowerCase() === 'x'
    const value = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
    if (Number.isFinite(value) && value >= 0 && value <= 0x10ffff) {
      try {
        return String.fromCodePoint(value)
      } catch {
        return ''
      }
    }
    return ''
  }
  return NAMED_ENTITIES[entity.toLowerCase()] ?? `&${entity};`
}

export function htmlToPlainText(html: string | undefined): string {
  if (!html) return ''
  const text = html
    .replace(/<!doctype[^>]*>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|pre|section|article|header|footer|table|ul|ol)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (_, entity: string) => decodeEntity(entity))

  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}
