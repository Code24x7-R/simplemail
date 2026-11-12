import type { UnsubscribeInfo } from '../types'

export type HeaderMap = Record<string, string[]>

export function headerValues(headers: HeaderMap | undefined, name: string): string[] {
  if (!headers) return []
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? headers[key] : []
}

export function headerValue(headers: HeaderMap | undefined, name: string): string | undefined {
  return headerValues(headers, name)[0]
}

export type AuthResult = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'unknown'

export interface AuthenticationResults {
  spf?: AuthResult
  dkim?: AuthResult
  dmarc?: AuthResult
}

function normalizeAuthResult(value: string): AuthResult {
  const v = value.toLowerCase().trim()
  if (v === 'pass') return 'pass'
  if (v === 'fail') return 'fail'
  if (v === 'softfail') return 'softfail'
  if (v === 'neutral' || v === 'policy') return 'neutral'
  if (v === 'none') return 'none'
  return 'unknown'
}

/**
 * Reads only the topmost Authentication-Results header (SORT-08).
 * Absence of a mechanism means unknown, never fail.
 */
export function parseAuthenticationResults(headers: HeaderMap): AuthenticationResults {
  const top = headerValue(headers, 'authentication-results')
  if (!top) return {}
  const out: AuthenticationResults = {}
  for (const mechanism of ['spf', 'dkim', 'dmarc'] as const) {
    const re = new RegExp(`\\b${mechanism}\\s*=\\s*([a-zA-Z]+)`, 'i')
    const match = top.match(re)
    if (match) out[mechanism] = normalizeAuthResult(match[1])
  }
  return out
}

const URL_TOKEN = /<([^>]*)>/g
const ANGLE_ANY = /<[^>]*>/g

export function parseListUnsubscribe(headers: HeaderMap): UnsubscribeInfo {
  const raw = headerValues(headers, 'list-unsubscribe')
    .join(', ')
    .trim()
  if (!raw) return { available: false, oneClick: false, reason: 'no List-Unsubscribe header' }

  const urls: string[] = []
  for (const match of raw.matchAll(URL_TOKEN)) urls.push(match[1].trim())
  if (!urls.length) {
    // Some senders omit angle brackets; accept bare https/mailto tokens.
    for (const token of raw.split(/[\s,]+/)) {
      if (/^(https?:|mailto:)/i.test(token)) urls.push(token)
    }
  }
  if (!urls.length) {
    return { available: false, oneClick: false, reason: 'malformed List-Unsubscribe header' }
  }

  const https = urls.find((u) => /^https:\/\//i.test(u))
  const httpOnly = urls.find((u) => /^http:\/\//i.test(u))
  const mailto = urls.find((u) => /^mailto:/i.test(u))
  const post = headerValue(headers, 'list-unsubscribe-post') ?? ''
  const oneClick =
    Boolean(https) &&
    /list-unsubscribe\s*=\s*one-click/i.test(post.replace(ANGLE_ANY, '')) &&
    !/https?:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.)/i.test(https ?? '')

  if (!https && !mailto && !httpOnly) {
    return { available: false, oneClick: false, reason: 'no usable unsubscribe URL' }
  }
  if (!https && httpOnly && !mailto) {
    return {
      available: false,
      oneClick: false,
      reason: 'only an insecure http unsubscribe URL is offered'
    }
  }
  return {
    available: true,
    https: https ?? undefined,
    mailto: mailto ?? undefined,
    oneClick
  }
}

export interface ReadReceiptRequest {
  requested: boolean
  /** Address the sender asked the receipt to go to (may be absent). */
  to?: string
  /** True when only the non-standard Return-Receipt-To header was present. */
  nonStandard?: boolean
}

const EMAIL_TOKEN = /[^\s,;<>"]+@[^\s,;<>"]+/g

/**
 * Detects a request for a read receipt (RFC 8098 / RFC 3798). Missing or
 * malformed addresses never turn into a request; the UI can still send the
 * receipt to the message's From address.
 */
export function parseReadReceiptRequest(headers: HeaderMap | undefined): ReadReceiptRequest {
  const disposition = headerValue(headers, 'disposition-notification-to')
  const returnReceipt = headerValue(headers, 'return-receipt-to')
  const raw = disposition ?? returnReceipt
  if (!raw) return { requested: false }
  const email = raw.match(EMAIL_TOKEN)?.[0]?.replace(/[.,;:]+$/, '')
  return {
    requested: true,
    ...(email ? { to: email } : {}),
    ...(disposition ? {} : { nonStandard: true })
  }
}

/** Extracts the domain list from List-Id, e.g. "<list.example.com>". */
export function listIdValue(headers: HeaderMap): string | undefined {
  const raw = headerValue(headers, 'list-id')
  if (!raw) return undefined
  const angle = raw.match(/<([^>]+)>/)
  return (angle ? angle[1] : raw).trim().toLowerCase()
}

/**
 * Provider spam signal from headers. Returns null when the server says nothing.
 */
export function providerSpamSignal(headers: HeaderMap): 'spam' | 'ham' | null {
  const flag = headerValue(headers, 'x-spam-flag')
  if (flag && /^yes$/i.test(flag.trim())) return 'spam'
  const status = headerValue(headers, 'x-spam-status')
  if (status && /^yes\b/i.test(status.trim())) return 'spam'
  if (flag && /^no$/i.test(flag.trim())) return 'ham'
  return null
}
