import type { AppSettings, Logger } from '@shared/types'
import { defaultSettings, mergeSettings } from '@shared/settings'
import { readJson, settingsPath, writeJsonAtomic } from './paths'

/** Settings are JSON, owned by the main process, written atomically (2.6). */
export class SettingsStore {
  private current: AppSettings

  constructor(private readonly logger?: Logger) {
    this.current = mergeSettings(readJson<Partial<AppSettings>>(settingsPath(), {}))
  }

  get(): AppSettings {
    return { ...this.current }
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const next = mergeSettings({ ...this.current, ...patch })
    // OAuth client IDs and endpoints are validated by their consumers.
    this.current = next
    writeJsonAtomic(settingsPath(), next)
    this.logger?.info('settings updated', { keys: Object.keys(patch) })
    return this.get()
  }

  resetToDefaults(): AppSettings {
    this.current = { ...defaultSettings }
    writeJsonAtomic(settingsPath(), this.current)
    return this.get()
  }
}
