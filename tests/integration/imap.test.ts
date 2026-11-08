import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MockImapServer } from '@main/demo/mock-imap'
import { RAW_FIXTURES, seedMockMailboxes } from '@main/demo/fixtures'
import { ImapProvider } from '@main/mail/imap-provider'
import { parseRawMessage } from '@main/mail/mime'

let server: MockImapServer
let port = 0
const TOKEN = 'test-access-token'

beforeAll(async () => {
  server = new MockImapServer({ user: 'demo@simplemail.test', token: TOKEN })
  await seedMockMailboxes(server)
  const started = await server.start()
  port = started.port
})

afterAll(async () => {
  await server.stop()
})

function provider(): ImapProvider {
  return new ImapProvider({ host: '127.0.0.1', port, secure: false })
}

describe('IMAP integration against the mock server', () => {
  it('authenticates with XOAUTH2 and captures the exact SASL payload', async () => {
    const imap = provider()
    const caps = await imap.connect({
      accountId: 'a1',
      email: 'demo@simplemail.test',
      accessToken: TOKEN
    })
    expect(caps.move).toBe(true)
    expect(caps.uidplus).toBe(true)
    expect(caps.authMechanisms).toContain('AUTH=XOAUTH2')
    expect(server.lastAuthPayload).toBe(`user=demo@simplemail.test\x01auth=Bearer ${TOKEN}\x01\x01`)
    await imap.close()
  })

  it('lists folders with special-use flags and reads mailbox state', async () => {
    const imap = provider()
    await imap.connect({ accountId: 'a1', email: 'demo@simplemail.test', accessToken: TOKEN })
    const folders = await imap.listFolders()
    expect(folders.map((f) => f.path)).toEqual(
      expect.arrayContaining(['INBOX', 'Sent', 'Drafts', 'Junk', 'Trash', 'Archive'])
    )
    expect(folders.find((f) => f.path === 'INBOX')?.specialUse).toBe('inbox')
    const state = await imap.mailboxState('INBOX')
    expect(state.uidValidity).toBe(1)
    expect(state.exists).toBe(7)
    expect(state.uidNext).toBe(8)
    await imap.close()
  })

  it('fetches envelope headers with flags and attachment detection', async () => {
    const imap = provider()
    await imap.connect({ accountId: 'a1', email: 'demo@simplemail.test', accessToken: TOKEN })
    const headers = await imap.fetchHeaders('INBOX', 1, 7)
    expect(headers).toHaveLength(7)
    const welcome = headers.find((h) => h.uid === 1)!
    expect(welcome.subject).toBe('Welcome to SimpleMail')
    expect(welcome.from[0]).toEqual({ name: 'SimpleMail Team', address: 'hello@simplemail.test' })
    expect(welcome.flags.seen).toBe(true)
    const attachment = headers.find((h) => h.uid === 7)!
    expect(attachment.hasAttachments).toBe(true)
    const newsletter = headers.find((h) => h.uid === 4)!
    expect(newsletter.headers['list-id']?.[0]).toContain('news.example.com')
    await imap.close()
  })

  it('fetches a full message and parses MIME attachments', async () => {
    const imap = provider()
    await imap.connect({ accountId: 'a1', email: 'demo@simplemail.test', accessToken: TOKEN })
    const message = await imap.fetchMessage('INBOX', 7)
    expect(message.subject).toBe('Your report is attached')
    expect(message.attachments).toHaveLength(1)
    expect(message.attachments[0].filename).toBe('report.pdf')
    expect(message.attachments[0].declaredMimeType).toContain('application/pdf')
    expect(message.attachments[0].size).toBeGreaterThan(0)
    await imap.close()
  })

  it('sets flags, moves with COPYUID, and expunges via UIDPLUS', async () => {
    const imap = provider()
    await imap.connect({ accountId: 'a1', email: 'demo@simplemail.test', accessToken: TOKEN })
    await imap.setFlags('INBOX', [2], { flagged: true })
    const headers = await imap.fetchHeaders('INBOX', 2, 2)
    expect(headers[0].flags.flagged).toBe(true)

    const moved = await imap.move('INBOX', [2], 'Archive')
    expect(moved.copyUidMap?.length).toBe(1)
    const archive = await imap.fetchHeaders('Archive', 1, 10)
    expect(archive[0].subject).toBe('Lunch tomorrow?')

    await imap.close()
  })

  it('uses OAUTHBEARER when it is the only advertised mechanism', async () => {
    const bearerServer = new MockImapServer({
      user: 'demo@simplemail.test',
      token: TOKEN,
      mechanism: 'OAUTHBEARER'
    })
    await seedMockMailboxes(bearerServer)
    const started = await bearerServer.start()
    const imap = new ImapProvider({ host: '127.0.0.1', port: started.port, secure: false })
    const caps = await imap.connect({ accountId: 'a1', email: 'demo@simplemail.test', accessToken: TOKEN })
    expect(caps.authMechanisms).toContain('AUTH=OAUTHBEARER')
    expect(bearerServer.lastAuthPayload).toContain(`auth=Bearer ${TOKEN}`)
    expect(bearerServer.lastAuthPayload).toContain('n,a=demo@simplemail.test,')
    await imap.close()
    await bearerServer.stop()
  })

  it('rejects an invalid token with an auth error', async () => {
    const imap = provider()
    await expect(
      imap.connect({ accountId: 'a1', email: 'demo@simplemail.test', accessToken: 'wrong' })
    ).rejects.toThrow(/auth/i)
    await imap.close()
  })

  it('separates inline styling images from document attachments', async () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const raw = [
      'From: News <news@list.test>',
      'To: demo@simplemail.test',
      'Subject: Styled newsletter',
      'Message-ID: <styled@list.test>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hello <img src="cid:logo@test"></p>',
      '--B',
      'Content-Type: image/png; name="logo.png"',
      'Content-ID: <logo@test>',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-Transfer-Encoding: base64',
      '',
      png,
      '--B',
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('%PDF-1.4 test').toString('base64'),
      '--B--',
      ''
    ].join(String.fromCharCode(13, 10))
    const parsed = await parseRawMessage(Buffer.from(raw), { uid: 1 })
    expect(parsed.attachments).toHaveLength(2)
    expect(parsed.attachments.map((a) => a.filename)).toEqual(['logo.png', 'report.pdf'])
    expect(parsed.attachments.map((a) => a.kind)).toEqual(['inline', 'attachment'])
    expect(parsed.attachments[0].contentId).toBe('logo@test')
    expect(parsed.hasAttachments).toBe(true)
  })

  it('does not flag an inline-images-only message as having attachments', async () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const raw = [
      'From: News <news@list.test>',
      'To: demo@simplemail.test',
      'Subject: Logo only',
      'Message-ID: <logo-only@list.test>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="B"',
      '',
      '--B',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p><img src="cid:logo@test"></p>',
      '--B',
      'Content-Type: image/png; name="image001.png"',
      'Content-ID: <logo@test>',
      'Content-Disposition: inline; filename="image001.png"',
      'Content-Transfer-Encoding: base64',
      '',
      png,
      '--B--',
      ''
    ].join(String.fromCharCode(13, 10))
    const parsed = await parseRawMessage(Buffer.from(raw), { uid: 2 })
    expect(parsed.attachments[0].kind).toBe('inline')
    expect(parsed.hasAttachments).toBe(false)
  })

  it('parses raw MIME independently of IMAP', async () => {
    const parsed = await parseRawMessage(Buffer.from(RAW_FIXTURES.phishing), { uid: 99 })
    expect(parsed.subject).toBe('Your account will be limited')
    expect(parsed.headers['authentication-results']?.[0]).toContain('dmarc=fail')
    expect(parsed.html).toContain('onerror')
  })
})
