import { BrowserWindow } from 'electron'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { confirmAndOpen, isSafeExternal } from './window'

let helpWindow: BrowserWindow | null = null

/**
 * The Help window is a normal local HTML document generated from manual.md at
 * build time. It has no preload, no Node access and no scripts.
 */
export function openHelpWindow(parent: BrowserWindow | null): BrowserWindow {
  if (helpWindow && !helpWindow.isDestroyed()) {
    if (helpWindow.isMinimized()) helpWindow.restore()
    helpWindow.focus()
    return helpWindow
  }

  const window = new BrowserWindow({
    width: 1000,
    height: 820,
    minWidth: 620,
    minHeight: 480,
    show: false,
    title: 'SimpleMail Help',
    parent: parent ?? undefined,
    autoHideMenuBar: true,
    backgroundColor: '#f6f7f8',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  })
  helpWindow = window

  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (helpWindow === window) helpWindow = null
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) void confirmAndOpen(url, window)
    return { action: 'deny' }
  })

  const helpFile = fileURLToPath(new URL('../help/index.html', import.meta.url))
  const helpUrl = pathToFileURL(helpFile).toString()
  window.webContents.on('will-navigate', (event, url) => {
    // Anchors and the local help document stay in this window; anything else is
    // an external link and goes through the normal confirmation path.
    if (url === helpUrl || url.startsWith(`${helpUrl}#`)) return
    event.preventDefault()
    if (isSafeExternal(url)) void confirmAndOpen(url, window)
  })

  void window.loadFile(helpFile).catch((err) => {
    console.error('SimpleMail Help could not be loaded', err)
    window.destroy()
  })
  return window
}
