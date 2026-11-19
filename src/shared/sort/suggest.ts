import type { FolderSuggestion, MailAddress, MoveHistoryEntry } from '../types'

export interface SuggestInput {
  from: MailAddress[]
  listId?: string
  /** Folders where other messages of this thread already live. */
  threadFolders?: string[]
  history: MoveHistoryEntry[]
  /** Folder paths available on the account. */
  folders: string[]
  now: number
  minEvidence?: number
  minConfidence?: number
  limit?: number
}

const HALF_LIFE_DAYS = 90

function recencyWeight(lastAt: number, now: number): number {
  const ageDays = Math.max(0, (now - lastAt) / 86_400_000)
  return Math.max(0.1, Math.pow(0.5, ageDays / HALF_LIFE_DAYS))
}

export function senderKey(from: MailAddress[]): string {
  return (from[0]?.address ?? '').toLowerCase()
}

export function listKey(listId: string | undefined): string {
  return (listId ?? '').toLowerCase()
}

/**
 * History keys are the only identifiers stored with a `sender:`/`list:` prefix.
 * Every writer and reader must go through these helpers: a mismatch between the
 * prefixed write and an unprefixed read silently hides history (as once happened
 * with unsubscribe history).
 */
export function senderHistoryKey(address: string | undefined): string {
  return `sender:${(address ?? '').toLowerCase()}`
}

export function senderHistoryKeyFrom(from: MailAddress[]): string {
  return senderHistoryKey(senderKey(from))
}

export function listHistoryKey(listId: string | undefined): string {
  return `list:${listKey(listId)}`
}

const UNWANTED = new Set(['junk', 'trash', 'deleted'])

/**
 * Deterministic, local-only folder suggestions (SORT-03).
 * Content signals never suggest Junk/Trash; only the user's own move history can.
 */
export function suggestFolders(input: SuggestInput): FolderSuggestion[] {
  const minEvidence = input.minEvidence ?? 2
  const minConfidence = input.minConfidence ?? 0.5
  const limit = input.limit ?? 3
  const now = input.now
  const skey = senderKey(input.from)
  const lkey = listKey(input.listId)
  const available = new Set(input.folders)

  const senderHistory = input.history.filter((h) => h.senderKey === senderHistoryKey(skey))
  const listHistory = lkey ? input.history.filter((h) => h.senderKey === listHistoryKey(lkey)) : []
  const senderTotal = senderHistory.reduce((n, h) => n + h.count, 0)

  const scores = new Map<string, { sender: number; list: number; thread: number }>()
  const ensure = (folder: string): { sender: number; list: number; thread: number } => {
    let entry = scores.get(folder)
    if (!entry) {
      entry = { sender: 0, list: 0, thread: 0 }
      scores.set(folder, entry)
    }
    return entry
  }

  for (const h of senderHistory) {
    if (!available.has(h.folder)) continue
    ensure(h.folder).sender += h.count * recencyWeight(h.lastAt, now)
  }
  for (const h of listHistory) {
    if (!available.has(h.folder)) continue
    ensure(h.folder).list += h.count * recencyWeight(h.lastAt, now)
  }
  for (const folder of input.threadFolders ?? []) {
    if (!available.has(folder)) continue
    if (UNWANTED.has(folder.toLowerCase())) continue
    ensure(folder).thread += 1
  }

  const suggestions: Array<FolderSuggestion & { score: number }> = []
  for (const [folder, s] of scores) {
    const historyScore = s.sender + s.list
    const evidence = senderHistory
      .filter((h) => h.folder === folder)
      .reduce((n, h) => n + h.count, 0) + listHistory.filter((h) => h.folder === folder).reduce((n, h) => n + h.count, 0)
    const fromContentOnly = s.thread > 0 && historyScore === 0
    if (!fromContentOnly && evidence < minEvidence) continue
    // Only the user's own confirmed history may suggest a junk/trash target.
    if (UNWANTED.has(folder.toLowerCase()) && historyScore === 0) continue
    const score = historyScore + s.thread * 1.5
    const confidence = Math.min(0.97, score / (score + 1.5) + (s.thread > 0 && historyScore === 0 ? 0.1 : 0))
    if (confidence < minConfidence) continue

    let reason: string
    if (s.sender > 0) {
      const moved = senderHistory
        .filter((h) => h.folder === folder)
        .reduce((n, h) => n + h.count, 0)
      const share = senderTotal > 0 ? Math.round((moved / Math.max(senderTotal, moved)) * 100) : 100
      reason = `You moved ${moved} message${moved === 1 ? '' : 's'} from this sender here (${share}% of their mail).`
    } else if (s.list > 0) {
      const moved = listHistory.filter((h) => h.folder === folder).reduce((n, h) => n + h.count, 0)
      reason = `You filed ${moved} message${moved === 1 ? '' : 's'} from this mailing list here.`
    } else {
      reason = 'Other messages in this conversation are in this folder.'
    }
    suggestions.push({ folder, confidence: Number(confidence.toFixed(3)), reason, score })
  }

  suggestions.sort((a, b) => b.score - a.score || a.folder.localeCompare(b.folder))
  return suggestions.slice(0, limit).map(({ folder, confidence, reason }) => ({ folder, confidence, reason }))
}

export interface MoveHistoryInput {
  senderKey: string
  folder: string
  at: number
}

/** Applies one user move to the local history with bounded, decayed counts. */
export function recordMove(
  history: MoveHistoryEntry[],
  accountId: string,
  move: MoveHistoryInput,
  now: number
): MoveHistoryEntry[] {
  const key = move.senderKey
  const entry = history.find((h) => h.accountId === accountId && h.senderKey === key && h.folder === move.folder)
  if (entry) {
    entry.count = Math.min(500, entry.count + 1)
    entry.lastAt = now
  } else {
    history.push({ accountId, senderKey: key, folder: move.folder, count: 1, lastAt: now })
  }
  return history.filter((h) => (now - h.lastAt) / 86_400_000 < 365 || h.count >= 2)
}
