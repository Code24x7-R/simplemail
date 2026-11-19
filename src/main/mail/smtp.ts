import { createTransport } from 'nodemailer'
import type { OutgoingMessage, TokenSet } from '@shared/types'
import { composeRawMessage } from './mime'
import type { Endpoint } from './endpoints'

export interface SmtpAuthProvider {
  getToken(): Promise<TokenSet>
  refresh(): Promise<TokenSet>
}

export interface SmtpClientOptions {
  authType?: 'oauth2' | 'password'
}

export class SmtpSendError extends Error {
  constructor(
    message: string,
    public readonly authFailure: boolean
  ) {
    super(message)
    this.name = 'SmtpSendError'
  }
}

function isAuthFailure(err: unknown): boolean {
  const e = err as { responseCode?: number; code?: string; response?: string }
  return (
    e?.responseCode === 535 ||
    e?.code === 'EAUTH' ||
    /auth|credential|token/i.test(e?.response ?? '')
  )
}

/**
 * SMTP with XOAUTH2 (MAIL-06) or password auth for generic IMAP accounts. A
 * token that expires mid-send is refreshed and the send is retried exactly once.
 */
export class SmtpClient {
  constructor(
    private readonly endpoint: Endpoint,
    private readonly auth: SmtpAuthProvider,
    private readonly logger?: { info(msg: string, meta?: Record<string, unknown>): void; warn(msg: string, meta?: Record<string, unknown>): void },
    private readonly options: SmtpClientOptions = {}
  ) {}

  private transporter(token: TokenSet, user: string) {
    return createTransport({
      host: this.endpoint.host,
      port: this.endpoint.port,
      secure: this.endpoint.secure,
      requireTLS: this.endpoint.requireTls ?? !this.endpoint.secure,
      ignoreTLS: this.endpoint.requireTls === false,
      auth:
        this.options.authType === 'password'
          ? { user, pass: token.accessToken }
          : { type: 'OAuth2', user, accessToken: token.accessToken },
      tls: { rejectUnauthorized: process.env.SIMPLEMAIL_ALLOW_INSECURE_TLS !== '1' },
      connectionTimeout: 30_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000
    })
  }

  /** Confirms TLS and credentials without sending a message. */
  async verify(user: string): Promise<void> {
    const token = await this.auth.getToken()
    const transport = this.transporter(token, user)
    try {
      await transport.verify()
    } finally {
      transport.close()
    }
  }

  async send(message: OutgoingMessage, fromUser: string): Promise<{ messageId: string; raw: Uint8Array }> {
    const raw = message.raw
      ? Buffer.from(message.raw)
      : await composeRawMessage({
          from: message.from.address,
          to: message.to.map((a) => a.address),
          cc: message.cc?.map((a) => a.address),
          bcc: message.bcc?.map((a) => a.address),
          subject: message.subject,
          text: message.text,
          html: message.html,
          inReplyTo: message.inReplyTo,
          references: message.references,
          headers: message.headers,
          attachments: message.attachments
        })
    const envelope = {
      from: message.from.address,
      to: [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])].map((a) => a.address),
      // RFC 3461: ask for a success/failure/delay report. Nodemailer only sends
      // these parameters when the server advertises the DSN extension.
      ...(message.deliveryReceipt
        ? { dsn: { ret: 'HDRS' as const, notify: ['SUCCESS', 'FAILURE', 'DELAY'] as const } }
        : {})
    }
    const attempt = async (token: TokenSet): Promise<string> => {
      const transport = this.transporter(token, fromUser)
      try {
        const info = await transport.sendMail({ envelope, raw })
        return info.messageId ?? ''
      } finally {
        transport.close()
      }
    }

    const first = await this.auth.getToken()
    try {
      const messageId = await attempt(first)
      return { messageId, raw }
    } catch (err) {
      if (!isAuthFailure(err)) {
        throw new SmtpSendError(err instanceof Error ? err.message : 'SMTP send failed', false)
      }
      this.logger?.warn('SMTP auth failed mid-send; refreshing token once')
      try {
        const refreshed = await this.auth.refresh()
        const messageId = await attempt(refreshed)
        return { messageId, raw }
      } catch (retryErr) {
        throw new SmtpSendError(
          retryErr instanceof Error ? retryErr.message : 'SMTP send failed after token refresh',
          isAuthFailure(retryErr)
        )
      }
    }
  }
}
