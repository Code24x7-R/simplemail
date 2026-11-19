import { useStore, selectionIncludes } from '../store'

/**
 * Actions for a multi-message selection (move, archive, delete, junk and flag).
 * Operations are still user-triggered; destructive moves show the same
 * confirmation rules as single-message actions.
 */
export function BulkActions({ count, compact = false }: { count: number; compact?: boolean }) {
  const target = useStore((s) => s.target)
  const action = useStore((s) => s.action)
  const openMove = useStore((s) => s.openMove)
  const reportJunk = useStore((s) => s.reportJunk)
  const reportNotJunk = useStore((s) => s.reportNotJunk)
  const folders = useStore((s) => s.folders)
  const toggleRead = useStore((s) => s.toggleRead)
  const toggleStar = useStore((s) => s.toggleStar)
  const clearSelection = useStore((s) => s.clearSelection)
  const messages = useStore((s) => s.messages)
  const threadMembers = useStore((s) => s.threadMembers)
  const selectedUids = useStore((s) => s.selectedUids)
  const selectedRefs = useStore((s) => s.selectedRefs)
  if (count < 1) return null

  const readOnly = target?.kind !== 'mail'
  const inJunk =
    target?.kind === 'mail' &&
    folders.find((folder) => folder.path === target.folderPath)?.specialUse === 'junk'
  const loaded = [...messages, ...threadMembers]
  const selection = { selectedRefs, selectedUids }
  const selectedMessages = loaded.filter((message) => selectionIncludes(selection, message))
  const allRead = selectedMessages.length > 0 && selectedMessages.every((message) => message.flags.seen)
  const allStarred =
    selectedMessages.length > 0 && selectedMessages.every((message) => message.flags.flagged)
  const button = compact
    ? 'rounded border border-slate-300 px-1.5 py-0.5 text-[10.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
    : 'rounded border border-slate-300 px-2.5 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'

  if (readOnly) {
    return (
      <div className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[11.5px] text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
        <span>{count} messages selected · archived mail is read-only</span>
        <button className={button} onClick={clearSelection}>
          Clear
        </button>
      </div>
    )
  }

  return (
    <div
      className={
        compact
          ? 'flex flex-wrap items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 dark:border-blue-900 dark:bg-blue-950/50'
          : 'flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/50'
      }
      role="group"
      aria-label={compact ? 'Bulk actions in message list' : 'Bulk actions for selection'}
    >
      <span className={compact ? 'mr-1 text-[10.5px] font-medium text-blue-900 dark:text-blue-100' : 'mr-2 text-[12px] font-medium text-blue-900 dark:text-blue-100'}>
        {count} selected
      </span>
      <button className={button} aria-label="Move selected messages" onClick={() => void openMove()}>
        Move
      </button>
      <button className={button} aria-label="Archive selected messages" onClick={() => void action('archive')}>
        Archive
      </button>
      <button className={button} aria-label="Delete selected messages" onClick={() => void action('delete')}>
        Delete
      </button>
      <button
        className={button}
        aria-label={inJunk ? 'Mark selected messages as not junk' : 'Mark selected messages as junk'}
        onClick={() => void (inJunk ? reportNotJunk() : reportJunk())}
      >
        {inJunk ? 'Not junk' : 'Junk'}
      </button>
      <button
        className={button}
        aria-label={allStarred ? 'Remove star from selected messages' : 'Star selected messages'}
        onClick={() => void toggleStar()}
      >
        {allStarred ? 'Unstar' : 'Star'}
      </button>
      <button
        className={button}
        aria-label={allRead ? 'Mark selected messages as unread' : 'Mark selected messages as read'}
        onClick={() => void toggleRead()}
      >
        {allRead ? 'Mark unread' : 'Mark read'}
      </button>
      <button className={button} aria-label="Clear selection" onClick={clearSelection}>
        Clear
      </button>
    </div>
  )
}
