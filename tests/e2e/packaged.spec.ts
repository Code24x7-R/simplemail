import { test, expect, chromium, type Browser, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function connectCdp(port: number, timeoutMs = 60_000): Promise<Browser> {
  const started = Date.now()
  let lastError: unknown
  while (Date.now() - started < timeoutMs) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    } catch (err) {
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Packaged app did not expose CDP')
}

/**
 * The production build disables Node's inspector CLI arguments (UPD-09), so
 * Playwright's normal Electron launcher cannot attach. Connect to Chromium's
 * remote-debugging endpoint instead; this also exercises the same hardening a
 * user gets in the packaged app.
 */
test('packaged app launches, loads native SQLite and syncs the demo account', async () => {
  const executable = join(process.cwd(), 'release', 'win-unpacked', 'SimpleMail.exe')
  test.skip(!existsSync(executable), 'packaged build not present')
  const profile = mkdtempSync(join(tmpdir(), 'simplemail-packaged-'))
  const port = await freePort()
  let application: ChildProcess | null = null
  let browser: Browser | null = null
  try {
    application = spawn(executable, [`--remote-debugging-port=${port}`], {
      env: { ...process.env, SIMPLEMAIL_PROFILE: profile, SIMPLEMAIL_DEMO: '1' },
      stdio: 'ignore'
    })
    browser = await connectCdp(port)
    const context = browser.contexts()[0]
    const page: Page = context.pages()[0] ?? (await context.waitForEvent('page'))
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByText('demo@simplemail.test')).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText('Welcome to SimpleMail').first()).toBeVisible({ timeout: 45_000 })

    const helpPage = context.waitForEvent('page')
    await page.getByRole('button', { name: 'Open Help' }).click()
    const help = await helpPage
    await help.waitForLoadState('domcontentloaded')
    await expect(help.getByRole('heading', { name: 'SimpleMail User Manual' })).toBeVisible({
      timeout: 20_000
    })
  } finally {
    await browser?.close().catch(() => {})
    application?.kill()
  }
})
