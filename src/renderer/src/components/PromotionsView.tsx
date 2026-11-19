import { useEffect, useMemo, useState } from 'react'
import type { MessageSummary } from '@shared/types'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'

interface PromotionGroup {
  key: string
  name: string
  address: string
  messages: MessageSummary[]
  unread: number
  lastDate: number
  folders: string[]
}

type BulkAction = 'move' | 'archive' | 'delete' | 'markRead' | 'markUnread'

export function PromotionsView() {
  const accountId = useStore((s) => s.accountId)
  const messages = useStore((s) => s.promotionMessages)
  const total = useStore((s) => s.promotionTotal)
  const loading = useStore((s) => s.promotionsLoading)
  const folders = useStore((s) => s.folders)
  const loadPromotions = useStore((s) => s.loadPromotions)
  const selectTarget = useStore((s) => s.selectTarget)
  const openMessage = useStore((s) => s.openMessage)
  const toast = useStore((s) => s.toast)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [destination, setDestination] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const archive = folders.find((folder) => folder.specialUse === 'archive')
  const trash = folders.find((folder) => folder.specialUse === 'trash')

  useEffect(() => {
    if (!folders.some((folder) => folder.path === destination)) {
      setDestination(
        folders.find((folder) => folder.specialUse === 'archive')?.path ??
          folders.find((folder) => folder.specialUse === 'none')?.path ??
          folders[0]?.path ??
          ''
      )
    }
  }, [folders, destination])

  const groups = useMemo<PromotionGroup[]>(() => {
    const map = new Map<string, PromotionGroup>()
    for (const message of messages) {
      const sender = message.from[0]
      const address = sender?.address?.toLowerCase() || '(unknown sender)'
      const group = map.get(address) ?? {
        key: address,
        name: sender?.name || sender?.address || '(unknown sender)',
        address,
        messages: [],
        unread: 0,
        lastDate: 0,
        folders: []
      }
      group.messages.push(message)
      group.unread += message.flags.seen ? 0 : 1
      group.lastDate = Math.max(group.lastDate, message.date)
      if (!group.folders.includes(message.folderPath)) group.folders.push(message.folderPath)
      map.set(address, group)
    }
    return [...map.values()].sort((a, b) => b.lastDate - a.lastDate)
  }, [messages])

  const visibleGroups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return groups.filter((group) => {
      if (unreadOnly && group.unread === 0) return false
      if (!needle) return true
      return (
        group.name.toLowerCase().includes(needle) ||
        group.address.toLowerCase().includes(needle) ||
        group.messages.some((message) => message.subject.toLowerCase().includes(needle))
      )
    })
  }, [groups, query, unreadOnly])

  const groupTotals = useMemo(
    () =>
      groups.reduce(
        (sum, group) => ({
          messages: sum.messages + group.messages.length,
          unread: sum.unread + group.unread
        }),
        { messages: 0, unread: 0 }
      ),
    [groups]
  )

  const selectedMessages = groups
    .filter((group) => selected.has(group.key))
    .flatMap((group) => group.messages)

  function toggle(key: string): void {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function selectAll(): void {
    setSelected(
      selected.size === visibleGroups.length && visibleGroups.length > 0
        ? new Set()
        : new Set(visibleGroups.map((group) => group.key))
    )
  }

  function selectUnread(): void {
    const keys = visibleGroups.filter((group) => group.unread > 0).map((group) => group.key)
    const allSelected = keys.length > 0 && keys.every((key) => selected.has(key)) && keys.length === selected.size
    setSelected(allSelected ? new Set() : new Set(keys))
  }

  function toggleExpanded(key: string): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function openFromGroup(message: MessageSummary): Promise<void> {
    if (!accountId) return
    await selectTarget({
      kind: 'mail',
      accountId,
      folderPath: message.folderPath,
      name: message.folderPath
    })
    await openMessage(message.uid, message.folderPath)
  }

  async function apply(action: BulkAction): Promise<void> {
    if (!accountId || !selectedMessages.length) return
    const count = selectedMessages.length
    const targetFolder =
      action === 'move'
        ? destination
        : action === 'archive'
          ? archive?.path
          : action === 'delete'
            ? trash?.path
            : undefined
    if ((action === 'move' || action === 'archive' || action === 'delete') && !targetFolder) {
      toast('error', action === 'archive' ? 'This account has no Archive folder' : 'This account has no Trash folder')
      return
    }
    const label =
      action === 'move'
        ? `Move ${count} promotion${count === 1 ? '' : 's'} to “${targetFolder}”?`
        : action === 'archive'
          ? `Archive ${count} promotion${count === 1 ? '' : 's'}?`
          : action === 'delete'
            ? `Move ${count} promotion${count === 1 ? '' : 's'} to Trash?`
            : `${action === 'markRead' ? 'Mark' : 'Mark'} ${count} promotion${count === 1 ? '' : 's'} as ${action === 'markRead' ? 'read' : 'unread'}?`
    if (!window.confirm(label)) return

    const alreadyThere =
      targetFolder && action !== 'markRead' && action !== 'markUnread'
        ? selectedMessages.filter((message) => message.folderPath === targetFolder).length
        : 0
    setBusy(true)
    try {
      const byFolder = new Map<string, number[]>()
      for (const message of selectedMessages) {
        if (action !== 'markRead' && action !== 'markUnread' && message.folderPath === targetFolder) continue
        const uids = byFolder.get(message.folderPath) ?? []
        uids.push(message.uid)
        byFolder.set(message.folderPath, uids)
      }
      if (!byFolder.size) {
        setSelected(new Set())
        await loadPromotions()
        toast(
          'info',
          action === 'delete'
            ? `All ${count} selected promotion${count === 1 ? ' is' : 's are'} already in Trash. Use Empty Trash to delete ${count === 1 ? 'it' : 'them'} permanently.`
            : `All ${count} selected promotion${count === 1 ? '' : 's'} are already in “${targetFolder}”.`
        )
        return
      }
      let affected = 0
      for (const [folderPath, uids] of byFolder) {
        uids.sort((a, b) => a - b)
        if (action === 'markRead' || action === 'markUnread') {
          await invoke('mail:action', {
            accountId,
            folderPath,
            uids,
            action: action === 'markRead' ? 'markRead' : 'markUnread'
          })
          affected += uids.length
        } else {
          const result = (await invoke('mail:move', {
            accountId,
            from: folderPath,
            to: targetFolder as string,
            uids,
            confirm: true
          })) as { count?: number }
          affected += result.count ?? uids.length
        }
      }
      setSelected(new Set())
      await loadPromotions()
      const skipped =
        alreadyThere > 0
          ? action === 'delete'
            ? ` ${alreadyThere} already in Trash.`
            : ` ${alreadyThere} already in “${targetFolder}”.`
          : ''
      toast(
        affected ? 'success' : 'info',
        affected
          ? `${affected} promotion${affected === 1 ? '' : 's'} updated.${skipped}`
          : `Nothing needed changing.${skipped}`
      )
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-white dark:bg-slate-900">
      <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Promotions</h2>
            <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
              Promotion-tagged mail across this account’s folders, grouped by sender. Tag with
              “Classify” or let local classification fill this view.
            </p>
          </div>
          <button
            className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={() => void loadPromotions()}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
          <button
            className="rounded border px-2 py-1 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={selectAll}
            disabled={!visibleGroups.length}
          >
            {selected.size === visibleGroups.length && visibleGroups.length > 0 ? 'Clear selection' : 'Select all'}
          </button>
          <button
            className="rounded border px-2 py-1 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={selectUnread}
            disabled={!visibleGroups.some((group) => group.unread > 0)}
          >
            Select unread
          </button>
          <span className="text-slate-500 dark:text-slate-400">
            {selectedMessages.length
              ? `${selectedMessages.length} selected · ${selected.size} sender${selected.size === 1 ? '' : 's'}`
              : `${visibleGroups.length} of ${groups.length} sender${groups.length === 1 ? '' : 's'} · ${groupTotals.messages} messages · ${groupTotals.unread} unread`}
            {total > messages.length ? ` · showing first ${messages.length} of ${total}` : ''}
          </span>
          <input
            className="w-44 rounded border border-slate-300 px-2 py-1 text-[10.5px] dark:border-slate-700 dark:bg-slate-950"
            aria-label="Filter promotions"
            placeholder="Filter sender or subject…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <label className="flex items-center gap-1 text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={unreadOnly} onChange={(event) => setUnreadOnly(event.target.checked)} />
            Unread only
          </label>
          <select
            aria-label="Promotion destination folder"
            className="rounded border border-slate-300 bg-white px-1 py-1 text-[10.5px] dark:border-slate-700 dark:bg-slate-950"
            value={destination}
            onChange={(event) => setDestination(event.target.value)}
          >
            {folders.map((folder) => (
              <option key={folder.path} value={folder.path}>
                {folder.name}
              </option>
            ))}
          </select>
          <button
            className="rounded bg-blue-700 px-2 py-1 text-[10.5px] font-medium text-white hover:bg-blue-800 disabled:opacity-40"
            disabled={busy || !selectedMessages.length || !destination}
            onClick={() => void apply('move')}
          >
            Move
          </button>
          <button
            className="rounded border px-2 py-1 text-[10.5px] hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={busy || !selectedMessages.length || !archive}
            onClick={() => void apply('archive')}
          >
            Archive
          </button>
          <button
            className="rounded border border-red-300 px-2 py-1 text-[10.5px] text-red-800 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
            disabled={busy || !selectedMessages.length || !trash}
            onClick={() => void apply('delete')}
          >
            Delete
          </button>
          <button
            className="rounded border px-2 py-1 text-[10.5px] hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={busy || !selectedMessages.length}
            onClick={() => void apply('markRead')}
          >
            Mark read
          </button>
          <button
            className="rounded border px-2 py-1 text-[10.5px] hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={busy || !selectedMessages.length}
            onClick={() => void apply('markUnread')}
          >
            Mark unread
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {loading && !groups.length ? (
          <p className="p-6 text-center text-sm text-slate-500">Loading promotions…</p>
        ) : groups.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">
            No promotions tagged yet. Use Classify on a message, or sync to let local
            classification populate this view.
          </p>
        ) : visibleGroups.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">No promotions match this filter.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {visibleGroups.map((group) => {
              const isOpen = expanded.has(group.key)
              return (
                <li key={group.key} className="px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={selected.has(group.key)}
                      onChange={() => toggle(group.key)}
                      aria-label={`Select promotions from ${group.name}`}
                      className="mt-1 h-3.5 w-3.5 shrink-0 accent-blue-700"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <button
                          className="truncate text-left text-[13px] font-medium hover:underline"
                          aria-expanded={isOpen}
                          onClick={() => toggleExpanded(group.key)}
                        >
                          <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>{' '}
                          <span>{group.name}</span>
                        </button>
                        <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          {group.messages.length} message{group.messages.length === 1 ? '' : 's'}
                          {group.unread ? ` · ${group.unread} unread` : ''}
                        </span>
                      </div>
                      <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">{group.address}</div>
                      {!isOpen && (
                        <div className="mt-1 truncate text-[11.5px] text-slate-700 dark:text-slate-300">
                          Latest: {group.messages[0]?.subject || '(no subject)'}
                        </div>
                      )}
                      <div className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                        In {group.folders.join(', ')} · {new Date(group.lastDate).toLocaleDateString()}
                      </div>
                      {isOpen && (
                        <ul className="mt-2 space-y-1 border-l border-slate-200 pl-3 dark:border-slate-700">
                          {group.messages.slice(0, 50).map((message) => (
                            <li key={`${message.folderPath}-${message.uid}-${message.id}`} className="text-[11.5px]">
                              <button
                                className="block w-full truncate text-left hover:underline"
                                onClick={() => void openFromGroup(message)}
                                title={`${message.folderPath} · ${new Date(message.date).toLocaleString()}`}
                              >
                                {!message.flags.seen ? <span className="mr-1 text-blue-600">●</span> : null}
                                {message.subject || '(no subject)'}
                              </button>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                {message.folderPath} · {new Date(message.date).toLocaleDateString()}
                                {message.tags?.length ? ` · ${message.tags.slice(0, 2).join(', ')}` : ''}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
