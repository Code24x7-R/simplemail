import { z } from 'zod'
import type { OAuthProviderId, ProviderId } from '../types'

export const oauthProviderIdSchema = z.enum(['google', 'microsoft'])
export const providerIdSchema = z.enum(['google', 'microsoft', 'imap', 'demo'])

export const providerConfigSchema = z.object({
  id: oauthProviderIdSchema,
  label: z.string(),
  issuer: z.string().url(),
  imapHost: z.string(),
  imapPort: z.number().int().positive(),
  smtpHost: z.string(),
  smtpPort: z.number().int().positive(),
  scopes: z.array(z.string()).min(1),
  /** Scopes without which the account cannot read/send mail. */
  requiredScopes: z.array(z.string()).default([]),
  /** Microsoft multi-tenant default; ignored by other providers. */
  tenant: z.string().optional()
})

export type ProviderConfig = z.infer<typeof providerConfigSchema>

export const PROVIDERS: Record<OAuthProviderId, ProviderConfig> = {
  google: {
    id: 'google',
    label: 'Google',
    issuer: 'https://accounts.google.com',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    scopes: [
      'openid',
      'email',
      'profile',
      'https://mail.google.com/'
    ],
    requiredScopes: ['https://mail.google.com/']
  },
  microsoft: {
    id: 'microsoft',
    label: 'Microsoft',
    issuer: 'https://login.microsoftonline.com/common/v2.0',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    tenant: 'common',
    scopes: [
      'openid',
      'email',
      'profile',
      'offline_access',
      'https://outlook.office.com/IMAP.AccessAsUser.All',
      'https://outlook.office.com/SMTP.Send'
    ],
    requiredScopes: [
      'https://outlook.office.com/IMAP.AccessAsUser.All',
      'https://outlook.office.com/SMTP.Send'
    ]
  }
}

export function providerFor(id: ProviderId): ProviderConfig | null {
  if (id === 'google' || id === 'microsoft') return PROVIDERS[id]
  return null
}

export const providerSettingsSchema = z.object({
  oauthClientIds: z.record(z.string(), z.string()).default({}),
  oauthTenant: z.string().default('common')
})
