import { describe, expect, it } from 'vitest'
import { groupThreads, threadKeyFor } from '@shared/mail/threading'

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

describe('groupThreads', () => {
  const message = (uid: number, threadKey: string, date: number, folderPath = 'INBOX') => ({
    uid,
    messageId: `m-${uid}`,
    threadKey,
    date,
    folderPath
  })

  it('sorts members oldest first and conversations newest first', () => {
    const groups = groupThreads([
      message(2, 'root', 200),
      message(1, 'root', 100),
      message(3, 'other', 300)
    ])
    expect(groups.map((group) => group.key)).toEqual(['other', 'root'])
    expect(groups[1].messages.map((item) => item.uid)).toEqual([1, 2])
    expect(groups[1].latest.uid).toBe(2)
  })

  it('falls back to Message-ID when a summary has no thread key', () => {
    const groups = groupThreads([
      { uid: 1, messageId: 'a@test', date: 1, folderPath: 'INBOX' },
      { uid: 2, messageId: 'b@test', date: 2, folderPath: 'Archive' }
    ])
    expect(groups.map((group) => group.key)).toEqual(['b@test', 'a@test'])
  })
})
