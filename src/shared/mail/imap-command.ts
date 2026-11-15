import type { Capabilities, MailboxState } from '../types'

/**
 * IMAP command building helpers. These are pure string planners so the risky
 * parts (UID sets, quoting, charset) are unit-tested without a server.
 */

/** IMAP modified UTF-7 mailbox encoding (RFC 3501 5.1.3). */
export function encodeMailboxName(name: string): string {
  let out = ''
  let pending: number[] = []
  const flush = (): void => {
    if (!pending.length) return
    const buf = BufferLike.fromUtf16(pending)
    out += `&${buf.toString('base64').replace(/\//g, ',').replace(/=+$/, '')}-`
    pending = []
  }
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x20 && code <= 0x7e) {
      flush()
      out += ch === '&' ? '&-' : ch
    } else {
      if (code > 0xffff) {
        const c = code - 0x10000
        pending.push(0xd800 + (c >> 10), 0xdc00 + (c & 0x3ff))
      } else {
        pending.push(code)
      }
    }
  }
  flush()
  return out
}

/** Minimal UTF-16BE encoder so shared/ stays browser-safe (no Buffer). */
const BufferLike = {
  fromUtf16(units: number[]): { toString(enc: 'base64'): string } {
    const bytes = new Uint8Array(units.length * 2)
    units.forEach((u, i) => {
      bytes[i * 2] = (u >> 8) & 0xff
      bytes[i * 2 + 1] = u & 0xff
    })
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    return { toString: () => btoa(binary) }
  }
}

export function quoteMailbox(path: string): string {
  const encoded = /[^\x20-\x7e]/.test(path) ? encodeMailboxName(path) : path
  return `"${encoded.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Compresses sorted UIDs into IMAP ranges: [1,2,3,7] -> "1:3,7". */
export function buildUidSet(uids: number[]): string {
  const sorted = [...new Set(uids)].filter((u) => Number.isInteger(u) && u > 0).sort((a, b) => a - b)
  if (!sorted.length) return ''
  const parts: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    const uid = sorted[i]
    if (uid === prev + 1) {
      prev = uid
      continue
    }
    parts.push(start === prev ? `${start}` : `${start}:${prev}`)
    start = uid
    prev = uid
  }
  parts.push(start === prev ? `${start}` : `${start}:${prev}`)
  return parts.join(',')
}

export function buildFlagCommand(flags: string[], mode: 'add' | 'remove' | 'set'): string {
  const op = mode === 'add' ? '+' : mode === 'remove' ? '-' : ''
  return `FLAGS.SILENT (${flags.map((f) => (op ? `${op}${f}` : f)).join(' ')})`
}

export interface SyncCacheState {
  uidValidity: number
  uidNext: number
  highestModSeq?: number
  /** Highest UID below the cached range that still needs fetching; 0 = none. */
  backfillUid?: number
}

export interface SyncPlan {
  kind: 'initial' | 'reset' | 'incremental' | 'flags' | 'none'
  /** Inclusive UID ranges to fetch, possibly bounded by maxInitial. */
  fetchRanges: Array<[number, number]>
  /** When true the local folder cache must be dropped first. */
  reset: boolean
  nextUidNext: number
  nextHighestModSeq?: number
  /** Highest UID still pending progressive backfill; 0 when complete. */
  nextBackfillUid: number
}

/**
 * Pinned sync planner (MAIL-03 / 2.4.1).
 * Prevents stale UIDs after UIDVALIDITY changes and unbounded initial sync.
 */
export function planSync(
  cached: SyncCacheState | null,
  server: Pick<MailboxState, 'uidValidity' | 'uidNext' | 'highestModSeq' | 'exists'>,
  opts: { maxInitial: number } = { maxInitial: 500 }
): SyncPlan {
  const serverUidNext = Math.max(1, server.uidNext)
  if (!cached || cached.uidValidity !== server.uidValidity) {
    const from = Math.max(1, serverUidNext - opts.maxInitial)
    const to = serverUidNext - 1
    return {
      kind: cached ? 'reset' : 'initial',
      fetchRanges: to >= from ? [[from, to]] : [],
      reset: Boolean(cached),
      nextUidNext: serverUidNext,
      nextHighestModSeq: server.highestModSeq,
      nextBackfillUid: Math.max(0, from - 1)
    }
  }
  if (serverUidNext > cached.uidNext) {
    return {
      kind: 'incremental',
      fetchRanges: [[cached.uidNext, serverUidNext - 1]],
      reset: false,
      nextUidNext: serverUidNext,
      nextHighestModSeq: server.highestModSeq,
      nextBackfillUid: Math.max(0, cached.backfillUid ?? 0)
    }
  }
  if (
    server.highestModSeq != null &&
    cached.highestModSeq != null &&
    server.highestModSeq > cached.highestModSeq
  ) {
    return {
      kind: 'flags',
      fetchRanges: [],
      reset: false,
      nextUidNext: serverUidNext,
      nextHighestModSeq: server.highestModSeq,
      nextBackfillUid: Math.max(0, cached.backfillUid ?? 0)
    }
  }
  return {
    kind: 'none',
    fetchRanges: [],
    reset: false,
    nextUidNext: serverUidNext,
    nextHighestModSeq: server.highestModSeq ?? cached.highestModSeq,
    nextBackfillUid: Math.max(0, cached.backfillUid ?? 0)
  }
}

/**
 * Returns the next older UID range to cache. Backfill walks downward from the
 * initial newest-window floor until UID 1, so a bounded first sync still ends
 * with the complete folder cached across progressive passes.
 */
export function planBackfill(
  backfillUid: number | undefined,
  pageSize: number
): { fetchRange: [number, number] | null; nextBackfillUid: number } {
  if (!backfillUid || backfillUid <= 0 || !Number.isFinite(backfillUid)) {
    return { fetchRange: null, nextBackfillUid: 0 }
  }
  const to = Math.floor(backfillUid)
  const size = Math.max(1, Math.floor(pageSize))
  const from = Math.max(1, to - size + 1)
  return { fetchRange: [from, to], nextBackfillUid: from - 1 }
}

export type MoveCommand = 'MOVE' | 'COPY' | 'STORE_DELETED' | 'UID_EXPUNGE'

/** Chooses MOVE, or the COPY/STORE/UID EXPUNGE fallback (SORT-05). */
export function planMoveCommands(caps: Pick<Capabilities, 'move' | 'uidplus'>, count: number): MoveCommand[] {
  if (count <= 0) return []
  if (caps.move) return ['MOVE']
  if (caps.uidplus) return ['COPY', 'STORE_DELETED', 'UID_EXPUNGE']
  // Without UIDPLUS we still avoid a plain EXPUNGE (it could remove unrelated
  // messages); the caller must report that expunge is unavailable.
  return ['COPY', 'STORE_DELETED']
}

export function chunkUids(uids: number[], size: number): number[][] {
  if (size <= 0) throw new Error('chunk size must be positive')
  const out: number[][] = []
  for (let i = 0; i < uids.length; i += size) out.push(uids.slice(i, i + size))
  return out
}
