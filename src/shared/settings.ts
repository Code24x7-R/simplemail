import { z } from 'zod'
import type { AppSettings } from './types'

export const defaultSettings: AppSettings = {
  theme: 'system',
  remoteImages: 'block',
  hidePromotions: false,
  newMailBadge: true,
  newMailSound: false,
  signatureTemplates: [],
  defaultSignature: '',
  llmEnabled: false,
  llmEndpoint: '',
  llmModel: '',
  cacheCapMb: 2048,
  llmMaxChars: 6000,
  oauthClientIds: {},
  oauthTenant: 'common',
  threading: false,
  downloadFolder: '',
  unsubFollowUpDays: 14,
  readReceipts: 'ask'
}

export const settingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']).default('system'),
  remoteImages: z.enum(['block', 'ask', 'allow']).default('block'),
  hidePromotions: z.boolean().default(false),
  newMailBadge: z.boolean().default(true),
  newMailSound: z.boolean().default(false),
  signatureTemplates: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        text: z.string().max(5000)
      })
    )
    .max(20)
    .default([]),
  defaultSignature: z.string().max(80).default(''),
  llmEnabled: z.boolean().default(false),
  llmEndpoint: z.string().default(''),
  llmModel: z.string().default(''),
  cacheCapMb: z.number().int().min(128).max(100_000).default(2048),
  llmMaxChars: z.number().int().min(500).max(50_000).default(6000),
  oauthClientIds: z.record(z.string(), z.string()).default({}),
  oauthTenant: z.string().default('common'),
  threading: z.boolean().default(false),
  downloadFolder: z.string().default(''),
  unsubFollowUpDays: z.number().int().min(1).max(365).default(14),
  readReceipts: z.enum(['ask', 'never', 'always']).default('ask')
})

export function mergeSettings(partial: Partial<AppSettings> | null | undefined): AppSettings {
  const input = partial ?? {}
  const parsed = settingsSchema.partial().safeParse(input)
  if (parsed.success) return { ...defaultSettings, ...parsed.data }
  // One invalid field must not wipe every other preference. Parse each key
  // independently and keep the valid values.
  const merged: Record<string, unknown> = { ...defaultSettings }
  for (const key of Object.keys(settingsSchema.shape) as Array<keyof AppSettings>) {
    const result = settingsSchema.shape[key].safeParse(input[key])
    if (result.success) merged[key] = result.data
  }
  return merged as unknown as AppSettings
}
