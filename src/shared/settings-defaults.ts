import type { AppSettings } from './types'

/** Defaults and the lightweight merge used by the renderer (no zod dependency). */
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

/**
 * Renderer-side merge for settings that the main process has already validated.
 * Keeping this separate from settingsSchema prevents zod from entering the
 * renderer bundle.
 */
export function mergeClientSettings(
  partial: Partial<AppSettings> | null | undefined
): AppSettings {
  return { ...defaultSettings, ...(partial && typeof partial === 'object' ? partial : {}) }
}
