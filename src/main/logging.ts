import { appendFileSync, existsSync, statSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { Logger } from '@shared/types'
import { logsDir } from './paths'

const MAX_LOG_BYTES = 2 * 1024 * 1024

const SECRET_KEYS = /token|secret|password|authorization|api[-_]?key|cipher/i
const BODY_KEYS = /^(html|text|body|raw|content|snippet)$/i

function redact(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    if (SECRET_KEYS.test(key)) out[key] = '[redacted]'
    else if (BODY_KEYS.test(key)) out[key] = '[message content omitted]'
    else if (typeof value === 'string' && value.length > 300) out[key] = `${value.slice(0, 300)}…`
    else out[key] = value
  }
  return out
}

/** Bounded, redacted file logger (SEC-06). Never logs bodies or secrets. */
export function createLogger(name = 'main'): Logger {
  const write = (level: string, msg: string, meta?: Record<string, unknown>): void => {
    try {
      const line = JSON.stringify({
        t: new Date().toISOString(),
        level,
        name,
        msg,
        ...(meta ? { meta: redact(meta) } : {})
      })
      const file = join(logsDir(), 'main.log')
      if (existsSync(file) && statSync(file).size > MAX_LOG_BYTES) {
        renameSync(file, join(logsDir(), 'main.old.log'))
      }
      appendFileSync(file, `${line}\n`, 'utf8')
      if (process.env.SIMPLEMAIL_DEBUG) console.error(line)
    } catch {
      /* logging must never break the app */
    }
  }
  return {
    debug: (m, meta) => write('debug', m, meta),
    info: (m, meta) => write('info', m, meta),
    warn: (m, meta) => write('warn', m, meta),
    error: (m, meta) => write('error', m, meta)
  }
}
