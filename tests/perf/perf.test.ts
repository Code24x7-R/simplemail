import { describe, expect, it } from 'vitest'
import { openDatabase } from '@main/db/database'
import { Repository } from '@main/db/repository'
import { suggestFolders } from '@shared/sort/suggest'
import { classifyBulk } from '@shared/sort/classify'
import type { Account, MoveHistoryEntry } from '@shared/types'

const now = Date.UTC(2024, 5, 1)

function report(name: string, ms: number, extra = ''): void {
  process.stdout.write(`PERF ${name}: ${ms.toFixed(1)} ms${extra ? ` (${extra})` : ''}\n`)
}

describe('performance budgets', () => {
  it('suggestFolders stays under 50 ms with 100,000 history rows', () => {
    const history: MoveHistoryEntry[] = []
    for (let i = 0; i < 100_000; i++) {
      history.push({
        accountId: 'a',
        senderKey: i % 500 === 0 ? 'sender:boss@work.test' : `sender:person${i}@test.test`,
        folder: `Folder ${i % 40}`,
        count: 1 + (i % 5),
        lastAt: now - (i % 365) * 86_400_000
      })
    }
    const folders = Array.from({ length: 40 }, (_, i) => `Folder ${i}`)
    const start = performance.now()
    let count = 0
    for (let i = 0; i < 50; i++) {
      count += suggestFolders({
        from: [{ address: 'boss@work.test' }],
        history,
        folders,
        now
      }).length
    }
    const perCall = (performance.now() - start) / 50
    report('suggestFolders/100k', perCall, `${count} suggestions`)
    expect(perCall).toBeLessThan(50)
  })

  it('classifies 5,000 messages quickly without network access', () => {
    const start = performance.now()
    let promotions = 0
    for (let i = 0; i < 5_000; i++) {
      const result = classifyBulk({
        headers: { from: [`Sender ${i} <s${i}@shop.test>`], 'list-unsubscribe': ['<https://shop.test/u>'] },
        subject: i % 2 === 0 ? '50% off everything' : 'Your receipt for order #1',
        bodyText: i % 2 === 0 ? 'Shop now with coupon SAVE50' : 'Payment received. Order #1',
        from: [{ address: `s${i}@shop.test` }]
      })
      if (result.category === 'promotion') promotions += 1
    }
    const elapsed = performance.now() - start
    report('classifyBulk/5000', elapsed, `${promotions} promotions`)
    expect(elapsed).toBeLessThan(10_000)
  })

  it('indexes and searches 100,000 cached messages', () => {
    const db = openDatabase(':memory:', { memory: true })
    const repo = new Repository(db)
    const account: Account = { id: 'a', provider: 'demo', email: 'a@b.test', displayName: 'A', createdAt: 1 }
    repo.upsertAccount(account)
    repo.upsertFolders('a', [
      { accountId: 'a', path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: 'inbox', attributes: [] }
    ])
    const flags = { seen: false, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false }
    const start = performance.now()
    const batch: any[] = []
    for (let i = 1; i <= 100_000; i++) {
      batch.push({
        uid: i,
        messageId: `m${i}@test`,
        subject: i % 1000 === 0 ? 'Quarterly invoice notice' : `Message ${i}`,
        from: [{ name: `Sender ${i % 500}`, address: `sender${i % 500}@test.test` }],
        to: [{ address: 'a@b.test' }],
        date: now - i * 60_000,
        size: 1000,
        flags,
        hasAttachments: i % 7 === 0,
        snippet: i % 1000 === 0 ? 'Please pay the invoice' : 'Regular message body',
        references: [],
        headers: {}
      })
    }
    for (let offset = 0; offset < batch.length; offset += 1000) {
      repo.upsertHeaders('a', 'INBOX', 1, batch.slice(offset, offset + 1000), now)
    }
    const indexed = performance.now() - start
    const searchStart = performance.now()
    const hits = repo.search({ accountId: 'a', match: '"invoice"' })
    const searchMs = performance.now() - searchStart
    report('index/100k', indexed)
    report('search/100k', searchMs, `${hits.length} hits`)
    expect(hits.length).toBe(100)
    expect(searchMs).toBeLessThan(500)
    db.close()
  })
})
