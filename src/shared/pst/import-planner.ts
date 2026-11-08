import type { ImportCursor, ImportProgress } from '../types'

export interface ImportPlanFolder {
  folderPath: string
  total: number
}

export interface ImportPlanItem {
  folderPath: string
  startIndex: number
  total: number
}

/**
 * Resumable PST import planner (PST-10).
 * A cursor stores the last imported source index per folder, so a cancelled or
 * crashed import resumes exactly where it stopped and never duplicates work.
 */
export function planImport(
  folders: ImportPlanFolder[],
  cursors: ImportCursor[]
): { items: ImportPlanItem[]; completed: boolean } {
  const byFolder = new Map(cursors.map((c) => [c.folderPath, c.lastIndex]))
  const items: ImportPlanItem[] = []
  for (const folder of folders) {
    const last = byFolder.get(folder.folderPath)
    const startIndex = last == null ? 0 : last + 1
    if (startIndex >= folder.total) continue
    items.push({ folderPath: folder.folderPath, startIndex, total: folder.total })
  }
  return { items, completed: items.length === 0 }
}

export function emptyProgress(foldersTotal: number, messagesTotal = 0): ImportProgress {
  return {
    foldersDone: 0,
    foldersTotal,
    messagesTotal,
    messagesImported: 0,
    messagesSkipped: 0,
    duplicates: 0,
    failed: 0,
    bytes: 0
  }
}

export function advanceProgress(
  progress: ImportProgress,
  delta: Partial<Pick<ImportProgress, 'messagesImported' | 'messagesSkipped' | 'duplicates' | 'failed' | 'bytes'>>,
  currentFolder?: string
): ImportProgress {
  return {
    ...progress,
    messagesImported: progress.messagesImported + (delta.messagesImported ?? 0),
    messagesSkipped: progress.messagesSkipped + (delta.messagesSkipped ?? 0),
    duplicates: progress.duplicates + (delta.duplicates ?? 0),
    failed: progress.failed + (delta.failed ?? 0),
    bytes: progress.bytes + (delta.bytes ?? 0),
    currentFolder: currentFolder ?? progress.currentFolder
  }
}

export function estimateImportSeconds(mailMessages: number, totalBytes: number): number {
  // Measured on a real 5,772-message PST: ~20 messages/sec end-to-end through
  // the isolated parser, archive writes and sanitization.
  const perMessage = mailMessages / 20
  const perMb = totalBytes / (8 * 1024 * 1024)
  return Math.max(1, Math.round(Math.max(perMessage, perMb)))
}
