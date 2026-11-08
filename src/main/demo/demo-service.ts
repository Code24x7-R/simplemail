import { MockImapServer } from './mock-imap'
import { MockSmtpServer } from './mock-smtp'
import { seedMockMailboxes } from './fixtures'
import type { Endpoint } from '../mail/endpoints'

/**
 * In-process demo services. Only started when SIMPLEMAIL_DEMO=1; they never
 * contact the network and use the same mock protocol servers as the tests.
 */
export class DemoRuntime {
  readonly email = 'demo@simplemail.test'
  readonly token = 'demo-token'
  readonly imap = new MockImapServer({ user: this.email, token: this.token })
  readonly smtp = new MockSmtpServer(this.email)
  endpoints: { imap: Endpoint; smtp: Endpoint } | null = null

  async start(): Promise<void> {
    await seedMockMailboxes(this.imap)
    const imapPort = await this.imap.start()
    const smtpPort = await this.smtp.start()
    this.smtp.setToken(this.token)
    this.endpoints = {
      imap: { host: '127.0.0.1', port: imapPort.port, secure: false },
      smtp: { host: '127.0.0.1', port: smtpPort.port, secure: false, requireTls: false }
    }
  }

  async stop(): Promise<void> {
    await this.imap.stop()
    await this.smtp.stop()
  }
}
