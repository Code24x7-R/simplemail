import electronUpdater from 'electron-updater'
import type { Logger } from '@shared/types'
import type { SettingsStore } from '../settings-store'

const { autoUpdater } = electronUpdater

export interface UpdateStatus {
  state:
    | 'disabled'
    | 'checking'
    | 'available'
    | 'not-available'
    | 'downloading'
    | 'ready'
    | 'error'
    | 'unconfigured'
  version?: string
  percent?: number
  message?: string
}

/**
 * Configurable updater (UPD-03/04). No update traffic occurs when the user
 * disables checks or no update source is configured. Nothing is downloaded
 * without explicit confirmation.
 */
export class UpdateService {
  private status: UpdateStatus = { state: 'unconfigured' }
  private configuredUrl = ''

  constructor(
    private readonly settings: SettingsStore,
    private readonly emit: (channel: string, payload: unknown) => void,
    private readonly logger: Logger
  ) {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
    autoUpdater.on('update-available', (info) => this.set({ state: 'available', version: info.version }))
    autoUpdater.on('update-not-available', (info) => this.set({ state: 'not-available', version: info.version }))
    autoUpdater.on('download-progress', (progress) =>
      this.set({ state: 'downloading', percent: Math.round(progress.percent) })
    )
    autoUpdater.on('update-downloaded', (info) => this.set({ state: 'ready', version: info.version }))
    autoUpdater.on('error', (err) => this.set({ state: 'error', message: err.message }))
  }

  getStatus(): UpdateStatus {
    return this.status
  }

  private set(status: UpdateStatus): void {
    this.status = status
    this.emit('update:status', status)
  }

  private configure(): boolean {
    const settings = this.settings.get()
    if (!settings.updateCheck) {
      this.set({ state: 'disabled', message: 'Update checks are turned off.' })
      return false
    }
    if (!settings.updateUrl) {
      this.set({ state: 'unconfigured', message: 'No update source is configured.' })
      return false
    }
    if (this.configuredUrl !== settings.updateUrl) {
      autoUpdater.setFeedURL({ provider: 'generic', url: settings.updateUrl })
      this.configuredUrl = settings.updateUrl
    }
    return true
  }

  async check(): Promise<UpdateStatus> {
    if (!this.configure()) return this.status
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      this.logger.warn('update check failed', { reason: err instanceof Error ? err.message : 'unknown' })
      this.set({
        state: 'error',
        message: err instanceof Error ? err.message : 'Update check failed'
      })
    }
    return this.status
  }

  async download(): Promise<UpdateStatus> {
    if (this.status.state !== 'available') throw new Error('No update is available to download')
    await autoUpdater.downloadUpdate()
    return this.status
  }

  install(): void {
    if (this.status.state !== 'ready') throw new Error('No downloaded update is ready to install')
    autoUpdater.quitAndInstall(false, true)
  }
}
