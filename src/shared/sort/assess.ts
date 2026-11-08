import type { MailAddress, SenderAssessment } from '../types'
import { headerValue, parseAuthenticationResults, providerSpamSignal, type HeaderMap } from '../mail/headers'
import { emailDomain } from '../mail/addresses'

export interface AssessInput {
  headers: HeaderMap
  from: MailAddress[]
  linkMismatches?: Array<{ text: string; href: string }>
}

const BRANDS = [
  'paypal', 'microsoft', 'apple', 'google', 'amazon', 'netflix', 'facebook', 'instagram',
  'bankofamerica', 'chase', 'wellsfargo', 'citibank', 'dhl', 'fedex', 'ups', 'usps',
  'dropbox', 'adobe', 'outlook', 'office365', 'coinbase', 'steam'
]

const HOMOGLYPHS: Record<string, string> = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', 'rn': 'm', 'vv': 'w' }

function normalizeLookalike(label: string): string {
  let out = label.toLowerCase().replace(/[^a-z0-9]/g, '')
  for (const [from, to] of Object.entries(HOMOGLYPHS)) out = out.split(from).join(to)
  return out
}

export function isLookalikeDomain(domain: string): boolean {
  if (!domain) return false
  if (domain.includes('xn--')) return true
  const labels = domain.split('.')
  const candidates = labels.slice(0, -1)
  let brand: string | undefined
  for (const label of candidates) {
    for (const part of label.split('-')) {
      const normalized = normalizeLookalike(part)
      brand = BRANDS.find((b) => normalized === b || normalized === `${b}s`)
      if (brand) break
    }
    if (brand) break
  }
  if (!brand) return false
  const official = `${brand}.com`
  return domain !== official && !domain.endsWith(`.${official}`)
}

/**
 * Heuristic suspicious-message assessment (SORT-08).
 * Never moves anything; produces a severity and plain-language reasons.
 */
export function assessSender(input: AssessInput): SenderAssessment {
  const reasons: SenderAssessment['reasons'] = []
  const from = input.from[0]
  const fromDomain = emailDomain(from?.address ?? '')
  const auth = parseAuthenticationResults(input.headers)
  const spam = providerSpamSignal(input.headers)

  if (auth.dmarc === 'fail') {
    reasons.push({
      code: 'dmarc_fail',
      severity: 'high',
      message: 'This message failed the sender domain’s DMARC authentication check.'
    })
  }
  if (auth.spf === 'fail' || auth.spf === 'softfail') {
    reasons.push({
      code: 'spf_fail',
      severity: auth.dkim === 'fail' ? 'high' : 'warn',
      message: 'The sending server was not authorised by the sender domain (SPF).'
    })
  }
  if (auth.dkim === 'fail') {
    reasons.push({
      code: 'dkim_fail',
      severity: auth.dmarc === 'fail' ? 'high' : 'warn',
      message: 'The message signature did not validate (DKIM).'
    })
  }
  if (spam === 'spam') {
    reasons.push({
      code: 'provider_spam',
      severity: 'high',
      message: 'Your mail provider flagged this message as spam.'
    })
  }

  const displayName = from?.name ?? ''
  const addressInName = displayName.match(/[^\s<>()]+@[^\s<>()]+\.[a-z]{2,}/i)
  if (addressInName) {
    const nameAddress = addressInName[0].toLowerCase()
    if (nameAddress !== (from?.address ?? '').toLowerCase()) {
      reasons.push({
        code: 'display_name_address',
        severity: 'high',
        message: 'The display name contains a different email address from the real sender.'
      })
    }
  }
  const nameDomains = displayName.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi) ?? []
  for (const claimed of nameDomains) {
    const c = claimed.toLowerCase()
    if (fromDomain && c !== fromDomain && fromDomain.endsWith(`.${c}`) === false) {
      reasons.push({
        code: 'display_name_domain',
        severity: 'warn',
        message: `The display name mentions “${claimed}”, but the message comes from ${fromDomain}.`
      })
      break
    }
  }

  const replyTo = headerValue(input.headers, 'reply-to')
  if (replyTo) {
    const replyDomain = emailDomain(replyTo.replace(/.*<([^>]+)>.*/, '$1'))
    if (replyDomain && fromDomain && replyDomain !== fromDomain) {
      reasons.push({
        code: 'reply_to_mismatch',
        severity: 'warn',
        message: `Replies go to ${replyDomain}, which differs from the sender domain ${fromDomain}.`
      })
    }
  }

  if (isLookalikeDomain(fromDomain)) {
    reasons.push({
      code: 'lookalike_domain',
      severity: 'high',
      message: `The sender domain “${fromDomain}” imitates a well-known brand.`
    })
  }

  for (const mismatch of input.linkMismatches ?? []) {
    reasons.push({
      code: 'link_mismatch',
      severity: 'warn',
      message: `A link labelled “${mismatch.text.slice(0, 60)}” points somewhere else.`
    })
  }

  const severity: SenderAssessment['severity'] = reasons.some((r) => r.severity === 'high')
    ? 'high'
    : reasons.some((r) => r.severity === 'warn')
      ? 'warn'
      : 'info'
  return { severity, reasons }
}
