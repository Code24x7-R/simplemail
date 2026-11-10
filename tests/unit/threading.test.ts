import { describe, expect, it } from 'vitest'
import { threadKeyFor } from '@shared/mail/threading'

describe('threadKeyFor', () => {
  it('uses the root References entry first', () => {
    expect(
      threadKeyFor({
        messageId: '<c@test>',
        inReplyTo: '<b@test>',
        references: ['<a@test>', '<b@test>']
      })
    ).toBe('a@test')
  })

  it('falls back to In-Reply-To then Message-ID', () => {
    expect(threadKeyFor({ messageId: '<c@test>', inReplyTo: '<B@test>' })).toBe('b@test')
    expect(threadKeyFor({ messageId: '<C@test>' })).toBe('c@test')
    expect(threadKeyFor({})).toBe('')
  })

  it('normalises brackets, whitespace and case', () => {
    expect(threadKeyFor({ references: ['  <Root@Example.TEST>  '] })).toBe('root@example.test')
  })
})
