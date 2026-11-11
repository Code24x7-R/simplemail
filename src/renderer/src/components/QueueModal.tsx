import { useEffect, useState } from 'react'
import type { OutboxItem } from '@shared/types'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'

function describe(item: OutboxItem): string {
  const payload = item.payload
  if (item.op === 'move') {
    const count = Array.isArray(payload.uids) ? payload.uids.length : 0
    return `Move ${count} message${count === 1 ? '' : 's'} from ${String(payload.from ?? '?')} to ${String(payload.to ?? '?')}`
  }
  if (item.op === 'flags') {
    const count = Array.isArray(payload.uids) ? payload.uids.length : 0
    const flags = Array.isArray(payload.flags) ? payload.flags.join(', ') : 'flag change'
    return `Update ${count} message${count === 1 ? '' : 's'} in ${String(payload.folderPath ?? '?')} (${flags})`
  }
  return item.op
}

export function QueueModal({ onClose }: { onClose: () => void }): React.JSX.Element {
  const accountId = useStore((s) => s.accountId)
  const toast = useStore((s) => s.toast)
  const [items, setItems] = useState<OutboxItem[]>([])
  const [busy, setBusy] = useState<number | 'all' | null>(null)

  useEffect(() => {
    if (!accountId) return
    let active = true
    void invoke('outbox:list', { accountId })
      .then((result) => {
        if (active && Array.isArray(result)) setItems(result as OutboxItem[])
      })
      .catch((err) => toast('error', errorMessage(err)))
    return () => {
      active = false
    }
  }, [accountId, toast])

  async function retry(id: number): Promise<void> {
    if (!accountId) return
    setBusy(id)
    try {
      const result = (await invoke('outbox:retry', { accountId, id })) as OutboxItem[]
      setItems(result)
      toast('success', 'Queued action retried')
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function retryAll(): Promise<void> {
    if (!accountId) return
    setBusy('all')
    try {
      const result = (await invoke('outbox:retryAll', { accountId })) as OutboxItem[]
      setItems(result)
      toast('success', 'Queued actions replayed')
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function cancel(item: OutboxItem): Promise<void> {
    if (!accountId) return
    if (!window.confirm('Cancel this queued action? It will not be applied to the mailbox.')) return
    setBusy(item.id)
    try {
      const result = (await invoke('outbox:cancel', { accountId, id: item.id })) as OutboxItem[]
      setItems(result)
      toast('success', 'Queued action cancelled')
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" role="dialog" aria-modal="true" aria-label="Offline queue">
      <div className="flex max-h-[min(680px,90vh)] w-[min(760px,94vw)] flex-col rounded-xl bg-white shadow-2xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold">Offline queue</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Actions wait here until the mailbox reconnects. Retry applies them in order.
            </p>
          </div>
          <button
            className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={onClose}
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {items.length === 0 ? (
            <p className="text-[12px] text-slate-500 dark:text-slate-400">The queue is empty.</p>
          ) : (
            <ul className="space-y-2">
              {items.map((item) => (
                <li
                  key={item.id}
                  className="rounded border border-slate-200 p-2 text-[12px] dark:border-slate-700"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate">{describe(item)}</p>
                      <p className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                        {item.status === 'error' ? 'Failed' : 'Pending'} · {item.attempts} attempt
                        {item.attempts === 1 ? '' : 's'}
                      </p>
                      {item.error && (
                        <p className="mt-1 rounded bg-red-50 px-2 py-1 text-[10.5px] text-red-800 dark:bg-red-950 dark:text-red-200">
                          {item.error}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        onClick={() => void retry(item.id)}
                        disabled={busy !== null}
                      >
                        {busy === item.id ? 'Retrying…' : 'Retry'}
                      </button>
                      <button
                        className="rounded border border-red-300 px-2 py-0.5 text-[11px] text-red-800 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                        onClick={() => void cancel(item)}
                        disabled={busy !== null}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex justify-between border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <button
            className="rounded border px-3 py-1 text-[12px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={() => void retryAll()}
            disabled={busy !== null || items.length === 0}
          >
            {busy === 'all' ? 'Retrying…' : 'Retry all'}
          </button>
          <button
            className="rounded border px-3 py-1 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
