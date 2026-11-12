import { describe, expect, it } from 'vitest'
import { parseReadReceiptRequest } from '@shared/mail/headers'
import { composeDispositionNotification } from '@main/mail/mime'

describe('read receipt requests', () => {
  it('detects the standard Disposition-Notification-To header', () => {
    expect(
      parseReadReceiptRequest({ 'disposition-notification-to': ['Alice <alice@example.test>'] })
    ).toEqual({ requested: true, to: 'alice@example.test' })
  })

  it('accepts the non-standard Return-Receipt-To but flags it', () => {
    expect(parseReadReceiptRequest({ 'return-receipt-to': ['bob@example.test'] })).toEqual({
      requested: true,
      to: 'bob@example.test',
      nonStandard: true
    })
  })

  it('does not invent a request from unrelated or malformed headers', () => {
    expect(parseReadReceiptRequest({})).toEqual({ requested: false })
    expect(
      parseReadReceiptRequest({ 'disposition-notification-to': ['not an address'] })
    ).toEqual({ requested: true })
  })
})

describe('disposition notification report', () => {
  it('builds a multipart/report MDN with the required fields', () => {
    const raw = composeDispositionNotification({
      from: 'me@example.test',
      to: 'alice@example.test',
      subject: 'Read receipt: Hello',
      originalMessageId: 'original-1@example.test',
      originalSubject: 'Hello',
      originalDate: Date.UTC(2024, 0, 1)
    }).toString('utf8')
    expect(raw).toContain('Content-Type: multipart/report; report-type=disposition-notification')
    expect(raw).toContain('Content-Type: message/disposition-notification')
    expect(raw).toContain('Final-Recipient: rfc822; alice@example.test')
    expect(raw).toContain('Original-Message-ID: <original-1@example.test>')
    expect(raw).toContain('Disposition: manual-action/MDN-sent-manually; displayed')
    expect(raw).toContain('Auto-Submitted: auto-replied')
    expect(raw).not.toMatch(/[\r\n]Bcc:/)
  })

  it('strips header injection attempts from subjects', () => {
    const raw = composeDispositionNotification({
      from: 'me@example.test',
      to: 'alice@example.test',
      subject: 'Hi\r\nBcc: victim@example.test',
      originalMessageId: '',
      originalSubject: 'Hi',
      originalDate: 0
    }).toString('utf8')
    expect(raw).not.toContain('\r\nBcc:')
  })
})
