import { z } from 'zod'
import type { AppSettings } from './types'

export const defaultSettings: AppSettings = {
  theme: 'system',
  remoteImages: 'block',
  hidePromotions: false,
  updateCheck: true,
  updateUrl: '',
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
  updateCheck: z.boolean().default(true),
  updateUrl: z.string().default(''),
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
  const parsed = settingsSchema.partial().safeParse(partial ?? {})
  return { ...defaultSettings, ...(parsed.success ? parsed.data : {}) }
}
