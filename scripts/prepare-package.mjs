import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const unpacked = join(root, 'release', 'win-unpacked')

function runningSimpleMail() {
  if (process.platform !== 'win32') return false
  try {
    const output = execFileSync(
      'tasklist',
      ['/FI', 'IMAGENAME eq SimpleMail.exe', '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true }
    )
    return /SimpleMail\.exe/i.test(output)
  } catch {
    return false
  }
}

if (runningSimpleMail()) {
  console.error(
    '\nSimpleMail is running. Close all SimpleMail windows before packaging.\n' +
      'The running app loads release/win-unpacked/*.dll and electron-builder will fail with EPERM.\n'
  )
  process.exit(1)
}

if (existsSync(unpacked)) {
  try {
    rmSync(unpacked, { recursive: true, force: true })
  } catch (err) {
    console.error(
      `\nCould not remove ${unpacked}. Close SimpleMail, Explorer previews and any scanner holding the folder, then retry.\n` +
        `${err instanceof Error ? err.message : String(err)}\n`
    )
    process.exit(1)
  }
}

console.log('Packaging preflight: SimpleMail is closed; release/win-unpacked cleaned.')
