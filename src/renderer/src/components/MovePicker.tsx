import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'

export function MovePicker() {
  const move = useStore((s) => s.move)
  const folders = useStore((s) => s.folders)
  const mruFolders = useStore((s) => s.mruFolders)
  const close = useStore((s) => s.closeMove)
  const performMove = useStore((s) => s.performMove)
  const accountId = useStore((s) => s.accountId)
  const toast = useStore((s) => s.toast)
  const [filter, setFilter] = useState('')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setCreating(false)
    setNewName('')
    setBusy(false)
  }, [move])

  const filtered = useMemo(
    () => folders.filter((f) => f.path !== move?.from && f.name.toLowerCase().includes(filter.toLowerCase())),
    [folders, filter, move?.from]
  )
  const recent = useMemo(
    () =>
      mruFolders
        .map((path) => folders.find((folder) => folder.path === path))
        .filter((folder): folder is NonNullable<typeof folder> => Boolean(folder) && folder!.path !== move?.from),
    [mruFolders, folders, move?.from]
  )

  if (!move) return null

  async function createAndMove(): Promise<void> {
    if (!accountId) return
    if (
      move &&
      move.uids.length > 50 &&
      !window.confirm(`Create “${newName}” and move ${move.uids.length} messages into it?`)
    ) {
      return
    }
    setBusy(true)
    try {
      const result = (await invoke('folders:create', {
        accountId,
        parentPath: undefined,
        name: newName
      })) as { path: string }
      await performMove(result.path)
    } catch (err) {
      toast('error', errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 pt-24" role="dialog" aria-modal="true" aria-label="Move messages">
      <div className="w-[460px] rounded-xl bg-white p-3 shadow-2xl dark:bg-slate-900">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold">
            Move {move.uids.length} message{move.uids.length === 1 ? '' : 's'}
          </h2>
          <button className="rounded px-2 py-1 text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={close} aria-label="Close">
            ✕
          </button>
        </div>

        {recent.length > 0 && (
          <div className="mb-2 rounded-md border border-slate-200 p-2 dark:border-slate-700">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Recent folders
            </div>
            <div className="flex flex-wrap gap-1">
              {recent.map((folder) => (
                <button
                  key={folder.path}
                  className="rounded border border-slate-300 px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  aria-label={`Move to recent folder ${folder.name}`}
                  onClick={() => {
                    if (move.uids.length > 50 && !window.confirm(`Move ${move.uids.length} messages to ${folder.path}?`)) return
                    void performMove(folder.path)
                  }}
                >
                  {folder.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {move.suggestions.length > 0 && (
          <div className="mb-2 rounded-md bg-blue-50 p-2 dark:bg-blue-950/40">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-blue-800 dark:text-blue-200">
              Suggestions
            </div>
            {move.suggestions.map((suggestion) => (
              <button
                key={suggestion.folder}
                className="mb-1 block w-full rounded bg-white px-2 py-1.5 text-left text-[12px] hover:bg-blue-100 dark:bg-slate-900 dark:hover:bg-slate-800"
                onClick={() => {
                  if (move.uids.length > 50 && !window.confirm(`Move ${move.uids.length} messages to ${suggestion.folder}?`)) return
                  void performMove(suggestion.folder)
                }}
              >
                <span className="font-medium">{suggestion.folder}</span>
                <span className="ml-2 text-[10.5px] text-slate-500">{Math.round(suggestion.confidence * 100)}%</span>
                <span className="block text-[10.5px] text-slate-600 dark:text-slate-400">{suggestion.reason}</span>
              </button>
            ))}
          </div>
        )}

        {creating ? (
          <div className="mb-2 rounded border border-slate-300 p-2 dark:border-slate-700">
            <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              New folder
            </label>
            <input
              autoFocus
              aria-label="New folder name"
              className="mb-1 w-full rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
              placeholder="Folder name"
              value={newName}
              maxLength={120}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newName.trim()) {
                  e.preventDefault()
                  void createAndMove()
                }
              }}
            />
            <div className="flex gap-2">
              <button
                className="rounded bg-blue-700 px-2 py-1 text-[11px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                disabled={busy || !newName.trim()}
                onClick={() => void createAndMove()}
              >
                {busy ? 'Creating…' : 'Create and move'}
              </button>
              <button
                className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                onClick={() => {
                  setCreating(false)
                  setNewName('')
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            className="mb-2 w-full rounded border border-dashed border-slate-300 px-2 py-1.5 text-left text-[11.5px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            aria-label="Create a new folder for this move"
            onClick={() => setCreating(true)}
          >
            + New folder…
          </button>
        )}
        <input
          className="mb-2 w-full rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
          placeholder="Filter folders…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          autoFocus={!creating}
        />
        <div className="max-h-72 overflow-y-auto">
          {filtered.map((folder) => (
            <button
              key={folder.path}
              className="block w-full rounded px-2 py-1.5 text-left text-[12.5px] hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => {
                if (move.uids.length > 50 && !window.confirm(`Move ${move.uids.length} messages to ${folder.path}?`)) return
                void performMove(folder.path)
              }}
            >
              {folder.specialUse === 'none' ? folder.name : `${folder.name} (${folder.specialUse})`}
            </button>
          ))}
          {filtered.length === 0 && <p className="px-2 py-3 text-[12px] text-slate-500">No matching folder.</p>}
        </div>
      </div>
    </div>
  )
}
