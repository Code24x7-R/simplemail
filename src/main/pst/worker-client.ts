import { app, utilityProcess, type UtilityProcess } from 'electron'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { PstFolderInfo, PstItemSummary, PstMessage, PstReader, PstScanResult } from '@shared/types'
import { PstParserUnavailableError, type PstParserFailureKind } from '@shared/pst/errors'
import {
  PST_WORKER_HEARTBEAT_MS,
  PST_WORKER_HEARTBEAT_TIMEOUT_MS,
  PST_WORKER_MEMORY_LIMIT_BYTES,
  pstWorkerMemoryBytes,
  pstWorkerMemoryLimitMessage,
  pstWorkerTimeoutMessage,
  pstWorkerUnresponsiveMessage
} from './worker-policy'

const envelopeSchema = z.union([
  z.object({ id: z.number(), ok: z.literal(true), data: z.unknown().optional() }),
  z.object({ id: z.number(), ok: z.literal(false), error: z.string().max(4000) })
])

type Pending = { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }

/**
 * Main-process handle for the isolated PST parser (PST-05/SEC-09). Requests are
 * timed out and zod-validated. The worker is killed on a timeout, heartbeat
 * failure, V8 crash, or when its working set exceeds the memory limit, and the
 * pending operation receives an actionable error. A later open creates a new
 * worker, so a hostile archive cannot leave a stuck process behind.
 */
export class WorkerPstReader implements PstReader {
  private child: UtilityProcess
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private disposed = false
  private failed = false
  private closing = false
  private heartbeatTimer?: NodeJS.Timeout
  private memoryTimer?: NodeJS.Timeout

  private constructor(
    private readonly log?: { warn(msg: string, meta?: Record<string, unknown>): void }
  ) {
    this.child = this.spawn()
    this.startGuards()
  }

  private spawn(): UtilityProcess {
    const workerPath = fileURLToPath(new URL('./pst-worker.js', import.meta.url))
    const child = utilityProcess.fork(workerPath, [], {
      serviceName: 'SimpleMail PST parser',
      // V8 dies before the working-set monitor becomes the only line of defence.
      execArgv: ['--max-old-space-size=512', '--expose-gc']
    })
    child.on('message', (message: unknown) => {
      const parsed = envelopeSchema.safeParse(message)
      if (!parsed.success) return
      const pending = this.pending.get(parsed.data.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(parsed.data.id)
      if (parsed.data.ok) pending.resolve(parsed.data.data)
      else pending.reject(new Error(parsed.data.error))
    })
    child.on('error', (type, location) => {
      this.failWorker(`The PST parser crashed (${type} at ${location}).`, 'crash')
    })
    child.on('exit', (code) => {
      if (this.closing || this.disposed) return
      this.failWorker(`The PST parser stopped unexpectedly (exit code ${code}).`, 'crash')
    })
    return child
  }

  private startGuards(): void {
    this.heartbeatTimer = setInterval(() => {
      void this.heartbeat()
    }, PST_WORKER_HEARTBEAT_MS)
    this.memoryTimer = setInterval(() => this.checkMemory(), 2_000)
  }

  private stopGuards(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.memoryTimer) clearInterval(this.memoryTimer)
    this.heartbeatTimer = undefined
    this.memoryTimer = undefined
  }

  private async heartbeat(): Promise<void> {
    if (this.disposed || this.failed) return
    // Never probe while a legitimate long parse is in flight: a synchronous PST
    // walk cannot answer the ping until it returns.
    if (this.pending.size > 0) return
    try {
      await this.request('ping', {}, PST_WORKER_HEARTBEAT_TIMEOUT_MS)
    } catch {
      if (!this.failed && !this.disposed) this.failWorker(pstWorkerUnresponsiveMessage(), 'heartbeat')
    }
  }

  private checkMemory(): void {
    if (this.disposed || this.failed) return
    const pid = this.child.pid
    if (!pid) return
    try {
      const bytes = pstWorkerMemoryBytes(app.getAppMetrics(), pid)
      if (bytes != null && bytes > PST_WORKER_MEMORY_LIMIT_BYTES) {
        this.failWorker(pstWorkerMemoryLimitMessage(PST_WORKER_MEMORY_LIMIT_BYTES), 'memory')
      }
    } catch {
      /* metrics are unavailable during shutdown */
    }
  }

  private failWorker(reason: string, kind: PstParserFailureKind = 'crash'): void {
    if (this.failed || this.disposed) return
    this.failed = true
    this.stopGuards()
    this.log?.warn('PST parser stopped', { reason })
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new PstParserUnavailableError(reason, kind))
    }
    this.pending.clear()
    try {
      this.child.kill()
    } catch {
      /* already gone */
    }
  }

  static async create(path: string, log?: { warn(msg: string, meta?: Record<string, unknown>): void }): Promise<WorkerPstReader> {
    const reader = new WorkerPstReader(log)
    const scan = (await reader.request('open', { path }, 300_000)) as PstScanResult
    reader.scanResult = scan
    return reader
  }

  private request(cmd: string, payload: Record<string, unknown> = {}, timeoutMs = 180_000): Promise<unknown> {
    if (this.disposed || this.failed) {
      return Promise.reject(new PstParserUnavailableError('PST reader is closed', 'crash'))
    }
    const id = this.nextId++
    const label =
      cmd === 'list'
        ? 'reading a folder page'
        : cmd === 'message'
          ? 'reading a message'
          : cmd === 'open'
            ? 'opening the archive'
            : cmd === 'ping'
              ? 'checking the parser'
              : 'closing the archive'
    const started = Date.now()
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        const message = pstWorkerTimeoutMessage(label, timeoutMs)
        this.log?.warn('PST parser request timed out', { cmd, timeoutMs, elapsed: Date.now() - started })
        this.failWorker(message, 'timeout')
        reject(new PstParserUnavailableError(message, 'timeout'))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          const elapsed = Date.now() - started
          if (elapsed > 5000) this.log?.warn('PST parser slow request', { cmd, elapsed })
          resolve(value)
        },
        reject,
        timer
      })
      this.child.postMessage({ id, cmd, ...payload })
    })
  }

  async open(_path: string): Promise<PstScanResult> {
    // Already opened in create(); return the stored scan.
    return this.scanResult
  }

  private scanResult: PstScanResult = {
    format: 'unknown',
    folders: [],
    totalMessages: 0,
    mailMessages: 0,
    skippedClasses: {},
    totalBytes: 0,
    estimatedSeconds: 0
  }

  setScan(scan: PstScanResult): void {
    this.scanResult = scan
  }

  async folders(): Promise<PstFolderInfo[]> {
    return (await this.request('folders')) as PstFolderInfo[]
  }

  async listMessages(folderPath: string, offset: number, limit: number): Promise<PstItemSummary[]> {
    return (await this.request('list', { folderPath, offset, limit }, 300_000)) as PstItemSummary[]
  }

  async message(uid: number): Promise<PstMessage> {
    return (await this.request('message', { uid }, 300_000)) as PstMessage
  }

  async close(): Promise<void> {
    if (this.disposed) return
    this.closing = true
    this.stopGuards()
    if (this.pending.size > 0) {
      // A synchronous PST request may be wedged. Do not wait for the 10 s
      // graceful close request: reject the importer's pending page/message so
      // cancellation can unwind immediately.
      this.disposed = true
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer)
        pending.reject(new PstParserUnavailableError('PST reader is closed', 'crash'))
      }
      this.pending.clear()
      try {
        this.child.kill()
      } catch {
        /* already gone */
      }
      return
    }
    try {
      await this.request('close', {}, 10_000)
    } catch {
      /* ignore */
    }
    this.disposed = true
    try {
      this.child.kill()
    } catch {
      /* already gone */
    }
  }
}
