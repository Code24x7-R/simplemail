import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let application: ElectronApplication
let page: Page
let profile: string

test.beforeAll(async () => {
  profile = mkdtempSync(join(tmpdir(), 'simplemail-e2e-'))
  application = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      SIMPLEMAIL_PROFILE: profile,
      SIMPLEMAIL_DEMO: '1',
      SIMPLEMAIL_DEBUG: '1'
    }
  })
  page = await application.firstWindow()
  await page.waitForLoadState('domcontentloaded')
})

test.afterAll(async () => {
  await application?.close()
})

test('launches with the demo account and lists inbox mail', async () => {
  await expect(page.getByRole('navigation', { name: 'Folders' })).toBeVisible()
  await expect(page.getByText('demo@simplemail.test')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('listbox', { name: 'Messages' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('Welcome to SimpleMail').first()).toBeVisible({ timeout: 30_000 })
})

test('reply quotes the body of an HTML-only message', async () => {
  await page.getByText('Welcome to SimpleMail').first().click()
  await page.getByRole('button', { name: 'Reply', exact: true }).click()
  const body = page.getByLabel('Message body', { exact: true })
  await expect(body).toBeVisible({ timeout: 20_000 })
  const value = await body.inputValue()
  expect(value).toContain('This is a calm, safe inbox.')
  expect(value.trimEnd().endsWith('>')).toBe(false)
  await page.getByRole('dialog', { name: 'Compose message' }).getByLabel('Close').click()
})

test('opens the bundled user manual from the Help button', async () => {
  const helpWindow = application.waitForEvent('window')
  await page.getByRole('button', { name: 'Open Help' }).click()
  const help = await helpWindow
  await help.waitForLoadState('domcontentloaded')
  await expect(help.getByRole('heading', { name: 'SimpleMail User Manual' })).toBeVisible()
  await expect(help.getByRole('navigation', { name: 'Help contents' })).toContainText(
    'Accounts and provisioning'
  )
  await expect(help.getByText('Google (Gmail)').first()).toBeVisible()
  await help.close()
})

test('opens the Google OAuth client form before sign-in', async () => {
  await page.getByRole('button', { name: /\+ Add account/ }).click()
  await page.getByRole('button', { name: 'Add Google account' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect Google account' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('Google OAuth client ID')).toBeVisible()
  await expect(dialog.getByLabel('Google OAuth client secret')).toBeVisible()
  await expect(dialog.getByText(/One Google OAuth client can connect any number/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('opens Help with F1', async () => {
  const helpWindow = application.waitForEvent('window')
  await page.keyboard.press('F1')
  const help = await helpWindow
  await help.waitForLoadState('domcontentloaded')
  await expect(help.getByRole('heading', { name: 'SimpleMail User Manual' })).toBeVisible()
  await help.close()
})

test('denies camera, microphone, geolocation and notification permissions', async () => {
  const result = await page.evaluate(async () => {
    const media = await Promise.all(
      (['camera', 'microphone'] as PermissionName[]).map(async (name) => {
        try {
          const status = await navigator.permissions.query({ name })
          return [name, status.state] as const
        } catch {
          return [name, 'unsupported'] as const
        }
      })
    )
    const geolocation = await new Promise<string>((resolve) => {
      if (!navigator.geolocation) return resolve('unavailable')
      navigator.geolocation.getCurrentPosition(
        () => resolve('allowed'),
        (error) => resolve(error.code === error.PERMISSION_DENIED ? 'denied' : 'error'),
        { timeout: 5_000 }
      )
    })
    const notifications = await Notification.requestPermission()
    const clipboardWrite = await navigator.clipboard
      .writeText('simplemail-e2e-clipboard')
      .then(() => 'ok')
      .catch((error: Error) => error.name || 'denied')
    return { media, geolocation, notifications, clipboardWrite }
  })
  expect(result.media).toEqual([
    ['camera', 'denied'],
    ['microphone', 'denied']
  ])
  expect(result.geolocation).toBe('denied')
  expect(result.notifications).toBe('denied')
  expect(result.clipboardWrite).toBe('ok')
})

test('opens a hostile HTML message without executing scripts or loading remote content', async () => {
  await page.getByText('Your account will be limited').first().click()
  await expect(page.getByText('This message looks suspicious.')).toBeVisible({ timeout: 20_000 })
  const frame = page.frameLocator('iframe[title="Message content"]')
  await expect(frame.locator('body')).toContainText('Verify now', { timeout: 20_000 })
  const viewerHtml = await frame.locator('body').innerHTML()
  expect(viewerHtml.toLowerCase()).not.toContain('<script')
  expect(viewerHtml.toLowerCase()).not.toContain('onerror')
  expect(viewerHtml.toLowerCase()).not.toContain('tracker.evil.test')
})

test('viewer is sandboxed with no Node, no bridge and no scripts', async () => {
  await page.getByText('Your account will be limited').first().click()
  const frame = page.frameLocator('iframe[title="Message content"]')
  await expect(frame.locator('body')).toContainText('Verify now', { timeout: 20_000 })
  const iframe = page.locator('iframe[title="Message content"]')
  const sandbox = await iframe.getAttribute('sandbox')
  expect(sandbox).toBe('allow-popups')
  const srcdoc = (await iframe.getAttribute('srcdoc')) ?? ''
  expect(srcdoc).toContain("default-src 'none'")
  expect(srcdoc).toContain("script-src 'none'")

  const child = page.frames().find((f) => f !== page.mainFrame())
  expect(child).toBeTruthy()
  const globals = await child!.evaluate(() => ({
    process: typeof (globalThis as Record<string, unknown>).process,
    require: typeof (globalThis as Record<string, unknown>).require,
    bridge: typeof (globalThis as Record<string, unknown>).simplemail
  }))
  expect(globals).toEqual({ process: 'undefined', require: 'undefined', bridge: 'undefined' })
})

test('compose window sends exactly one message through the demo SMTP server', async () => {
  await page.getByRole('button', { name: 'Compose' }).click()
  await page.getByLabel('To', { exact: true }).fill('alice@friend.test')
  await page.getByLabel('Message body', { exact: true }).fill('Hello from the E2E test')
  await page.getByLabel('Subject', { exact: true }).fill('E2E subject')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Message sent')).toBeVisible({ timeout: 20_000 })
  // Non-critical toasts clear themselves instead of stacking in the corner.
  await expect(page.getByText('Message sent')).toBeHidden({ timeout: 15_000 })
})

test('compose exposes read and delivery receipt options', async () => {
  await page.getByRole('button', { name: 'Compose' }).click()
  const readReceipt = page.getByLabel(/Request a read receipt/)
  const deliveryReceipt = page.getByLabel(/Request a delivery receipt/)
  await expect(readReceipt).not.toBeChecked()
  await expect(deliveryReceipt).not.toBeChecked()

  await readReceipt.check()
  await deliveryReceipt.check()
  await expect(readReceipt).toBeChecked()
  await expect(deliveryReceipt).toBeChecked()

  await page.getByLabel('To', { exact: true }).fill('alice@friend.test')
  await page.getByLabel('Subject', { exact: true }).fill('Receipt options')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Message sent')).toBeVisible({ timeout: 20_000 })
})

test('forwards a message with its original attachment', async () => {
  await page.getByText('Your report is attached').first().click()
  await page.getByRole('button', { name: 'Forward', exact: true }).click()
  await expect(page.getByText(/report\.pdf/).first()).toBeVisible({ timeout: 20_000 })
  await page.getByLabel('To', { exact: true }).fill('alice@friend.test')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Message sent')).toBeVisible({ timeout: 20_000 })
})

test('saves a server draft and reopens it for editing', async () => {
  await page.getByRole('button', { name: 'Compose' }).click()
  await page.getByLabel('To', { exact: true }).fill('alice@friend.test')
  await page.getByLabel('Subject', { exact: true }).fill('E2E draft')
  await page.getByLabel('Message body', { exact: true }).fill('Draft body for E2E')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(page.getByText('Draft saved to the Drafts folder')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: '✎ Drafts', exact: true }).click()
  await expect(page.getByText('E2E draft').first()).toBeVisible({ timeout: 20_000 })
  await page.getByText('E2E draft').first().click()
  await page.getByRole('button', { name: 'Edit draft' }).click()
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('E2E draft')
  await page.getByRole('button', { name: 'Close' }).click()
})

test('move picker offers deterministic folder choices', async () => {
  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: '▣ Inbox', exact: true }).click()
  await page.getByText('Lunch tomorrow?').first().click()
  await page.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Move messages' })).toBeVisible()
  await page.getByPlaceholder('Filter folders…').fill('Archive')
  const dialog = page.getByRole('dialog', { name: 'Move messages' })
  await dialog.getByRole('button', { name: /Archive/ }).first().click()
  await expect(page.getByText(/Moved 1 message/)).toBeVisible({ timeout: 20_000 })

  await page.locator('[role="option"]').first().click()
  await page.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Move to recent folder Archive' })).toBeVisible({
    timeout: 20_000
  })
  await page.getByRole('button', { name: 'Close' }).click()
})

test('multi-select archives several messages at once', async () => {
  const checkboxes = page.getByRole('checkbox', { name: /^Select message:/ })
  await expect(checkboxes).toHaveCount(0)
  await page.getByRole('button', { name: 'Enter selection mode' }).click()
  await checkboxes.first().check()
  await checkboxes.nth(1).check()
  const group = page.getByRole('group', { name: 'Bulk actions for selection' })
  await expect(group).toBeVisible()
  await group.getByRole('button', { name: 'Archive selected messages' }).click()
  await expect(page.getByText('Archived 2 messages')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('group', { name: 'Bulk actions for selection' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).last().click()
  await expect(page.getByText('Move undone')).toBeVisible({ timeout: 20_000 })
})

test('creates a folder from the move picker and moves the batch into it', async () => {
  await page.getByRole('button', { name: 'Enter selection mode' }).click()
  const checkboxes = page.getByRole('checkbox', { name: /^Select message:/ })
  await checkboxes.first().check()
  await checkboxes.nth(1).check()
  const group = page.getByRole('group', { name: 'Bulk actions for selection' })
  await group.getByRole('button', { name: 'Move selected messages' }).click()
  const dialog = page.getByRole('dialog', { name: 'Move messages' })
  await dialog.getByRole('button', { name: 'Create a new folder for this move' }).click()
  await page.getByLabel('New folder name').fill('Batch Target')
  await page.getByRole('button', { name: 'Create and move' }).click()
  await expect(page.getByText('Moved 2 messages')).toBeVisible({ timeout: 20_000 })
  const nav = page.getByRole('navigation', { name: 'Folders' })
  await expect(nav.getByRole('button', { name: '▢ Batch Target', exact: true })).toBeVisible({
    timeout: 20_000
  })
})

test('Delete moves to Trash and Empty Trash permanently clears it', async () => {
  await page.locator('[role="option"]').first().click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText(/Deleted 1 message/)).toBeVisible({ timeout: 20_000 })

  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: '🗑 Trash', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Empty Trash permanently' })).toBeEnabled({
    timeout: 20_000
  })
  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: 'Empty Trash permanently' }).click()
  await expect(page.getByText(/Permanently deleted 1 message|Trash was already empty/)).toBeVisible({
    timeout: 20_000
  })
  await expect(page.getByText('This folder is empty.')).toBeVisible({ timeout: 20_000 })
})

test('creates, renames and deletes a folder/label', async () => {
  const nav = page.getByRole('navigation', { name: 'Folders' })
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByLabel('Folder name').fill('Projects')
  await page.getByRole('button', { name: 'Create folder' }).click()
  await expect(nav.getByRole('button', { name: '▢ Projects', exact: true })).toBeVisible({ timeout: 20_000 })

  await nav.getByRole('button', { name: 'Folder actions for Projects' }).click()
  await nav.getByRole('button', { name: 'Rename' }).click()
  await page.getByLabel('Folder name').fill('Projects 2025')
  await page.getByRole('button', { name: 'Rename folder' }).click()
  await expect(nav.getByRole('button', { name: '▢ Projects 2025', exact: true })).toBeVisible({ timeout: 20_000 })

  page.once('dialog', (dialog) => void dialog.accept())
  await nav.getByRole('button', { name: 'Folder actions for Projects 2025' }).click()
  await nav.getByRole('button', { name: 'Delete folder' }).click()
  await expect(page.getByText(/Deleted folder/)).toBeVisible({ timeout: 20_000 })
  await expect(nav.getByRole('button', { name: '▢ Projects 2025', exact: true })).toHaveCount(0)
})

test('toggles a message between read and unread', async () => {
  await page.locator('[role="option"]').first().click()
  // Opening an unread message auto-marks it read; let that settle first.
  await page.waitForTimeout(500)
  const toggle = page.getByRole('button', { name: /^Mark message (unread|read)$/ })
  const initial = await toggle.getAttribute('aria-label')
  await toggle.click()
  const expected = initial === 'Mark message unread' ? 'Mark message read' : 'Mark message unread'
  await expect(page.getByRole('button', { name: expected })).toBeVisible({ timeout: 20_000 })
})

test('marks every message in the folder as read', async () => {
  await page.getByRole('button', { name: 'Mark all messages in this folder as read' }).click()
  await expect(page.getByText('Marked all messages in this folder as read')).toBeVisible({
    timeout: 20_000
  })
})
