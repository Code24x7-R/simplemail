import { describe, expect, it, vi } from 'vitest'

interface SentMailOptions {
  envelope: {
    from: string
    to: string[]
    dsn?: { ret?: string; notify?: readonly string[] }
  }
}

const smtpMock = vi.hoisted(() => {
  const sendMail = vi.fn(async (_options: SentMailOptions) => ({ messageId: 'mock-message-id' }))
  const close = vi.fn()
  const verify = vi.fn(async () => true)
  const createTransport = vi.fn(() => ({ sendMail, close, verify }))
  return { sendMail, close, verify, createTransport }
})

vi.mock('nodemailer', () => ({ createTransport: smtpMock.createTransport }))

import { SmtpClient } from '@main/mail/smtp'
import type { TokenSet } from '@shared/types'

const token = (value = 'token-1'): TokenSet => ({
  accessToken: value,
  expiresAt: Date.now() + 3_600_000
})

function client(): SmtpClient {
  return new SmtpClient({ host: 'smtp.test', port: 587, secure: false }, {
    getToken: async () => token(),
    refresh: async () => token('token-2')
  })
}

function message(extra: Record<string, unknown> = {}) {
  return {
    accountId: 'a1',
    from: { address: 'me@example.test', name: 'Me' },
    to: [{ address: 'you@example.test' }],
    subject: 'Hello',
    text: 'Body',
    ...extra
  }
}

describe('delivery receipts (DSN, RFC 3461)', () => {
  it('asks the SMTP server for success, failure and delay reports only when requested', async () => {
    await client().send(message({ deliveryReceipt: true }), 'me@example.test')
    const withDsn = smtpMock.sendMail.mock.calls[0]![0]
    expect(withDsn.envelope.dsn).toEqual({
      ret: 'HDRS',
      notify: ['SUCCESS', 'FAILURE', 'DELAY']
    })

    smtpMock.sendMail.mockClear()
    await client().send(message(), 'me@example.test')
    const withoutDsn = smtpMock.sendMail.mock.calls[0]![0]
    expect(withoutDsn.envelope.dsn).toBeUndefined()
  })
})
