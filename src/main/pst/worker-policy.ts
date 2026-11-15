/**
 * Resource policy for the isolated PST parser (PST-05/SEC-09). Kept pure so
 * the limits and messages can be unit-tested without Electron's utilityProcess.
 */

export const PST_WORKER_MEMORY_LIMIT_BYTES = 768 * 1024 * 1024
export const PST_WORKER_HEARTBEAT_MS = 15_000
export const PST_WORKER_HEARTBEAT_TIMEOUT_MS = 10_000

export interface WorkerMetricLike {
  pid: number
  memory?: { workingSetSize?: number }
}

/** Converts Electron's KB working-set metric to bytes for a known PID. */
export function pstWorkerMemoryBytes(
  metrics: readonly WorkerMetricLike[],
  pid: number | undefined
): number | null {
  if (!pid) return null
  const metric = metrics.find((entry) => entry.pid === pid)
  const kb = metric?.memory?.workingSetSize
  return typeof kb === 'number' && Number.isFinite(kb) ? kb * 1024 : null
}

export function pstWorkerMemoryLimitMessage(limitBytes: number): string {
  const limitMb = Math.round(limitBytes / (1024 * 1024))
  return `The PST parser exceeded its ${limitMb} MB memory limit. The archive may be damaged or unusually large. Close Outlook, copy the PST to a local folder, and try importing a smaller folder selection.`
}

export function pstWorkerUnresponsiveMessage(): string {
  return 'The PST parser stopped responding (heartbeat timeout). Close Outlook, copy the PST to a local folder, and try again.'
}

export function pstWorkerTimeoutMessage(label: string, timeoutMs: number): string {
  return `The PST parser did not respond in time while ${label} (${Math.round(
    timeoutMs / 1000
  )} s). The file may be on a slow or locked drive, or it may be damaged. Close Outlook, copy the PST to a local folder, and try again.`
}
