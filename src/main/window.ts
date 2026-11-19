import { BrowserWindow, dialog, shell } from 'electron'
import { fileURLToPath } from 'node:url'
import type { Logger } from '@shared/types'
import { loadWindowState, saveWindowState } from './window-state'

export function isSafeExternal(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:'
  } catch {
    return false
  }
}

export async function confirmAndOpen(url: string, parent: BrowserWindow): Promise<void> {
  let hostname = url
  try {
    const parsed = new URL(url)
    hostname = parsed.protocol === 'mailto:' ? parsed.pathname : parsed.hostname
  } catch {
    /* keep raw */
  }
  const result = await dialog.showMessageBox(parent, {
    type: 'question',
    buttons: ['Open in browser', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Open link',
    message: 'Open this link in your default browser?',
    detail: `Destination: ${hostname}\n${url.length > 240 ? `${url.slice(0, 240)}…` : url}`,
    noLink: true
  })
  if (result.response === 0) await shell.openExternal(url)
}

/**
 * Main window (SEC-01/03, UX-06). External links are denied inside Electron
 * and only opened through the OS browser after a host confirmation.
 */
export function createMainWindow(options: { preload: string; devUrl?: string; logger: Logger; icon?: string }): BrowserWindow {
  const state = loadWindowState()
  const window = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 880,
    minHeight: 560,
    show: false,
    backgroundColor: '#f6f7f8',
    title: 'SimpleMail',
    icon: options.icon,
    webPreferences: {
      preload: options.preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true
    }
  })

  if (state.maximized) window.maximize()

  window.once('ready-to-show', () => window.show())

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) void confirmAndOpen(url, window)
    else options.logger.warn('blocked window.open', { url })
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    const allowed = options.devUrl && url.startsWith(options.devUrl)
    if (!allowed) {
      event.preventDefault()
      if (isSafeExternal(url)) void confirmAndOpen(url, window)
    }
  })

  const saveState = (): void => {
    try {
      const bounds = window.getNormalBounds()
      saveWindowState({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        maximized: window.isMaximized()
      })
    } catch {
      /* window may be gone */
    }
  }
  let timer: NodeJS.Timeout | undefined
  const debouncedSave = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(saveState, 500)
  }
  window.on('resize', debouncedSave)
  window.on('move', debouncedSave)
  window.on('close', saveState)

  if (options.devUrl) void window.loadURL(options.devUrl)
  else void window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)))

  return window
}
