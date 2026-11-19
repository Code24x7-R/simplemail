import { SMTPServer } from 'smtp-server'
import { simpleParser } from 'mailparser'

export interface ReceivedSmtpMessage {
  raw: Buffer
  from: string
  /** SMTP envelope RCPT TO addresses (includes Bcc recipients). */
  envelopeTo: string[]
  to: string[]
  subject: string
  /** DSN parameters requested by the client, when the server advertises DSN. */
  dsn?: { ret?: string; notify?: string[] }
}

export interface MockSmtpOptions {
  /** Advertise the RFC 3461 DSN extension so delivery-receipt requests arrive. */
  deliveryReceipts?: boolean
}

/**
 * Local SMTP server for integration tests and demo mode. Accepts XOAUTH2
 * bearer tokens issued by the mock OAuth server or demo account.
 */
export class MockSmtpServer {
  private server: SMTPServer | null = null
  readonly messages: ReceivedSmtpMessage[] = []
  readonly authLog: Array<{ method: string; user?: string; tokenPresent: boolean }> = []
  private token = 'demo-token'

  constructor(
    private readonly user = 'demo@simplemail.test',
    private readonly options: MockSmtpOptions = {}
  ) {}

  setToken(token: string): void {
    this.token = token
  }

  async start(port = 0): Promise<{ port: number }> {
    this.server = new SMTPServer({
      secure: false,
      authOptional: false,
      allowInsecureAuth: true,
      disableReverseLookup: true,
      hideDSN: !this.options.deliveryReceipts,
      logger: false,
      authMethods: ['XOAUTH2', 'OAUTHBEARER', 'PLAIN', 'LOGIN'],
      onAuth: (auth, _session, callback) => {
        this.authLog.push({
          method: auth.method,
          user: auth.username,
          tokenPresent: Boolean(auth.accessToken || auth.password)
        })
        const token = auth.accessToken ?? auth.password ?? ''
        if ((auth.username === this.user || auth.username === 'demo@simplemail.test') && token === this.token) {
          return callback(null, { user: auth.username ?? this.user })
        }
        const err = new Error('Invalid credentials') as Error & { responseCode?: number }
        err.responseCode = 535
        return callback(err)
      },
      onData: (stream, session, callback) => {
        const chunks: Buffer[] = []
        const mailDsn = session.envelope.dsn
        const rcptDsn = session.envelope.rcptTo[0]?.dsn
        const dsn =
          mailDsn?.ret || rcptDsn?.notify?.length
            ? {
                ...(mailDsn?.ret ? { ret: mailDsn.ret } : {}),
                ...(rcptDsn?.notify?.length ? { notify: rcptDsn.notify } : {})
              }
            : undefined
        stream.on('data', (chunk: Buffer) => chunks.push(chunk))
        stream.on('end', () => {
          const raw = Buffer.concat(chunks)
          void simpleParser(raw)
            .then((parsed) => {
              const to = (parsed.to ? (Array.isArray(parsed.to) ? parsed.to : [parsed.to]) : [])
                .flatMap((group) => group.value.map((v) => ('address' in v ? v.address ?? '' : '')))
                .filter(Boolean)
              this.messages.push({
                raw,
                from: parsed.from?.value[0]?.address ?? '',
                envelopeTo: session.envelope.rcptTo.map((recipient) => recipient.address),
                to,
                subject: parsed.subject ?? '',
                ...(dsn ? { dsn } : {})
              })
              callback()
            })
            .catch(() => callback(new Error('Invalid message')))
        })
      }
    })
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject)
      this.server?.listen(port, '127.0.0.1', () => resolve())
    })
    const address = this.server.server.address()
    if (typeof address === 'string' || !address) throw new Error('Mock SMTP failed to bind')
    return { port: address.port }
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve()
      this.server.close(() => resolve())
    })
    this.server = null
  }
}
