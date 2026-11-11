import { describe, expect, it } from 'vitest'
import { ruleMatches, validateRuleInput } from '@shared/mail/rules'

describe('confirmed rule validation', () => {
  it('normalises sender addresses and rejects incomplete values', () => {
    expect(
      validateRuleInput({
        matchType: 'sender',
        matchValue: ' <Alice@Friend.Test> ',
        targetFolder: 'Archive'
      })
    ).toEqual({ ok: true, value: 'alice@friend.test' })
    expect(
      validateRuleInput({
        matchType: 'sender',
        matchValue: 'not-an-address',
        targetFolder: 'Archive'
      }).ok
    ).toBe(false)
  })

  it('normalises domains and matches sender/domain rules case-insensitively', () => {
    expect(
      validateRuleInput({
        matchType: 'domain',
        matchValue: '@Friend.Test',
        targetFolder: 'Archive'
      })
    ).toEqual({ ok: true, value: 'friend.test' })
    expect(
      validateRuleInput({ matchType: 'domain', matchValue: 'localhost', targetFolder: 'Archive' }).ok
    ).toBe(false)
    const domain = (address: string): string => address.split('@')[1]?.toLowerCase() ?? ''
    expect(
      ruleMatches({ matchType: 'domain', matchValue: 'friend.test' }, 'Alice@Friend.Test', domain)
    ).toBe(true)
    expect(
      ruleMatches({ matchType: 'sender', matchValue: 'alice@friend.test' }, 'Alice@Friend.Test', domain)
    ).toBe(true)
  })

  it('requires a destination folder', () => {
    expect(
      validateRuleInput({ matchType: 'sender', matchValue: 'alice@friend.test', targetFolder: ' ' }).ok
    ).toBe(false)
  })
})
