import type { Account } from '@shared/types'
import { PROVIDERS } from '@shared/oauth/providers'

export interface Endpoint {
  host: string
  port: number
  secure: boolean
  /** SMTP only: require STARTTLS (defaults to !secure). */
  requireTls?: boolean
}

export interface AccountEndpoints {
  imap: Endpoint
  smtp: Endpoint
}

function env(name: string): string | undefined {
  return process.env[`SIMPLEMAIL_${name}`]
}

function envPort(name: string, fallback: number): number {
  const value = Number(env(name))
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Real provider endpoints with environment overrides for the local mock
 * servers used by integration tests and demo mode.
 */
export function endpointsFor(account: Account, demo?: AccountEndpoints): AccountEndpoints {
  if (account.provider === 'demo') {
    if (!demo) throw new Error('Demo account endpoints are not available')
    return demo
  }
  const config = PROVIDERS[account.provider]
  return {
    imap: {
      host: env('IMAP_HOST') ?? config.imapHost,
      port: envPort('IMAP_PORT', config.imapPort),
      secure: env('IMAP_SECURE') ? env('IMAP_SECURE') === '1' : config.imapPort === 993
    },
    smtp: {
      host: env('SMTP_HOST') ?? config.smtpHost,
      port: envPort('SMTP_PORT', config.smtpPort),
      secure: env('SMTP_SECURE') ? env('SMTP_SECURE') === '1' : config.smtpPort === 465
    }
  }
}
