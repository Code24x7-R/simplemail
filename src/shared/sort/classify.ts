import type { ClassificationResult, Category, MailAddress } from '../types'
import { headerValue, headerValues, type HeaderMap } from '../mail/headers'
import { emailDomain } from '../mail/addresses'

export const CLASSIFIER_VERSION = 1

export interface ClassifyInput {
  headers: HeaderMap
  subject: string
  from: MailAddress[]
  bodyText?: string
}

const ESP_FINGERPRINTS = [
  'sendgrid', 'mailchimp', 'mailgun', 'amazon ses', 'amazonses', 'klaviyo', 'hubspot',
  'salesforce', 'constant contact', 'campaign monitor', 'sendinblue', 'brevo', 'mandrill',
  'postmark', 'sparkpost', 'activecampaign', 'marketo', 'mailerlite', 'convertkit'
]

const TRANSACTIONAL_PATTERNS: Array<[RegExp, string]> = [
  [/\b(receipt|order confirmation|order #|invoice|payment received|purchase)\b/i, 'receipt'],
  [/\b(shipped|shipping confirmation|out for delivery|tracking number|delivery)\b/i, 'shipping'],
  [/\b(verification code|security code|one[- ]time code|otp|2fa|two[- ]factor)\b/i, 'security_code'],
  [/\b(password reset|reset your password|sign[- ]in code|login code)\b/i, 'password_reset'],
  [/\b(booking confirmation|reservation confirmed|itinerary|boarding pass)\b/i, 'booking'],
  [/\b(statement|tax document|your bill|billing statement)\b/i, 'statement']
]

const PROMOTION_PATTERNS: Array<[RegExp, string]> = [
  [/\b(\d{1,3}%\s*off|save \d|sale|discount|deal|clearance|limited time|flash sale)\b/i, 'discount'],
  [/\b(shop now|buy now|order now|new arrivals|best sellers|free shipping)\b/i, 'retail_cta'],
  [/\b(coupon|promo code|voucher|offer ends|last chance)\b/i, 'coupon'],
  [/\b(newsletter|weekly digest|this week in|roundup)\b/i, 'newsletter']
]

const NOTIFICATION_PATTERNS: Array<[RegExp, string]> = [
  [/\b(alert|notification|reminder|you have a new|activity summary)\b/i, 'alert'],
  [/\b(automated message|do not reply|no-reply)\b/i, 'automated']
]

const LIST_MARKERS = ['list-id', 'list-unsubscribe', 'list-post', 'list-help', 'list-subscribe']

function countMatches(
  patterns: Array<[RegExp, string]>,
  text: string
): string[] {
  const hits: string[] = []
  for (const [re, label] of patterns) if (re.test(text)) hits.push(label)
  return hits
}

/**
 * Deterministic bulk classification (SORT-09).
 * Conservative: ambiguity resolves to `personal`; transactional always wins
 * over promotion so receipts and security codes are never hidden as marketing.
 */
export function classifyBulk(input: ClassifyInput): ClassificationResult {
  const headers = input.headers
  const fromHeader = headerValue(headers, 'from') ?? ''
  const text = `${input.subject}\n${fromHeader}\n${input.bodyText ?? ''}`
  const hdrNames = Object.keys(headers).map((h) => h.toLowerCase())
  const signals: string[] = []

  const listIds = headerValues(headers, 'list-id')
  const hasListHeader = LIST_MARKERS.some((h) => hdrNames.includes(h))
  const listUnsub = headerValue(headers, 'list-unsubscribe')
  const precedence = (headerValue(headers, 'precedence') ?? '').toLowerCase()
  const autoSubmitted = (headerValue(headers, 'auto-submitted') ?? '').toLowerCase()
  const esp = ESP_FINGERPRINTS.find((e) => {
    const hay = `${fromHeader} ${headerValue(headers, 'x-mailer') ?? ''} ${headerValue(headers, 'x-ses-outgoing') ?? ''} ${headerValue(headers, 'feedback-id') ?? ''}`.toLowerCase()
    return hay.includes(e)
  })

  const transactional = countMatches(TRANSACTIONAL_PATTERNS, text)
  const promotion = countMatches(PROMOTION_PATTERNS, text)
  const notification = countMatches(NOTIFICATION_PATTERNS, text)
  const domain = emailDomain(input.from[0]?.address ?? '')

  // Transactional always wins: receipts and security codes must never be
  // grouped with marketing, even when the mail also advertises an offer.
  if (transactional.length >= 1) {
    signals.push(...transactional.map((s) => `transactional:${s}`))
    if (promotion.length) signals.push('promotion_ignored_due_to_transactional')
    if (hasListHeader) signals.push('list_header_ignored_due_to_transactional')
    return {
      category: 'transactional',
      confidence: Math.min(0.98, 0.72 + transactional.length * 0.08),
      signals
    }
  }

  if (autoSubmitted.includes('auto-generated') || autoSubmitted.includes('auto-replied')) {
    signals.push('auto-submitted')
    return { category: 'notification', confidence: 0.9, signals }
  }

  if (listIds.length > 0 && !promotion.length) {
    signals.push('list-id')
    if (listUnsub) signals.push('list-unsubscribe')
    if (precedence === 'bulk' || precedence === 'list') signals.push(`precedence:${precedence}`)
    return { category: 'subscription', confidence: 0.92, signals }
  }

  const strongPromotion = promotion.filter((p) => p !== 'newsletter')
  if (listIds.length > 0 && strongPromotion.length === 0) {
    signals.push('list-id')
    if (listUnsub) signals.push('list-unsubscribe')
    if (promotion.length) signals.push('newsletter_content')
    return { category: 'subscription', confidence: 0.9, signals }
  }

  if (promotion.length >= 1) {
    signals.push(...promotion.map((s) => `promotion:${s}`))
    if (hasListHeader) signals.push('list_header')
    if (esp) signals.push(`esp:${esp}`)
    return {
      category: 'promotion',
      confidence: Math.min(0.95, 0.7 + promotion.length * 0.07 + (esp ? 0.05 : 0)),
      signals
    }
  }

  if (listUnsub && precedence === 'bulk') {
    signals.push('bulk_precedence', 'list-unsubscribe')
    if (esp) signals.push(`esp:${esp}`)
    return { category: 'subscription', confidence: 0.85, signals }
  }

  if (notification.length >= 1 && domain) {
    signals.push(...notification.map((s) => `notification:${s}`))
    return { category: 'notification', confidence: 0.72, signals }
  }

  // Ambiguous stays personal by design.
  signals.push('no_strong_signal')
  if (hasListHeader) signals.push('list_header_no_category')
  return { category: 'personal', confidence: 0.55, signals }
}

export function isCategory(value: unknown): value is Category {
  return (
    value === 'personal' ||
    value === 'transactional' ||
    value === 'subscription' ||
    value === 'promotion' ||
    value === 'notification'
  )
}
