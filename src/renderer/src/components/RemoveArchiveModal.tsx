import { useStore } from '../store'

/**
 * Explicit confirmation for removing an imported archive (deletes local mail
 * and attachments) or detaching a linked PST (file stays untouched).
 */
export function RemoveArchiveModal() {
  const archive = useStore((s) => s.archiveToRemove)
  const cancel = useStore((s) => s.cancelRemoveArchive)
  const confirm = useStore((s) => s.confirmRemoveArchive)

  if (!archive) return null
  const attached = archive.mode === 'attach'
  const action = attached ? 'Detach archive' : 'Remove archive'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      role="dialog"
      aria-modal="true"
      aria-label={action}
    >
      <div className="w-[min(560px,94vw)] rounded-xl bg-white p-5 shadow-2xl dark:bg-slate-900">
        <h2 className="text-sm font-semibold">{action}?</h2>
        <p className="mt-1 break-all text-[11.5px] text-slate-500 dark:text-slate-400">
          {archive.name}
          {archive.sourcePath ? ` · ${archive.sourcePath}` : ''}
        </p>

        <div className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[11.5px] leading-relaxed text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          {attached ? (
            <>
              This removes SimpleMail’s link to the Outlook data file and its cached folder tree.
              The PST file itself is <strong>not modified or deleted</strong>. You can attach it again later.
            </>
          ) : (
            <>
              This deletes <strong>{archive.mailMessages.toLocaleString()} imported messages</strong> and
              their stored attachments from SimpleMail’s local archive. The original PST file is{' '}
              <strong>not modified or deleted</strong>, but this removal <strong>cannot be undone</strong>.
              Import the PST again if you need the mail back.
            </>
          )}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            autoFocus
            className="rounded border px-3 py-1.5 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={cancel}
          >
            Cancel
          </button>
          <button
            className="rounded bg-red-700 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-red-800"
            onClick={() => void confirm()}
          >
            {action}
          </button>
        </div>
      </div>
    </div>
  )
}
