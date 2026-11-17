import { describe, expect, it } from 'vitest'
import {
  buildUidSet,
  chunkUids,
  encodeMailboxName,
  planBackfill,
  planMoveCommands,
  planSync,
  quoteMailbox
} from '@shared/mail/imap-command'
import {
  archiveFolderName,
  junkFolderName,
  mapSpecialUse,
  normalizeRemoteFolders,
  toRemoteFolder
} from '@shared/mail/folder-map'
import { folderTreeRows } from '@shared/mail/folders'
import type { Folder } from '@shared/types'
import { parseSearchQuery, toFtsMatch, hasTextFilter, parseDateToken } from '@shared/mail/search-grammar'
import { decodeMimeWords, formatAddress, isValidAddress, parseAddressList } from '@shared/mail/addresses'
import {
  listIdValue,
  parseAuthenticationResults,
  parseListUnsubscribe,
  providerSpamSignal
} from '@shared/mail/headers'
import {
  assessAttachment,
  classifyAttachment,
  isExecutableAttachment,
  partitionAttachments,
  sanitizeFilename
} from '@shared/mail/attachments'

describe('IMAP command builders', () => {
  it('compresses UID sets', () => {
    expect(buildUidSet([3, 1, 2, 7])).toBe('1:3,7')
    expect(buildUidSet([5])).toBe('5')
    expect(buildUidSet([])).toBe('')
    expect(buildUidSet([1, 1, 2])).toBe('1:2')
  })

  it('quotes mailboxes and encodes non-ASCII names', () => {
    expect(quoteMailbox('INBOX')).toBe('"INBOX"')
    expect(quoteMailbox('My "Folder"')).toBe('"My \\"Folder\\""')
    expect(encodeMailboxName('T&st')).toBe('T&-st')
    expect(encodeMailboxName('Jörg')).toBe('J&APY-rg')
    expect(quoteMailbox('Jörg')).toBe('"J&APY-rg"')
  })

  it('plans a bounded initial sync and a UIDVALIDITY reset', () => {
    const initial = planSync(null, { uidValidity: 1, uidNext: 1001, exists: 1000 }, { maxInitial: 100 })
    expect(initial.kind).toBe('initial')
    expect(initial.fetchRanges).toEqual([[901, 1000]])
    expect(initial.nextBackfillUid).toBe(900)

    const reset = planSync(
      { uidValidity: 1, uidNext: 1001 },
      { uidValidity: 2, uidNext: 5, exists: 4 },
      { maxInitial: 100 }
    )
    expect(reset.kind).toBe('reset')
    expect(reset.reset).toBe(true)
    expect(reset.fetchRanges).toEqual([[1, 4]])
    expect(reset.nextBackfillUid).toBe(0)
  })

  it('walks older UID pages until the whole folder is cached', () => {
    expect(planBackfill(900, 100)).toEqual({ fetchRange: [801, 900], nextBackfillUid: 800 })
    expect(planBackfill(50, 100)).toEqual({ fetchRange: [1, 50], nextBackfillUid: 0 })
    expect(planBackfill(0, 100)).toEqual({ fetchRange: null, nextBackfillUid: 0 })
  })

  it('plans incremental and flag-only syncs', () => {
    const incremental = planSync(
      { uidValidity: 1, uidNext: 50 },
      { uidValidity: 1, uidNext: 60, exists: 59 }
    )
    expect(incremental.kind).toBe('incremental')
    expect(incremental.fetchRanges).toEqual([[50, 59]])

    const flags = planSync(
      { uidValidity: 1, uidNext: 60, highestModSeq: 10 },
      { uidValidity: 1, uidNext: 60, highestModSeq: 12, exists: 59 }
    )
    expect(flags.kind).toBe('flags')
    expect(flags.fetchRanges).toEqual([])

    const none = planSync(
      { uidValidity: 1, uidNext: 60, highestModSeq: 12, backfillUid: 20 },
      { uidValidity: 1, uidNext: 60, highestModSeq: 12, exists: 59 }
    )
    expect(none.kind).toBe('none')
    expect(none.nextBackfillUid).toBe(20)
  })

  it('chooses MOVE or the UIDPLUS fallback', () => {
    expect(planMoveCommands({ move: true, uidplus: true }, 3)).toEqual(['MOVE'])
    expect(planMoveCommands({ move: false, uidplus: true }, 3)).toEqual(['COPY', 'STORE_DELETED', 'UID_EXPUNGE'])
    expect(planMoveCommands({ move: false, uidplus: false }, 3)).toEqual(['COPY', 'STORE_DELETED'])
    expect(planMoveCommands({ move: true, uidplus: true }, 0)).toEqual([])
  })

  it('chunks bulk UIDs', () => {
    expect(chunkUids([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(() => chunkUids([1], 0)).toThrow()
  })
})

describe('folder mapping', () => {
  it('uses special-use attributes first', () => {
    expect(mapSpecialUse('X', 'X', ['\\Junk'])).toBe('junk')
    expect(mapSpecialUse('All Mail', 'All Mail', ['\\All'])).toBe('archive')
  })

  it('falls back to conventional names', () => {
    expect(mapSpecialUse('INBOX', 'INBOX', [])).toBe('inbox')
    expect(mapSpecialUse('Sent Items', 'Sent Items', [])).toBe('sent')
    expect(mapSpecialUse('Deleted Messages', 'Deleted Messages', [])).toBe('trash')
    expect(mapSpecialUse('Bulk Mail', 'Bulk Mail', [])).toBe('junk')
    expect(mapSpecialUse('Projects', 'Projects', [])).toBe('none')
  })

  it('normalizes Gmail-style aliases and duplicate system labels', () => {
    const folders = normalizeRemoteFolders([
      toRemoteFolder('Inbox', '/', ['\\Inbox']),
      toRemoteFolder('[Gmail]', '/', ['\\Noselect']),
      toRemoteFolder('[Gmail]/All Mail', '/', ['\\All']),
      toRemoteFolder('[Gmail]/Sent Mail', '/', ['\\Sent']),
      toRemoteFolder('Archive', '/'),
      toRemoteFolder('Sent', '/'),
      toRemoteFolder('Projects', '/')
    ])
    expect(folders.filter((folder) => folder.specialUse === 'inbox')).toHaveLength(1)
    expect(folders.find((folder) => folder.specialUse === 'inbox')?.path).toBe('INBOX')
    expect(folders.find((folder) => folder.specialUse === 'sent')?.path).toBe('[Gmail]/Sent Mail')
    expect(folders.find((folder) => folder.specialUse === 'archive')?.path).toBe('[Gmail]/All Mail')
    expect(folders.find((folder) => folder.path === 'Archive')?.specialUse).toBe('none')
    expect(folders.find((folder) => folder.path === 'Sent')?.specialUse).toBe('none')
  })

  it('assigns at most one folder per special use without attributes', () => {
    const folders = normalizeRemoteFolders([
      toRemoteFolder('Sent', '/'),
      toRemoteFolder('Sent Items', '/'),
      toRemoteFolder('Spam', '/'),
      toRemoteFolder('Junk', '/'),
      toRemoteFolder('Archive', '/'),
      toRemoteFolder('Projects', '/')
    ])
    expect(folders.filter((folder) => folder.specialUse === 'sent')).toHaveLength(1)
    expect(folders.filter((folder) => folder.specialUse === 'junk')).toHaveLength(1)
    expect(folders.filter((folder) => folder.specialUse === 'archive')).toHaveLength(1)
  })

  it('orders duplicate leaf names by parent depth in the folder tree', () => {
    const folder = (path: string, specialUse: Folder['specialUse'] = 'none'): Folder => ({
      ...toRemoteFolder(path, '/'),
      accountId: 'a1',
      specialUse
    })
    const folders = [
      folder('Projects'),
      folder('Projects/2024'),
      folder('Archive'),
      folder('Archive/2024'),
      folder('[Gmail]/Sent Mail', 'sent')
    ]
    const rows = folderTreeRows(folders)
    expect(rows.map((row) => [row.folder.path, row.depth, row.hasChildren])).toEqual([
      ['[Gmail]/Sent Mail', 0, false],
      ['Archive', 0, true],
      ['Archive/2024', 1, false],
      ['Projects', 0, true],
      ['Projects/2024', 1, false]
    ])
    expect(folderTreeRows(folders, new Set(['Projects'])).map((row) => row.folder.path)).not.toContain(
      'Projects/2024'
    )
  })

  it('builds folder descriptors and finds junk/archive', () => {
    const folders = [
      toRemoteFolder('INBOX', '/', ['\\Inbox']),
      toRemoteFolder('Spam', '/'),
      toRemoteFolder('Archive', '/')
    ]
    expect(folders[0].name).toBe('INBOX')
    expect(junkFolderName(folders)).toBe('Spam')
    expect(archiveFolderName(folders)).toBe('Archive')
  })
})

describe('search grammar', () => {
  it('parses fields, phrases and dates', () => {
    const q = parseSearchQuery('invoice from:billing@x.test "exact phrase" has:attachment is:unread after:2024-01-02 in:archive')
    expect(q.from).toBe('billing@x.test')
    expect(q.hasAttachment).toBe(true)
    expect(q.unread).toBe(true)
    expect(q.archiveOnly).toBe(true)
    expect(q.after).toBe(Date.UTC(2024, 0, 2))
    expect(q.phrases).toContain('exact phrase')
  })

  it('degrades invalid input instead of throwing', () => {
    const q = parseSearchQuery('from:"" before:notadate "unterminated')
    expect(q.from).toBeUndefined()
    expect(q.terms.join(' ')).toContain('before:notadate')
    expect(() => parseSearchQuery('(((("')).not.toThrow()
    expect(parseSearchQuery('').terms).toEqual([])
  })

  it('builds safe FTS5 match expressions', () => {
    const q = parseSearchQuery('hello "two words" from:alice@x.test')
    const match = toFtsMatch(q)
    expect(match).toContain('"two words"')
    expect(match).toContain('from_text:"alice@x.test"')
    expect(match).toContain('AND')
    expect(toFtsMatch(parseSearchQuery('"quote"')).startsWith('"quote"')).toBe(true)
    expect(hasTextFilter(q)).toBe(true)
    expect(hasTextFilter(parseSearchQuery('is:unread'))).toBe(false)
  })

  it('parses relative dates deterministically', () => {
    const now = Date.UTC(2024, 5, 10, 12)
    expect(parseDateToken('today', now)).toBe(Date.UTC(2024, 5, 10))
    expect(parseDateToken('yesterday', now)).toBe(Date.UTC(2024, 5, 9))
    expect(parseDateToken('2024-02-30', now)).toBe(Date.UTC(2024, 2, 1))
    expect(parseDateToken('nope', now)).toBeNull()
  })
})

describe('address and header parsing', () => {
  it('parses quoted names, angle addresses and lists', () => {
    const list = parseAddressList('"Doe, Jane" <jane@x.test>, bob@y.test, Not An Address')
    expect(list).toHaveLength(2)
    expect(list[0]).toEqual({ name: 'Doe, Jane', address: 'jane@x.test' })
    expect(list[1]).toEqual({ address: 'bob@y.test' })
    expect(formatAddress(list[0])).toBe('Doe, Jane <jane@x.test>')
    expect(isValidAddress('a@b.test')).toBe(true)
    expect(isValidAddress('a@b')).toBe(false)
  })

  it('decodes RFC 2047 words', () => {
    expect(decodeMimeWords('=?UTF-8?B?SsO2cmc=?=')).toBe('Jörg')
    expect(decodeMimeWords('plain')).toBe('plain')
  })

  it('reads only the topmost Authentication-Results', () => {
    const headers = {
      'authentication-results': ['mx.test; spf=pass; dkim=fail; dmarc=fail'],
      'x-spam-flag': ['YES']
    }
    expect(parseAuthenticationResults(headers)).toEqual({ spf: 'pass', dkim: 'fail', dmarc: 'fail' })
    expect(providerSpamSignal(headers)).toBe('spam')
    expect(parseAuthenticationResults({})).toEqual({})
    expect(listIdValue({ 'list-id': ['News <news.example.com>'] })).toBe('news.example.com')
  })

  it('parses List-Unsubscribe variants (RFC 2369 / 8058)', () => {
    expect(
      parseListUnsubscribe({
        'list-unsubscribe': ['<https://x.test/u?a=1>, <mailto:u@x.test?subject=unsub>'],
        'list-unsubscribe-post': ['List-Unsubscribe=One-Click']
      })
    ).toMatchObject({ available: true, oneClick: true, https: 'https://x.test/u?a=1' })

    expect(
      parseListUnsubscribe({
        'list-unsubscribe': ['<mailto:u@x.test>']
      })
    ).toMatchObject({ available: true, oneClick: false, mailto: 'mailto:u@x.test' })

    expect(parseListUnsubscribe({})).toMatchObject({ available: false })
    expect(parseListUnsubscribe({ 'list-unsubscribe': ['<http://insecure.test/u>'] })).toMatchObject({
      available: false
    })
    expect(parseListUnsubscribe({ 'list-unsubscribe': ['garbage'] })).toMatchObject({ available: false })
  })
})

describe('inline image classification', () => {
  const base = { filename: 'photo.jpg', mimeType: 'image/jpeg', size: 200_000 }

  it('keeps documents and explicitly attached images visible', () => {
    expect(classifyAttachment({ filename: 'report.pdf', mimeType: 'application/pdf', size: 9000 })).toBe('attachment')
    expect(
      classifyAttachment({ ...base, contentId: 'x', disposition: 'attachment' })
    ).toBe('attachment')
    expect(classifyAttachment({ ...base, size: 2 * 1024 * 1024, contentId: 'x' })).toBe('attachment')
  })

  it('hides small cid, related and Outlook image parts', () => {
    expect(classifyAttachment({ filename: 'logo.png', mimeType: 'image/png', size: 8000 })).toBe('inline')
    expect(classifyAttachment({ ...base, size: 30_000, contentId: 'x' })).toBe('inline')
    expect(classifyAttachment({ ...base, size: 30_000, related: true })).toBe('inline')
    expect(classifyAttachment({ ...base, size: 30_000, disposition: 'inline' })).toBe('inline')
    expect(classifyAttachment({ filename: 'image007.png', mimeType: 'image/png', size: 60_000 })).toBe('inline')
    expect(classifyAttachment({ ...base, size: 5000 })).toBe('inline')
  })

  it('partitions stored metadata and falls back for older rows', () => {
    const result = partitionAttachments([
      { filename: 'report.pdf', mimeType: 'application/pdf', size: 9000 },
      { filename: 'image001.png', mimeType: 'image/png', size: 7000 },
      { filename: 'logo.png', mimeType: 'image/png', size: 4000, kind: 'inline' }
    ])
    expect(result.documents.map((a) => a.filename)).toEqual(['report.pdf'])
    expect(result.inline.map((a) => a.filename)).toEqual(['image001.png', 'logo.png'])
  })
})

describe('attachment assessment and filename sanitizing', () => {
  it('flags executables and MIME mismatches', () => {
    expect(isExecutableAttachment('invoice.exe', 'application/pdf')).toBe(true)
    expect(assessAttachment('a.pdf', 'application/pdf', 'image/png').mismatch).toBe(true)
    expect(assessAttachment('a.pdf', 'application/pdf', 'application/pdf').warning).toBeUndefined()
    expect(assessAttachment('setup.exe', 'application/octet-stream').warning).toMatch(/run code/)
  })

  it('sanitizes filenames for saving', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('_.._etc_passwd')
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt')
    expect(sanitizeFilename('')).toBe('attachment')
    expect(sanitizeFilename('a'.repeat(400) + '.pdf').length).toBeLessThanOrEqual(180)
  })
})

describe('tag search token', () => {
  it('parses quoted tag filters without turning them into FTS text', () => {
    const query = parseSearchQuery('tag:"Needs reply" is:unread')
    expect(query.tags).toEqual(['Needs reply'])
    expect(query.unread).toBe(true)
    expect(hasTextFilter(query)).toBe(false)
    expect(toFtsMatch(query)).toBe('')
  })

  it('supports multiple tags and the plural alias', () => {
    const query = parseSearchQuery('tag:work tags:2024')
    expect(query.tags).toEqual(['work', '2024'])
  })
})
