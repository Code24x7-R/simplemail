import type { MockMailbox, MockImapServer } from './mock-imap'

const CRLF = '\r\n'

function message(headers: string[], body: string): string {
  return `${headers.join(CRLF)}${CRLF}${CRLF}${body}`
}

export const RAW_FIXTURES = {
  welcome: message(
    [
      'From: SimpleMail Team <hello@simplemail.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: Welcome to SimpleMail',
      'Date: Mon, 01 Jan 2024 09:00:00 +0000',
      'Message-ID: <welcome@simplemail.test>',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8'
    ],
    '<html><body><h1>Welcome</h1><p>This is a calm, safe inbox.</p><img src="cid:logo@simplemail.test" alt="logo"></body></html>'
  ),
  lunch: message(
    [
      'From: Alice <alice@friend.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: Lunch tomorrow?',
      'Date: Tue, 02 Jan 2024 12:30:00 +0000',
      'Message-ID: <lunch@friend.test>',
      'In-Reply-To: <welcome@simplemail.test>',
      'References: <welcome@simplemail.test>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8'
    ],
    'Want to grab lunch tomorrow? There is a new place near the office.'
  ),
  receipt: message(
    [
      'From: Shop <orders@shop.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: Your receipt for order #1234',
      'Date: Wed, 03 Jan 2024 15:45:00 +0000',
      'Message-ID: <receipt-1234@shop.test>',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8'
    ],
    '<html><body><p>Thanks for your purchase.</p><p>Payment received: 42.00 EUR</p><p>Order #1234</p></body></html>'
  ),
  newsletter: message(
    [
      'From: Tech News <news@list.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: Weekly roundup: what happened in technology',
      'Date: Thu, 04 Jan 2024 08:00:00 +0000',
      'Message-ID: <news-2024-01@list.test>',
      'List-Id: Tech News <news.example.com>',
      'List-Unsubscribe: <https://list.test/unsubscribe?id=42>, <mailto:unsub@list.test?subject=unsubscribe>',
      'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8'
    ],
    '<html><body><h2>This week in technology</h2><p>Read the latest stories.</p></body></html>'
  ),
  promotion: message(
    [
      'From: Mega Store <deals@megastore.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: 50% off everything - flash sale ends tonight',
      'Date: Fri, 05 Jan 2024 18:00:00 +0000',
      'Message-ID: <sale@megastore.test>',
      'X-Mailer: Mailchimp',
      'List-Unsubscribe: <https://megastore.test/unsubscribe>',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8'
    ],
    '<html><body><h1>Flash sale</h1><img src="https://megastore.test/hero.png" alt="sale"><p>Save 50% with coupon SAVE50. Shop now!</p></body></html>'
  ),
  phishing: message(
    [
      'From: PayPal Security <billing@paypa1-secure.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: Your account will be limited',
      'Date: Sat, 06 Jan 2024 03:12:00 +0000',
      'Message-ID: <phish@paypa1-secure.test>',
      'Authentication-Results: mx.simplemail.test; spf=fail; dkim=fail; dmarc=fail',
      'Reply-To: collect@evil.test',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8'
    ],
    '<html><body><p>Verify now at <a href="https://evil.test/login">https://paypal.com/security</a></p><img src="https://tracker.evil.test/pixel.gif" onerror="alert(1)"><script>alert(2)</script></body></html>'
  ),
  junk: message(
    [
      'From: Winner <winner@spam.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: You have won a prize',
      'Date: Sun, 07 Jan 2024 04:00:00 +0000',
      'Message-ID: <junk@spam.test>',
      'X-Spam-Flag: YES',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8'
    ],
    'Claim your prize now.'
  ),
  sent: message(
    [
      'From: Demo User <demo@simplemail.test>',
      'To: Alice <alice@friend.test>',
      'Subject: Re: Lunch tomorrow?',
      'Date: Tue, 02 Jan 2024 13:00:00 +0000',
      'Message-ID: <sent-lunch@simplemail.test>',
      'In-Reply-To: <lunch@friend.test>',
      'References: <welcome@simplemail.test> <lunch@friend.test>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8'
    ],
    'Sounds good, see you at 12:30.'
  ),
  attachment: message(
    [
      'From: Documents <docs@work.test>',
      'To: Demo User <demo@simplemail.test>',
      'Subject: Your report is attached',
      'Date: Mon, 08 Jan 2024 09:30:00 +0000',
      'Message-ID: <report@work.test>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BOUND"'
    ],
    [
      '--BOUND',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'The report is attached.',
      '--BOUND',
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURlY29kZT4+CnN0cmVhbQp4nDPQM1Qo5ypUMFAwALJMLU31jBQMFPTM9PUMLVOhAgB6oQkuCgplbmRzdHJlYW0KZW5kb2JqCg==',
      '--BOUND--',
      ''
    ].join(CRLF)
  )
}

export interface SeededServer {
  server: MockImapServer
  mailboxes: MockMailbox[]
}

/** Seeds the demo/test mailbox set with deterministic fixtures. */
export async function seedMockMailboxes(server: MockImapServer): Promise<void> {
  server.addMailbox('INBOX', '\\Inbox', 1)
  server.addMailbox('Sent', '\\Sent', 1)
  server.addMailbox('Drafts', '\\Drafts', 1)
  server.addMailbox('Archive', '\\Archive', 1)
  server.addMailbox('Junk', '\\Junk', 1)
  server.addMailbox('Trash', '\\Trash', 1)
  server.addMailbox('Newsletters', undefined, 1)

  await server.addMessage('INBOX', RAW_FIXTURES.welcome, ['\\Seen'], new Date('2024-01-01T09:00:00Z'))
  await server.addMessage('INBOX', RAW_FIXTURES.lunch, [], new Date('2024-01-02T12:30:00Z'))
  await server.addMessage('INBOX', RAW_FIXTURES.receipt, ['\\Seen'], new Date('2024-01-03T15:45:00Z'))
  await server.addMessage('INBOX', RAW_FIXTURES.newsletter, [], new Date('2024-01-04T08:00:00Z'))
  await server.addMessage('INBOX', RAW_FIXTURES.promotion, [], new Date('2024-01-05T18:00:00Z'))
  await server.addMessage('INBOX', RAW_FIXTURES.phishing, [], new Date('2024-01-06T03:12:00Z'))
  await server.addMessage('INBOX', RAW_FIXTURES.attachment, [], new Date('2024-01-08T09:30:00Z'))
  await server.addMessage('Sent', RAW_FIXTURES.sent, ['\\Seen'], new Date('2024-01-02T13:00:00Z'))
  await server.addMessage('Junk', RAW_FIXTURES.junk, ['\\Seen'], new Date('2024-01-07T04:00:00Z'))
}
