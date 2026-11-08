import { test, expect, _electron as electron } from '@playwright/test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('packaged app launches, loads native SQLite and syncs the demo account', async () => {
  const executable = join(process.cwd(), 'release', 'win-unpacked', 'SimpleMail.exe')
  test.skip(!existsSync(executable), 'packaged build not present')
  const profile = mkdtempSync(join(tmpdir(), 'simplemail-packaged-'))
  const application = await electron.launch({
    executablePath: executable,
    env: { ...process.env, SIMPLEMAIL_PROFILE: profile, SIMPLEMAIL_DEMO: '1' }
  })
  const page = await application.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.getByText('demo@simplemail.test')).toBeVisible({ timeout: 45_000 })
  await expect(page.getByText('Welcome to SimpleMail').first()).toBeVisible({ timeout: 45_000 })
  await application.close()
})
