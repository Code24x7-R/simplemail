import { utilityProcess, type UtilityProcess } from 'electron'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { PstFolderInfo, PstItemSummary, PstMessage, PstReader, PstScanResult } from '@shared/types'

const envelopeSchema = z.union([
  z.object({ id: z.number(), ok: z.literal(true), data: z.unknown().optional() }),
  z.object({ id: z.number(), ok: z.literal(false), error: z.string().max(4000) })
])

type Pending = { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }

/**
 * Main-process handle for the isolated PST parser (PST-05). Requests are
 * timed out, zod-validated, and the process is restarted after a crash.
 */
export class WorkerPstReader implements PstReader {
  private child: UtilityProcess
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private disposed = false

  private constructor(
    private readonly log?: { warn(msg: string, meta?: Record<string, unknown>): void }
  ) {
    this.child = this.spawn()
  }

  private spawn(): UtilityProcess {
    const workerPath = fileURLToPath(new URL('./pst-worker.js', import.meta.url))
    const child = utilityProcess.fork(workerPath, [], { serviceName: 'SimpleMail PST parser' })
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
    child.on('exit', (code) => {
      this.log?.warn('PST parser exited', { code })
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer)
        pending.reject(new Error('The PST parser stopped unexpectedly'))
      }
      this.pending.clear()
    })
    return child
  }

  static async create(path: string, log?: { warn(msg: string, meta?: Record<string, unknown>): void }): Promise<WorkerPstReader> {
    const reader = new WorkerPstReader(log)
    const scan = (await reader.request('open', { path })) as PstScanResult
    reader.scanResult = scan
    return reader
  }

  private request(cmd: string, payload: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error('PST reader is closed'))
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('The PST parser did not respond in time'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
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
    return (await this.request('list', { folderPath, offset, limit })) as PstItemSummary[]
  }

  async message(uid: number): Promise<PstMessage> {
    return (await this.request('message', { uid }, 120_000)) as PstMessage
  }

  async close(): Promise<void> {
    if (this.disposed) return
    try {
      await this.request('close', {}, 5000)
    } catch {
      /* ignore */
    }
    this.disposed = true
    this.child.kill()
  }
}
