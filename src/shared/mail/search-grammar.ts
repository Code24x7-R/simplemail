/**
 * Local search query grammar (MAIL-09).
 * Never throws: unknown or malformed syntax degrades to free-text search.
 */

export interface SearchQuery {
  terms: string[]
  phrases: string[]
  from?: string
  to?: string
  subject?: string
  hasAttachment?: boolean
  unread?: boolean
  before?: number
  after?: number
  inFolder?: string
  archiveOnly: boolean
  isSubscription: boolean
  isPromo: boolean
  list?: string
  /** All tags must match (AND). Tags are local only. */
  tags: string[]
  raw: string
  errors: string[]
}

const FIELD_ALIASES: Record<string, string> = {
  from: 'from',
  to: 'to',
  subject: 'subject',
  has: 'has',
  is: 'is',
  before: 'before',
  after: 'after',
  in: 'in',
  list: 'list',
  tag: 'tag',
  tags: 'tag'
}

export function parseDateToken(value: string, now = Date.now()): number | null {
  const v = value.trim().toLowerCase()
  if (v === 'today') {
    const d = new Date(now)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  if (v === 'yesterday') {
    const d = new Date(now)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 86_400_000
  }
  const m = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const ts = Date.UTC(year, month - 1, day)
  return Number.isFinite(ts) ? ts : null
}

/** Tokenizes while respecting quoted phrases and field:"quoted value". */
export function tokenize(input: string): Array<{ kind: 'term' | 'field'; field?: string; value: string }> {
  const tokens: Array<{ kind: 'term' | 'field'; field?: string; value: string }> = []
  let i = 0
  const pushPhrase = (value: string): void => {
    const v = value.trim()
    if (v) tokens.push({ kind: 'term', value: v })
  }
  while (i < input.length) {
    const ch = input[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '"' || ch === '\u201c') {
      const closeChar = ch === '\u201c' ? '\u201d' : '"'
      const end = input.indexOf(closeChar, i + 1)
      if (end === -1) {
        // Unterminated quote: treat remainder as a term.
        pushPhrase(input.slice(i + 1))
        break
      }
      pushPhrase(input.slice(i + 1, end))
      i = end + 1
      continue
    }
    // Read a run until whitespace, but keep quoted values with a field.
    let j = i
    while (j < input.length && !/\s/.test(input[j])) j += 1
    const token = input.slice(i, j)
    i = j
    const fieldMatch = token.match(/^([a-zA-Z]+):(.*)$/)
    if (fieldMatch) {
      const key = fieldMatch[1].toLowerCase()
      let value = fieldMatch[2]
      const canonical = FIELD_ALIASES[key]
      if (!canonical) {
        tokens.push({ kind: 'term', value: token })
        continue
      }
      if (value.startsWith('"')) {
        const start = i - value.length
        const end = input.indexOf('"', start + 1)
        if (end === -1) {
          tokens.push({ kind: 'term', value: token })
          continue
        }
        value = input.slice(start + 1, end)
        i = end + 1
      }
      if (!value) {
        tokens.push({ kind: 'term', value: token })
        continue
      }
      tokens.push({ kind: 'field', field: canonical, value })
      continue
    }
    if (token) pushPhrase(token)
  }
  return tokens
}

export function parseSearchQuery(input: string, now = Date.now()): SearchQuery {
  const query: SearchQuery = {
    terms: [],
    phrases: [],
    archiveOnly: false,
    isSubscription: false,
    isPromo: false,
    tags: [],
    raw: input ?? '',
    errors: []
  }
  if (!input || !input.trim()) return query

  let tokens: ReturnType<typeof tokenize>
  try {
    tokens = tokenize(input)
  } catch {
    query.terms.push(input.trim())
    query.errors.push('tokenizer_fallback')
    return query
  }

  for (const token of tokens) {
    try {
      if (token.kind === 'term') {
        query.terms.push(token.value)
        if (token.value.includes(' ')) query.phrases.push(token.value)
        continue
      }
      const value = token.value
      switch (token.field) {
        case 'from':
          query.from = value
          break
        case 'to':
          query.to = value
          break
        case 'subject':
          query.subject = value
          break
        case 'list':
          query.list = value
          break
        case 'tag':
          query.tags.push(value)
          break
        case 'has':
          if (value.toLowerCase() === 'attachment') query.hasAttachment = true
          else query.terms.push(`${token.field}:${value}`)
          break
        case 'is': {
          const v = value.toLowerCase()
          if (v === 'unread') query.unread = true
          else if (v === 'subscription') query.isSubscription = true
          else if (v === 'promo' || v === 'promotion') query.isPromo = true
          else if (v === 'read') query.unread = false
          else query.terms.push(`is:${value}`)
          break
        }
        case 'before': {
          const ts = parseDateToken(value, now)
          if (ts == null) query.terms.push(`before:${value}`)
          else query.before = ts
          break
        }
        case 'after': {
          const ts = parseDateToken(value, now)
          if (ts == null) query.terms.push(`after:${value}`)
          else query.after = ts
          break
        }
        case 'in': {
          const v = value.toLowerCase()
          if (v === 'archive') query.archiveOnly = true
          else query.inFolder = value
          break
        }
        default:
          query.terms.push(token.value)
      }
    } catch {
      query.errors.push('token_fallback')
      query.terms.push(token.value)
    }
  }
  query.terms = query.terms.filter((t) => t && t.trim().length > 0)
  return query
}

function ftsQuote(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

/** Builds a safe FTS5 MATCH expression. Empty string means "no text filter". */
export function toFtsMatch(query: SearchQuery): string {
  const parts: string[] = []
  const add = (value: string, column?: string): void => {
    const clean = value.trim()
    if (!clean) return
    const quoted = ftsQuote(clean)
    parts.push(column ? `${column}:${quoted}` : quoted)
  }
  for (const phrase of query.phrases) add(phrase)
  for (const term of query.terms) {
    if (query.phrases.includes(term)) continue
    // Prefix search for bare words, exact for anything with punctuation.
    const clean = term.trim()
    if (/^[a-z0-9]+$/i.test(clean) && clean.length > 1) {
      parts.push(`${ftsQuote(clean)}*`)
    } else {
      add(clean)
    }
  }
  if (query.from) add(query.from, 'from_text')
  if (query.to) add(query.to, 'to_text')
  if (query.subject) add(query.subject, 'subject')
  return parts.join(' AND ')
}

export function hasTextFilter(query: SearchQuery): boolean {
  return Boolean(
    query.terms.length ||
      query.phrases.length ||
      query.from ||
      query.to ||
      query.subject ||
      query.list
  )
}
