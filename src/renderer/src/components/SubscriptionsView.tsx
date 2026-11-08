import { useStore } from '../store'

export function SubscriptionsView() {
  const subscriptions = useStore((s) => s.subscriptions)
  const unsubscribe = useStore((s) => s.unsubscribe)
  const selectAccount = useStore((s) => s.selectAccount)
  const selectTarget = useStore((s) => s.selectTarget)
  const openMessage = useStore((s) => s.openMessage)
  const accountId = useStore((s) => s.accountId)
  const toast = useStore((s) => s.toast)

  async function open(row: { folderPath: string; uid: number }) {
    if (!accountId) return
    await selectTarget({ kind: 'mail', accountId, folderPath: row.folderPath, name: row.folderPath })
    await openMessage(row.uid)
  }

  function ask(row: (typeof subscriptions)[number]) {
    const method = row.oneClick ? 'oneClick' : row.hasHttps ? 'browser' : row.hasMailto ? 'mailto' : null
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

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-white dark:bg-slate-900">
      <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div className="flex items-center justify-between">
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
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {subscriptions.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">
            No subscriptions detected yet. Sync your mailbox to classify cached mail.
          </p>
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
              {subscriptions.map((row) => (
                <tr key={row.address} className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                  <td className="max-w-[280px] px-4 py-2">
                    <button className="block truncate text-left font-medium hover:underline" onClick={() => void open(row)}>
                      {row.name}
                    </button>
                    <span className="block truncate text-[10.5px] text-slate-500">{row.address}</span>
                  </td>
                  <td className="px-2 py-2">{row.count}</td>
                  <td className="px-2 py-2">{row.approxPerMonth}</td>
                  <td className="px-2 py-2">{Math.round(row.unreadShare * 100)}%</td>
                  <td className="px-2 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                    {row.lastDate ? new Date(row.lastDate).toLocaleDateString() : '—'}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {row.unsubscribeAvailable ? (
                      <button className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => ask(row)}>
                        Unsubscribe
                      </button>
                    ) : (
                      <span className="text-[10.5px] text-slate-400">no unsubscribe offered</span>
                    )}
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
