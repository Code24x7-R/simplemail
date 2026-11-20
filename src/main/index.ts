import { app, dialog, protocol, shell, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { openDatabase } from './db/database'
import { Repository } from './db/repository'
import { SettingsStore } from './settings-store'
import { createLogger } from './logging'
import { applyProfileOverride, archivesDir, dataDir, dbPath } from './paths'
import { VaultTokenStore } from './auth/vault'
import { SecretStore } from './auth/secrets'
import { OAuthService } from './auth/oauth'
import { ImapProvider } from './mail/imap-provider'
import { SmtpClient } from './mail/smtp'
import { endpointsFor } from './mail/endpoints'
import { MailService } from './sync/mail-service'
import { PstService } from './pst/pst-service'
import { WorkerPstReader } from './pst/worker-client'
import { GuardedHttpClient } from './net/http-client'
import { InlineImageCache } from './images/inline-cache'
import { registerImageProtocol } from './images/protocol'
import { configureDefaultSession } from './security'
import { createMainWindow } from './window'
import { NewMailIndicator } from './notify/new-mail-indicator'
import { openHelpWindow } from './help'
import { OpenAiCompatibleClient } from './llm/openai-client'
import { registerIpc } from './ipc'
import { DemoRuntime } from './demo/demo-service'
import { systemClock } from '@shared/types'
import { webRandom } from '@shared/runtime'
import { mainSanitizer } from './html/sanitizer'
import { archiveDbPath } from './paths'

// Apply the test/demo profile first: the single-instance lock is scoped to the
// user-data directory, so isolated profiles must be set before taking the lock.
applyProfileOverride()
app.setAppUserModelId('com.simplemail.desktop')

// A single instance keeps the SQLite cache consistent (and avoids two processes
// writing the same profile).
if (!app.requestSingleInstanceLock()) {
  app.quit()
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'simplemail-img',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
])

let mainWindow: BrowserWindow | null = null

function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        {
          label: 'SimpleMail Help',
          accelerator: 'F1',
          click: () => {
            if (mainWindow) openHelpWindow(mainWindow)
          }
        }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function bootstrap(): Promise<void> {
  const logger = createLogger('main')
  const devUrl = process.env.ELECTRON_RENDERER_URL
  await mkdir(dataDir(), { recursive: true })
  await mkdir(archivesDir(), { recursive: true })

  const db = openDatabase(dbPath(), {
    integrityCheck: true,
    onRecovery: (info) => {
      logger.warn('local cache was corrupt and has been backed up', {
        backup: info.backupPath,
        reason: info.reason
      })
      void dialog.showMessageBox({
        type: 'warning',
        title: 'SimpleMail cache recovered',
        message: 'The local mail cache was damaged and has been rebuilt.',
        detail: `A copy of the damaged database was kept at ${info.backupPath}. Message bodies will download again as you open mail.`
      })
    }
  })
  const repo = new Repository(db)
  const settings = new SettingsStore(logger)
  const newMailIndicator = new NewMailIndicator({
    getWindow: () => mainWindow,
    getSettings: () => settings.get(),
    emit: (channel, payload) => {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('simplemail:event', { channel, payload })
      }
    },
    logger
  })
  const vault = new VaultTokenStore({ repository: repo, clock: systemClock, logger })
  const secrets = new SecretStore()
  const inlineCache = new InlineImageCache()
  const http = new GuardedHttpClient()

  const demo = process.env.SIMPLEMAIL_DEMO === '1' ? new DemoRuntime() : null
  if (demo) await demo.start()

  const oauth = new OAuthService({
    settings,
    clock: systemClock,
    random: webRandom,
    logger,
    secrets,
    openBrowser: async (url) => {
      await shell.openExternal(url)
    },
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('simplemail:event', {
          channel: 'auth:progress',
          payload: progress
        })
      }
    }
  })

  const createProvider = (account: Parameters<typeof endpointsFor>[0]): ImapProvider =>
    new ImapProvider(endpointsFor(account, demo?.endpoints ?? undefined).imap, logger)

  const mail = new MailService({
    repo,
    settings,
    vault,
    oauth,
    logger,
    clock: systemClock,
    random: webRandom,
    emit: (channel, payload) => {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('simplemail:event', { channel, payload })
      }
    },
    createProvider,
    createSmtp: (account, auth) =>
      new SmtpClient(endpointsFor(account, demo?.endpoints ?? undefined).smtp, auth, logger, {
        authType: account.provider === 'imap' ? 'password' : 'oauth2'
      }),
    sanitizer: mainSanitizer,
    http,
    openExternal: (url) => shell.openExternal(url),
    inlineCache,
    demoToken: demo?.token,
    onNewMail: (notice) => newMailIndicator.notify(notice)
  })
  mail.startPolling()
  try {
    mail.enforceCacheCap()
  } catch (err) {
    logger.warn('startup cache cap enforcement failed', {
      reason: err instanceof Error ? err.message : 'unknown'
    })
  }

  const pst = new PstService({
    repo,
    archivesDir: archivesDir(),
    clock: systemClock,
    logger,
    emit: (channel, payload) => {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('simplemail:event', { channel, payload })
      }
    },
    createReader: (path) => WorkerPstReader.create(path, logger),
    createArchivePath: (archiveId) => archiveDbPath(archiveId),
    pickFile: async () => {
      const result = await dialog.showOpenDialog({
        title: 'Import or attach Outlook data file',
        properties: ['openFile'],
        filters: [{ name: 'Outlook data files', extensions: ['pst', 'ost'] }]
      })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    sanitizer: mainSanitizer
  })

  const llm = new OpenAiCompatibleClient(settings, secrets, systemClock, logger)

  const security = configureDefaultSession(logger, devUrl)
  registerImageProtocol(inlineCache, http, logger)

  const isTrustedFrame = (url: string): boolean => {
    if (url.startsWith('file://')) return true
    return Boolean(devUrl && url.startsWith(devUrl))
  }

  const preload = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
  const devIcon = app.isPackaged
    ? undefined
    : fileURLToPath(new URL('../../public/android-chrome-512x512.png', import.meta.url))
  mainWindow = createMainWindow({ preload, devUrl, logger, icon: devIcon })
  newMailIndicator.attach(mainWindow)
  installApplicationMenu()
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logger.error('renderer process gone', { reason: details.reason })
  })

  registerIpc({
    mail,
    pst,
    settings,
    secrets,
    llm,
    logger,
    getWindow: () => mainWindow,
    getAppInfo: () => ({
      version: app.getVersion(),
      edition: app.isPackaged ? 'installed' : 'development',
      dataDir: dataDir(),
      vaultAvailable: vault.persistent,
      oauthSecretsSet: {
        google: Boolean(secrets.getOAuthClientSecret('google')),
        microsoft: Boolean(secrets.getOAuthClientSecret('microsoft'))
      },
      demo: Boolean(demo),
      platform: process.platform,
      blockedRequests: security.state.blockedRequests.length
    }),
    isTrustedFrame,
    demoAvailable: Boolean(demo),
    openHelp: () => {
      if (mainWindow) openHelpWindow(mainWindow)
    }
  })

  if (demo) {
    try {
      const account = await mail.ensureDemoAccount(demo.email, demo.token)
      await mail.syncAccount(account.id)
    } catch (err) {
      logger.error('demo bootstrap failed', { reason: err instanceof Error ? err.message : 'unknown' })
    }
  }

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.on('before-quit', () => {
    void mail.shutdown()
    void pst.close()
    vault.clearMemory()
  })
}

app.whenReady().then(bootstrap).catch((err) => {
  console.error(err)
  dialog.showErrorBox('SimpleMail could not start', err instanceof Error ? err.message : String(err))
  app.quit()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    // On Windows this is a no-op unless the window was closed while the app stayed alive.
    app.emit('second-instance')
  }
})
