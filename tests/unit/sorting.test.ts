import { describe, expect, it } from 'vitest'
import { classifyBulk } from '@shared/sort/classify'
import { assessSender, isLookalikeDomain } from '@shared/sort/assess'
import { recordMove, suggestFolders } from '@shared/sort/suggest'
import { checkUnsubscribeUrl, isBlockedIp, parseMailtoUnsubscribe } from '@shared/sort/network-guard'
import type { MoveHistoryEntry } from '@shared/types'
import type { HeaderMap } from '@shared/mail/headers'

const now = Date.UTC(2024, 5, 1)

describe('classifyBulk', () => {
  const cases: Array<{ name: string; headers: HeaderMap; subject: string; body: string; expected: string }> = [
    {
      name: 'order receipt',
      headers: { from: ['Shop <orders@shop.test>'] },
      subject: 'Your receipt for order #1234',
      body: 'Thanks for your purchase. Payment received.',
      expected: 'transactional'
    },
    {
      name: 'shipping update',
      headers: { from: ['Shop <ship@shop.test>'] },
      subject: 'Your order has shipped',
      body: 'Tracking number: 1Z999. Out for delivery soon.',
      expected: 'transactional'
    },
    {
      name: 'security code',
      headers: { from: ['Bank <security@bank.test>'] },
      subject: 'Your security code',
      body: 'Use verification code 123456 to sign in.',
      expected: 'transactional'
    },
    {
      name: 'password reset',
      headers: { from: ['Service <no-reply@service.test>'] },
      subject: 'Reset your password',
      body: 'Click to reset your password. This link expires in 1 hour.',
      expected: 'transactional'
    },
    {
      name: 'newsletter list',
      headers: {
        'from': ['News <news@list.test>'],
        'list-id': ['News <news.example.com>'],
        'list-unsubscribe': ['<https://list.test/u>']
      },
      subject: 'Weekly roundup',
      body: 'This week in technology.',
      expected: 'subscription'
    },
    {
      name: 'promotion',
      headers: { 'from': ['Shop <deals@shop.test>'], 'x-mailer': ['Mailchimp'] },
      subject: '50% off everything — sale ends tonight',
      body: 'Shop now and save. Use coupon SAVE50.',
      expected: 'promotion'
    },
    {
      name: 'automated alert',
      headers: { 'from': ['Monitor <alerts@monitor.test>'], 'auto-submitted': ['auto-generated'] },
      subject: 'Service alert',
      body: 'Your service had an alert.',
      expected: 'notification'
    },
    {
      name: 'personal',
      headers: { from: ['Alice <alice@friend.test>'] },
      subject: 'Lunch tomorrow?',
      body: 'Want to grab lunch?',
      expected: 'personal'
    },
    {
      name: 'ambiguous stays personal',
      headers: { 'from': ['Someone <x@y.test>'], 'list-unsubscribe': ['<https://y.test/u>'] },
      subject: 'Hello',
      body: 'Just checking in.',
      expected: 'personal'
    }
  ]

  for (const c of cases) {
    it(`classifies ${c.name} as ${c.expected}`, () => {
      const result = classifyBulk({
        headers: c.headers,
        subject: c.subject,
        bodyText: c.body,
        from: [{ address: c.headers.from?.[0].match(/<([^>]+)>/)?.[1] ?? 'x@y.test' }]
      })
      expect(result.category).toBe(c.expected)
      expect(result.confidence).toBeGreaterThan(0.5)
      expect(result.signals.length).toBeGreaterThan(0)
    })
  }

  it('never classifies a receipt or security code as promotion', () => {
    const receipts = [
      { subject: 'Your receipt — 20% off voucher included', body: 'Order #9 payment received' },
      { subject: 'Security code', body: 'Your verification code is 123456. Save 20% next time!' }
    ]
    for (const r of receipts) {
      const result = classifyBulk({
        headers: { from: ['x@y.test'] },
        subject: r.subject,
        bodyText: r.body,
        from: [{ address: 'x@y.test' }]
      })
      expect(result.category).toBe('transactional')
    }
  })
})

describe('assessSender', () => {
  it('flags authentication failures and spoofed display names', () => {
    const assessment = assessSender({
      headers: {
        'authentication-results': ['mx; spf=fail; dkim=fail; dmarc=fail'],
        'from': ['PayPal Security <support@paypa1-secure.test>']
      },
      from: [{ name: 'PayPal Security', address: 'support@paypa1-secure.test' }]
    })
    expect(assessment.severity).toBe('high')
    expect(assessment.reasons.map((r) => r.code)).toContain('dmarc_fail')
    expect(assessment.reasons.map((r) => r.code)).toContain('lookalike_domain')
  })

  it('treats missing authentication as unknown, not failure', () => {
    const assessment = assessSender({
      headers: { from: ['Alice <alice@friend.test>'] },
      from: [{ name: 'Alice', address: 'alice@friend.test' }]
    })
    expect(assessment.severity).toBe('info')
    expect(assessment.reasons).toHaveLength(0)
  })

  it('reports reply-to mismatches and link mismatches', () => {
    const assessment = assessSender({
      headers: { 'from': ['Bank <info@bank.test>'], 'reply-to': ['collect@evil.test'] },
      from: [{ name: 'Bank', address: 'info@bank.test' }],
      linkMismatches: [{ text: 'bank.test', href: 'https://evil.test/login' }]
    })
    expect(assessment.severity).toBe('warn')
    expect(assessment.reasons.map((r) => r.code)).toEqual(['reply_to_mismatch', 'link_mismatch'])
  })

  it('detects punycode and homoglyph lookalikes', () => {
    expect(isLookalikeDomain('xn--pypal-4ve.com')).toBe(true)
    expect(isLookalikeDomain('paypa1.com')).toBe(true)
    expect(isLookalikeDomain('paypal.com')).toBe(false)
    expect(isLookalikeDomain('example.com')).toBe(false)
  })

  it('flags provider spam headers and display-name addresses', () => {
    const assessment = assessSender({
      headers: { 'x-spam-flag': ['YES'], 'from': ['"billing@bank.test" <x@evil.test>'] },
      from: [{ name: 'billing@bank.test', address: 'x@evil.test' }]
    })
    expect(assessment.reasons.map((r) => r.code)).toContain('provider_spam')
    expect(assessment.reasons.map((r) => r.code)).toContain('display_name_address')
  })
})

describe('suggestFolders', () => {
  const history = (): MoveHistoryEntry[] => [
    { accountId: 'a', senderKey: 'sender:boss@work.test', folder: 'Work', count: 5, lastAt: now - 86_400_000 },
    { accountId: 'a', senderKey: 'sender:boss@work.test', folder: 'Archive', count: 1, lastAt: now - 86_400_000 },
    { accountId: 'a', senderKey: 'list:news.example.com', folder: 'Newsletters', count: 4, lastAt: now - 86_400_000 }
  ]

  it('suggests folders with reasons and confidence', () => {
    const result = suggestFolders({
      from: [{ address: 'boss@work.test' }],
      history: history(),
      folders: ['Work', 'Archive', 'Newsletters'],
      now
    })
    expect(result[0].folder).toBe('Work')
    expect(result[0].reason).toMatch(/moved 5 messages/)
    expect(result[0].confidence).toBeGreaterThan(0.5)
  })

  it('requires at least two prior moves', () => {
    const result = suggestFolders({
      from: [{ address: 'once@work.test' }],
      history: [
        { accountId: 'a', senderKey: 'sender:once@work.test', folder: 'Work', count: 1, lastAt: now }
      ],
      folders: ['Work'],
      now
    })
    expect(result).toHaveLength(0)
  })

  it('uses List-Id history and thread folders', () => {
    const result = suggestFolders({
      from: [{ address: 'news@news.test' }],
      listId: 'news.example.com',
      history: history(),
      folders: ['Newsletters', 'Chats'],
      threadFolders: ['Chats'],
      now
    })
    expect(result.map((r) => r.folder)).toContain('Newsletters')
    expect(result.map((r) => r.folder)).toContain('Chats')
    expect(result.find((r) => r.folder === 'Chats')?.reason).toMatch(/conversation/)
  })

  it('never suggests Junk/Trash from content signals only', () => {
    const result = suggestFolders({
      from: [{ address: 'x@y.test' }],
      history: [],
      folders: ['Junk', 'Trash'],
      threadFolders: ['Junk', 'Trash'],
      now
    })
    expect(result).toHaveLength(0)
  })

  it('decays old evidence', () => {
    const fresh = suggestFolders({
      from: [{ address: 'a@b.test' }],
      history: [{ accountId: 'a', senderKey: 'sender:a@b.test', folder: 'X', count: 3, lastAt: now }],
      folders: ['X'],
      now
    })
    const old = suggestFolders({
      from: [{ address: 'a@b.test' }],
      history: [{ accountId: 'a', senderKey: 'sender:a@b.test', folder: 'X', count: 3, lastAt: now - 900 * 86_400_000 }],
      folders: ['X'],
      now,
      minConfidence: 0.05
    })
    expect(fresh[0].confidence).toBeGreaterThan(old[0].confidence)
  })

  it('records moves with bounded counts', () => {
    let history: MoveHistoryEntry[] = []
    for (let i = 0; i < 600; i++) {
      history = recordMove(history, 'a', { senderKey: 'sender:a@b.test', folder: 'X', at: now }, now)
    }
    expect(history[0].count).toBe(500)
  })
})

describe('unsubscribe network guard', () => {
  const resolver = (addresses: Array<[string, string]>) => ({
    async lookup(hostname: string) {
      const hit = addresses.find(([h]) => h === hostname)
      if (!hit) throw new Error('ENOTFOUND')
      return [{ address: hit[1], family: 4 }]
    }
  })

  it('blocks private, loopback and metadata addresses', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1']) {
      expect(isBlockedIp(ip)).toBe(true)
    }
    expect(isBlockedIp('93.184.216.34')).toBe(false)
    await expect(
      checkUnsubscribeUrl('https://metadata.test/u', resolver([['metadata.test', '169.254.169.254']]))
    ).resolves.toMatchObject({ allowed: false })
    await expect(
      checkUnsubscribeUrl('https://internal.test/u', resolver([['internal.test', '10.0.0.5']]))
    ).resolves.toMatchObject({ allowed: false })
  })

  it('requires HTTPS and no credentials', async () => {
    await expect(checkUnsubscribeUrl('http://x.test/u', resolver([['x.test', '1.1.1.1']]))).resolves.toMatchObject({ allowed: false })
    await expect(checkUnsubscribeUrl('https://u:p@x.test/u', resolver([['x.test', '1.1.1.1']]))).resolves.toMatchObject({ allowed: false })
    await expect(checkUnsubscribeUrl('https://localhost/u', resolver([]))).resolves.toMatchObject({ allowed: false })
    await expect(checkUnsubscribeUrl('https://x.test/u', resolver([['x.test', '1.1.1.1']]))).resolves.toMatchObject({ allowed: true })
  })

  it('rejects failed DNS lookups', async () => {
    await expect(checkUnsubscribeUrl('https://nope.test/u', resolver([]))).resolves.toMatchObject({
      allowed: false,
      reason: 'DNS lookup failed'
    })
  })

  it('parses mailto unsubscribe URIs', () => {
    expect(parseMailtoUnsubscribe('mailto:u@x.test?subject=unsubscribe&body=please')).toEqual({
      to: ['u@x.test'],
      subject: 'unsubscribe',
      body: 'please'
    })
    expect(parseMailtoUnsubscribe('https://x.test')).toBeNull()
    expect(parseMailtoUnsubscribe('mailto:not-an-email')).toBeNull()
  })
})
