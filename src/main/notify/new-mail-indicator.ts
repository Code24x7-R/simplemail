import { nativeImage, type BrowserWindow, type NativeImage } from 'electron'
import type { AppSettings, Logger, NewMailNotice } from '@shared/types'
import { badgeLabel, isBackgroundAttention, renderBadgePng } from './badge'

export interface NewMailAlert extends NewMailNotice {
  /** New messages accumulated while the window stayed in the background. */
  total: number
  /** True when the window was minimised or another app had focus. */
  attention: boolean
}

export interface NewMailIndicatorDeps {
  getWindow: () => BrowserWindow | null
  getSettings: () => Pick<AppSettings, 'newMailBadge'>
  emit: (channel: string, payload: unknown) => void
  logger: Logger
}

/**
 * Owns the Windows taskbar badge/flash for background mail. The badge counts
 * arrivals since the window was last focused and clears when the user returns.
 */
export class NewMailIndicator {
  private count = 0
  private attached: BrowserWindow | null = null
  private readonly images = new Map<string, NativeImage>()

  constructor(private readonly deps: NewMailIndicatorDeps) {}

  attach(window: BrowserWindow): void {
    if (this.attached === window) return
    this.attached = window
    const clear = (): void => this.clear()
    window.on('focus', clear)
    window.on('restore', clear)
    window.once('closed', () => {
      if (this.attached === window) this.attached = null
    })
  }

  notify(notice: NewMailNotice): void {
    const window = this.deps.getWindow()
    const attention = Boolean(
      window &&
        !window.isDestroyed() &&
        isBackgroundAttention({
          visible: window.isVisible(),
          minimized: window.isMinimized(),
          focused: window.isFocused()
        })
    )

    if (attention) this.count += notice.count
    if (attention && this.deps.getSettings().newMailBadge && window) {
      this.render(window)
      if (process.platform === 'win32') window.flashFrame(true)
    }

    this.deps.emit('mail:new-arrival', {
      ...notice,
      total: this.count,
      attention
    } satisfies NewMailAlert)

    this.deps.logger.info('new mail alert', {
      accountId: notice.accountId,
      count: notice.count,
      total: this.count,
      attention
    })
  }

  /** Clears the overlay and title badge. Safe to call when no window exists. */
  clear(): void {
    this.count = 0
    const window = this.deps.getWindow()
    if (!window || window.isDestroyed()) return
    if (process.platform === 'win32') {
      window.setOverlayIcon(null, '')
      window.flashFrame(false)
    }
    window.setTitle('SimpleMail')
  }

  private render(window: BrowserWindow): void {
    const label = badgeLabel(this.count)
    let image = this.images.get(label)
    if (!image) {
      image = nativeImage.createFromBuffer(renderBadgePng(this.count))
      if (image.isEmpty()) {
        this.deps.logger.warn('could not render new-mail badge icon', { label })
        return
      }
      this.images.set(label, image)
    }
    window.setOverlayIcon(image, `${this.count} new message${this.count === 1 ? '' : 's'}`)
    window.setTitle(`SimpleMail (${this.count} new)`)
  }
}
