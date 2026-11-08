import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function applyProfileOverride(): string {
  const override = process.env.SIMPLEMAIL_PROFILE
  if (override && override.trim()) {
    app.setPath('userData', override)
  } else {
    // Keep the historical lowercase folder so existing archives/tokens are not
    // orphaned. This is `%APPDATA%\simplemail` on Windows.
    app.setPath('userData', join(app.getPath('appData'), 'simplemail'))
  }
  return app.getPath('userData')
}

export function dataDir(): string {
  return app.getPath('userData')
}

export function ensureDir(path: string): string {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
  return path
}

export function archivesDir(): string {
  return ensureDir(join(dataDir(), 'archives'))
}

export function archiveDbPath(archiveId: string): string {
  return join(archivesDir(), `${archiveId.replace(/[^a-zA-Z0-9_-]/g, '_')}.db`)
}

export function settingsPath(): string {
  return join(dataDir(), 'settings.json')
}

export function dbPath(): string {
  return join(dataDir(), 'simplemail.db')
}

export function logsDir(): string {
  return ensureDir(join(dataDir(), 'logs'))
}

/**
 * Atomic JSON write (write temp, fsync-ish rename) so a crash cannot truncate
 * settings (2.6).
 */
export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, path)
}

export function readJson<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}
