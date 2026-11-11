import type { MailRule } from '../types'

export interface RuleInput {
  matchType: 'sender' | 'domain'
  matchValue: string
  targetFolder: string
}

export interface RuleValidation {
  ok: boolean
  value?: string
  error?: string
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i

/** Normalises and validates a confirmed sender/domain rule input. */
export function validateRuleInput(input: RuleInput): RuleValidation {
  const raw = input.matchValue.trim().replace(/^mailto:/i, '').replace(/[<>]/g, '')
  if (!raw) return { ok: false, error: 'Enter a sender address or domain' }
  if (!input.targetFolder.trim()) return { ok: false, error: 'Choose a destination folder' }
  if (input.matchType === 'sender') {
    const value = raw.toLowerCase()
    if (!EMAIL.test(value)) return { ok: false, error: 'Enter a complete email address' }
    return { ok: true, value }
  }
  const value = raw.toLowerCase().replace(/^@/, '')
  if (!DOMAIN.test(value)) return { ok: false, error: 'Enter a domain such as example.com' }
  return { ok: true, value }
}

export function ruleMatches(
  rule: Pick<MailRule, 'matchType' | 'matchValue'>,
  senderAddress: string,
  domainOf: (address: string) => string
): boolean {
  return rule.matchType === 'sender'
    ? senderAddress.toLowerCase() === rule.matchValue
    : domainOf(senderAddress) === rule.matchValue
}
