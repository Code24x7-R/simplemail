import { useMemo, useState } from 'react'
import { useStore } from '../store'

export function MovePicker() {
  const move = useStore((s) => s.move)
  const folders = useStore((s) => s.folders)
  const close = useStore((s) => s.closeMove)
  const performMove = useStore((s) => s.performMove)
  const [filter, setFilter] = useState('')

  const filtered = useMemo(
    () => folders.filter((f) => f.path !== move?.from && f.name.toLowerCase().includes(filter.toLowerCase())),
    [folders, filter, move?.from]
  )

  if (!move) return null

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

        <input
          className="mb-2 w-full rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
          placeholder="Filter folders…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          autoFocus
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
