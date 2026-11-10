import { describe, expect, it } from 'vitest'
import { endpointsFor } from '@main/mail/endpoints'
import type { Account } from '@shared/types'

const imapAccount: Account = {
  id: 'imap1',
  provider: 'imap',
  email: 'user@example.test',
  displayName: 'User',
  createdAt: 1,
  username: 'user@example.test',
  imap: { host: 'imap.example.test', port: 143, secure: false },
  smtp: { host: 'smtp.example.test', port: 587, secure: false }
}

describe('endpointsFor', () => {
  it('uses per-account servers and enforces STARTTLS on non-secure ports', () => {
    expect(endpointsFor(imapAccount)).toEqual({
      imap: { host: 'imap.example.test', port: 143, secure: false, requireTls: true },
      smtp: { host: 'smtp.example.test', port: 587, secure: false, requireTls: true }
    })
  })

  it('supports implicit TLS ports without STARTTLS', () => {
    const secureAccount: Account = {
      ...imapAccount,
      imap: { host: 'imap.example.test', port: 993, secure: true },
      smtp: { host: 'smtp.example.test', port: 465, secure: true }
    }
    const endpoints = endpointsFor(secureAccount)
    expect(endpoints.imap.secure).toBe(true)
    expect(endpoints.imap.requireTls).toBe(false)
    expect(endpoints.smtp.secure).toBe(true)
    expect(endpoints.smtp.requireTls).toBe(false)
  })

  it('rejects a password account without server settings', () => {
    expect(() =>
      endpointsFor({ ...imapAccount, imap: undefined, smtp: undefined })
    ).toThrow(/server settings/i)
  })
})
