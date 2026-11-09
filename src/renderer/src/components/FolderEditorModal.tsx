import { useEffect, useState } from 'react'
import { useStore } from '../store'

/** Create/rename a folder (label). Validation errors are surfaced by the store. */
export function FolderEditorModal() {
  const dialog = useStore((s) => s.folderDialog)
  const close = useStore((s) => s.closeFolderDialog)
  const submit = useStore((s) => s.submitFolderDialog)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setName(dialog?.initialName ?? '')
  }, [dialog])

  if (!dialog) return null
  const creating = dialog.mode === 'create'
  const title = creating ? (dialog.parentPath ? 'New subfolder' : 'New folder') : 'Rename folder'

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <form
        className="w-[min(460px,94vw)] rounded-xl bg-white p-5 shadow-2xl dark:bg-slate-900"
        onSubmit={async (event) => {
          event.preventDefault()
          setBusy(true)
          await submit(name)
          setBusy(false)
        }}
      >
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          {creating && dialog.parentPath ? `Inside ${dialog.parentPath}` : 'Top-level folder'}
          {' · '}Gmail labels and other IMAP folders are the same thing here.
        </p>
        <label className="mt-3 block">
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Folder name
          </span>
          <input
            autoFocus
            aria-label="Folder name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            className="w-full rounded border border-slate-300 px-2 py-1 text-[13px] dark:border-slate-700 dark:bg-slate-950"
          />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            className="rounded border px-3 py-1.5 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="rounded bg-blue-700 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {busy ? 'Saving…' : creating ? 'Create folder' : 'Rename folder'}
          </button>
        </div>
      </form>
    </div>
  )
}
