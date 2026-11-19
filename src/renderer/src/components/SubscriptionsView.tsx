import { useMemo, useState } from 'react'
import { useStore } from '../store'

type SortMode = 'volume' | 'recent' | 'unread' | 'rate'

export function SubscriptionsView() {
  const subscriptions = useStore((s) => s.subscriptions)
  const unsubscribe = useStore((s) => s.unsubscribe)
  const openSenderMove = useStore((s) => s.openSenderMove)
  const actionSender = useStore((s) => s.actionSender)
  const selectAccount = useStore((s) => s.selectAccount)
  const selectTarget = useStore((s) => s.selectTarget)
  const openMessage = useStore((s) => s.openMessage)
  const accountId = useStore((s) => s.accountId)
  const toast = useStore((s) => s.toast)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortMode>('volume')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [showUnsubscribed, setShowUnsubscribed] = useState(true)

  async function open(row: { folderPath: string; uid: number }) {
    if (!accountId) return
    await selectTarget({ kind: 'mail', accountId, folderPath: row.folderPath, name: row.folderPath })
    await openMessage(row.uid, row.folderPath)
  }

  function ask(row: (typeof subscriptions)[number]) {
    // RFC 2369/8058 order: one-click, then mailto, then a plain browser link.
    const method = row.oneClick ? 'oneClick' : row.hasMailto ? 'mailto' : row.hasHttps ? 'browser' : null
    if (!method) {
      toast('info', 'This sender offers no usable unsubscribe method.')
      return
    }
    const label =
      method === 'oneClick'
        ? `Send a one-click unsubscribe to ${row.address}?`
        : method === 'browser'
          ? `Open the unsubscribe page for ${row.address} in your browser?`
          : `Send an unsubscribe email to ${row.address}?`
    if (!window.confirm(label)) return
    void unsubscribe(row, method)
  }

  const baseRows = useMemo(
    () => (showUnsubscribed ? subscriptions : subscriptions.filter((row) => !row.requestedAt)),
    [subscriptions, showUnsubscribed]
  )
  const hiddenUnsubscribed = subscriptions.filter((row) => row.requestedAt).length

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const rows = baseRows.filter((row) => {
      if (unreadOnly && row.unread === 0) return false
      if (!needle) return true
      return (
        row.name.toLowerCase().includes(needle) || row.address.toLowerCase().includes(needle)
      )
    })
    const sorted = [...rows]
    sorted.sort((a, b) => {
      if (sort === 'recent') return b.lastDate - a.lastDate
      if (sort === 'unread') return b.unread - a.unread || b.lastDate - a.lastDate
      if (sort === 'rate') return b.approxPerMonth - a.approxPerMonth || b.lastDate - a.lastDate
      return b.count - a.count || b.lastDate - a.lastDate
    })
    return sorted
  }, [baseRows, query, sort, unreadOnly])

  const totals = useMemo(
    () =>
      baseRows.reduce(
        (sum, row) => ({ messages: sum.messages + row.count, unread: sum.unread + row.unread }),
        { messages: 0, unread: 0 }
      ),
    [baseRows]
  )

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-white dark:bg-slate-900">
      <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Subscriptions and promotions</h2>
            <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
              Built locally from your cached mail. Classifications are suggestions; nothing is moved or hidden automatically.
            </p>
          </div>
          <button className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => accountId && void selectAccount(accountId)}>
            Back to mail
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
          <input
            className="w-56 rounded border border-slate-300 px-2 py-1 text-[11.5px] dark:border-slate-700 dark:bg-slate-950"
            aria-label="Filter subscriptions"
            placeholder="Filter sender or address…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <select
            className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
            aria-label="Sort subscriptions"
            value={sort}
            onChange={(event) => setSort(event.target.value as SortMode)}
          >
            <option value="volume">Most messages</option>
            <option value="recent">Most recent</option>
            <option value="unread">Most unread</option>
            <option value="rate">Highest per-month rate</option>
          </select>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={unreadOnly} onChange={(event) => setUnreadOnly(event.target.checked)} />
            Unread only
          </label>
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={showUnsubscribed}
              onChange={(event) => setShowUnsubscribed(event.target.checked)}
            />
            Show unsubscribed{hiddenUnsubscribed ? ` (${hiddenUnsubscribed})` : ''}
          </label>
          <span className="text-slate-500 dark:text-slate-400">
            {visible.length} of {baseRows.length} sender{baseRows.length === 1 ? '' : 's'} ·{' '}
            {totals.messages} messages · {totals.unread} unread
            {!showUnsubscribed && hiddenUnsubscribed ? ` · ${hiddenUnsubscribed} hidden` : ''}
          </span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {subscriptions.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">
            No subscriptions detected yet. Sync your mailbox to classify cached mail.
          </p>
        ) : baseRows.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">
            No active subscriptions. {hiddenUnsubscribed} unsubscribed sender{hiddenUnsubscribed === 1 ? '' : 's'} hidden — enable “Show unsubscribed” to review history.
          </p>
        ) : visible.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">No senders match this filter.</p>
        ) : (
          <table className="w-full text-[12px]">
            <thead className="sticky top-0 bg-slate-50 text-left text-[10.5px] uppercase tracking-wide text-slate-500 dark:bg-slate-950">
              <tr>
                <th className="px-4 py-2">Sender</th>
                <th className="px-2 py-2">Messages</th>
                <th className="px-2 py-2">Per month</th>
                <th className="px-2 py-2">Unread</th>
                <th className="px-2 py-2">Last received</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.address} className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                  <td className="max-w-[320px] px-4 py-2">
                    <button className="block truncate text-left font-medium hover:underline" onClick={() => void open(row)}>
                      {row.name}
                    </button>
                    <span className="block truncate text-[10.5px] text-slate-500">{row.address}</span>
                    {row.requestedAt ? (
                      <span className="mt-0.5 inline-block rounded bg-emerald-50 px-1.5 py-0.5 text-[9.5px] text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
                        Unsubscribed {new Date(row.requestedAt).toLocaleDateString()}
                      </span>
                    ) : null}
                    {row.followUpDue ? (
                      <span className="mt-0.5 block text-[10px] text-amber-800 dark:text-amber-300">
                        Still mailing {row.followUpDays ?? 14}+ days after unsubscribe
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2">{row.count}</td>
                  <td className="px-2 py-2">{row.approxPerMonth}</td>
                  <td className="px-2 py-2">
                    {row.unread > 0 ? (
                      <span className="rounded-full bg-blue-700 px-1.5 text-[10px] font-semibold text-white">
                        {row.unread}
                      </span>
                    ) : (
                      <span className="text-slate-400">0</span>
                    )}
                  </td>
                  <td className="px-2 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                    {row.lastDate ? new Date(row.lastDate).toLocaleDateString() : '—'}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      <button
                        className="rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        onClick={() => void openSenderMove(row.address)}
                      >
                        Move
                      </button>
                      <button
                        className="rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        onClick={() => void actionSender(row.address, 'archive')}
                      >
                        Archive
                      </button>
                      <button
                        className="rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        onClick={() => void actionSender(row.address, 'delete')}
                      >
                        Delete
                      </button>
                      {row.followUpDue && (
                        <button
                          className="rounded border border-amber-300 px-1.5 py-0.5 text-[10.5px] text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-200 dark:hover:bg-amber-950"
                          onClick={() => void actionSender(row.address, 'junk')}
                        >
                          Report junk
                        </button>
                      )}
                      {row.unsubscribeAvailable ? (
                        <button className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => ask(row)}>
                          {row.requestedAt ? 'Unsubscribe again' : 'Unsubscribe'}
                        </button>
                      ) : (
                        <span className="text-[10.5px] text-slate-400">no unsubscribe offered</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
