import { describe, expect, it } from 'vitest'
import { composeRawMessage } from '@main/mail/mime'

const base = {
  from: 'me@example.test',
  to: ['alice@example.test'],
  cc: ['carol@example.test'],
  bcc: ['hidden@example.test'],
  subject: 'Blind copy',
  text: 'Body'
}

describe('composeRawMessage Bcc handling', () => {
  it('omits the Bcc header from a message that will be sent', async () => {
    const raw = (await composeRawMessage(base)).toString('utf8')
    expect(raw).toContain('To: alice@example.test')
    expect(raw).toContain('Cc: carol@example.test')
    expect(raw).not.toMatch(/^Bcc:/im)
    expect(raw).not.toContain('hidden@example.test')
  })

  it('keeps the Bcc header in a saved draft so it can be reopened', async () => {
    const raw = (await composeRawMessage({ ...base, keepBcc: true })).toString('utf8')
    expect(raw).toMatch(/^Bcc: hidden@example\.test/im)
  })
})
