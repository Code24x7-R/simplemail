import { useEffect, useMemo, useRef, useState } from 'react'
import type { MessageSummary } from '@shared/types'
import { groupThreads, type ThreadGroup } from '@shared/mail/threading'
import {
  useStore,
  selectionIncludes,
  selectionKeyFor,
  type SearchScope
} from '../store'

const ROW_HEIGHT = 72

function formatDate(ts: number): string {
  if (!ts) return ''
  const date = new Date(ts)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  return date.toLocaleDateString([], { year: '2-digit', month: 'numeric', day: 'numeric' })
}

const CATEGORY_LABEL: Record<string, string> = {
  transactional: 'Receipt',
  subscription: 'List',
  promotion: 'Promo',
  notification: 'Alert',
  personal: ''
}

function Row({
  message,
  selected,
  focused,
  selectable,
  showCheckbox,
  threadCount,
  indent,
  folderLabel,
  threadExpanded,
  groupSelected,
  groupSome,
  onToggleThread,
  onOpen,
  onToggle,
  onRange
}: {
  message: MessageSummary
  selected: boolean
  focused: boolean
  selectable: boolean
  showCheckbox: boolean
  threadCount?: number
  indent?: boolean
  folderLabel?: string
  threadExpanded?: boolean
  groupSelected?: boolean
  groupSome?: boolean
  onToggleThread?: () => void
  onOpen: () => void
  onToggle: () => void
  onRange: () => void
}) {
  const sender = message.from[0]
  const name = sender?.name || sender?.address || '(unknown sender)'
  const unread = !message.flags.seen
  const isThread = Boolean(onToggleThread)
  return (
    <div
      onClick={(event) => {
        if (event.shiftKey && selectable) onRange()
        else if ((event.ctrlKey || event.metaKey) && selectable) onToggle()
        else onOpen()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen()
        if (event.key === ' ' && selectable) {
          event.preventDefault()
          onToggle()
        }
      }}
      tabIndex={0}
      aria-selected={selected}
      role="option"
      className={`absolute left-0 right-0 flex h-[72px] cursor-default items-start gap-2 border-b py-2 pr-3 text-left ${
        indent ? 'pl-8' : 'pl-3'
      } ${
        selected
          ? 'border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/40'
          : 'border-slate-100 hover:bg-slate-50 dark:border-slate-800/70 dark:hover:bg-slate-800/40'
      } ${focused ? 'border-l-2 border-l-blue-600' : ''}`}
      style={{ top: 0 }}
    >
      {isThread && (
        <button
          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-[11px] text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-slate-700"
          aria-label={threadExpanded ? 'Collapse conversation' : 'Expand conversation'}
          aria-expanded={Boolean(threadExpanded)}
          onClick={(event) => {
            event.stopPropagation()
            onToggleThread?.()
          }}
        >
          {threadExpanded ? '▾' : '▸'}
        </button>
      )}
      {showCheckbox && (
        <input
          type="checkbox"
          checked={groupSelected ?? selected}
          ref={(element) => {
            if (element) element.indeterminate = Boolean(groupSome)
          }}
          aria-label={
            isThread
              ? `Select conversation: ${message.subject || '(no subject)'}`
              : `Select message: ${message.subject || '(no subject)'}`
          }
          onClick={(event) => event.stopPropagation()}
          onChange={onToggle}
          className="mt-1.5 h-3.5 w-3.5 shrink-0 accent-blue-700"
        />
      )}
      <span
        className={`mt-1 h-2 w-2 shrink-0 rounded-full ${unread ? 'bg-blue-600' : 'bg-transparent'}`}
        aria-label={unread ? 'Unread' : ''}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate text-[13px] ${unread ? 'font-semibold' : 'font-normal'}`} title={sender?.address ?? name}>{name}</span>
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
            {folderLabel ? (
              <span
                className="max-w-20 truncate rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                title={folderLabel}
              >
                {folderLabel}
              </span>
            ) : null}
            {threadCount && threadCount > 1 ? (
              <span className="rounded-full bg-slate-200 px-1.5 text-[9.5px] font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                {threadCount}
              </span>
            ) : null}
            {formatDate(message.date)}
          </span>
        </span>
        <span className={`mt-0.5 block truncate text-[13px] ${unread ? 'font-medium' : 'text-slate-700 dark:text-slate-300'}`}>
          {message.flags.flagged ? <span className="mr-1 text-amber-500">★</span> : null}
          {message.hasAttachments ? <span className="mr-1 text-slate-400">📎</span> : null}
          {message.subject || '(no subject)'}
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-slate-500 dark:text-slate-400">
            {message.snippet}
          </span>
          {(message.tags ?? []).slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="shrink-0 rounded-full bg-blue-50 px-1.5 py-0.5 text-[9.5px] font-medium text-blue-900 dark:bg-blue-950/60 dark:text-blue-100"
            >
              {tag}
            </span>
          ))}
          {(message.tags ?? []).length > 2 ? (
            <span className="shrink-0 text-[9.5px] text-slate-400">+{(message.tags ?? []).length - 2}</span>
          ) : null}
          {message.category && CATEGORY_LABEL[message.category] ? (
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-medium uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {CATEGORY_LABEL[message.category]}
            </span>
          ) : null}
        </span>
      </span>
    </div>
  )
}

type ListItem =
  | { kind: 'thread'; key: string; group: ThreadGroup<MessageSummary> }
  | { kind: 'message'; key: string; message: MessageSummary; indent?: boolean }

export function MessageList() {
  const messages = useStore((s) => s.messages)
  const total = useStore((s) => s.total)
  const loading = useStore((s) => s.loadingMessages)
  const loadingMore = useStore((s) => s.loadingMoreMessages)
  const loadMoreMessages = useStore((s) => s.loadMoreMessages)
  const selectedUid = useStore((s) => s.selectedUid)
  const selectedUids = useStore((s) => s.selectedUids)
  const selectedRefs = useStore((s) => s.selectedRefs)
  const bulkSelecting = useStore((s) => s.bulkSelecting)
  const openMessage = useStore((s) => s.openMessage)
  const toggleSelected = useStore((s) => s.toggleSelected)
  const selectMessages = useStore((s) => s.selectMessages)
  const selectRange = useStore((s) => s.selectRange)
  const selectAllLoaded = useStore((s) => s.selectAllLoaded)
  const clearSelection = useStore((s) => s.clearSelection)
  const startSelection = useStore((s) => s.startSelection)
  const target = useStore((s) => s.target)
  const search = useStore((s) => s.search)
  const searchScope = useStore((s) => s.searchScope)
  const setSearchScope = useStore((s) => s.setSearchScope)
  const listFilter = useStore((s) => s.listFilter)
  const listSort = useStore((s) => s.listSort)
  const setListFilter = useStore((s) => s.setListFilter)
  const setListSort = useStore((s) => s.setListSort)
  const threading = useStore((s) => s.settings.threading)
  const threadMembers = useStore((s) => s.threadMembers)
  const expandedThreads = useStore((s) => s.expandedThreads)
  const toggleThreadExpanded = useStore((s) => s.toggleThreadExpanded)
  const archives = useStore((s) => s.archives)
  const folders = useStore((s) => s.folders)
  const emptyTrash = useStore((s) => s.emptyTrash)
  const emptyJunk = useStore((s) => s.emptyJunk)
  const markAllRead = useStore((s) => s.markAllRead)
  const runSearch = useStore((s) => s.runSearch)
  const clearSearch = useStore((s) => s.clearSearch)
  const [query, setQuery] = useState(search)
  const [scrollTop, setScrollTop] = useState(0)
  const viewportRef = useRef<HTMLDivElement>(null)
  const selectAllRef = useRef<HTMLInputElement>(null)
  const [viewportHeight, setViewportHeight] = useState(600)

  useEffect(() => {
    setQuery(search)
  }, [search])

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setViewportHeight(element.clientHeight))
    observer.observe(element)
    setViewportHeight(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    viewportRef.current?.scrollTo?.({ top: 0 })
    setScrollTop(0)
  }, [target, search])

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 5)
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + 10
  const searchActive = Boolean(search.trim())
  const threaded = threading && !searchActive && target?.kind === 'mail'
  const selection = { selectedRefs, selectedUids }

  const loadedMessages = useMemo(() => {
    if (!threaded || !threadMembers.length) return messages
    const seen = new Set(messages.map((message) => selectionKeyFor(message)))
    return [...messages, ...threadMembers.filter((message) => !seen.has(selectionKeyFor(message)))]
  }, [messages, threadMembers, threaded])

  const items = useMemo<ListItem[]>(() => {
    if (!threaded) {
      return messages.map((message) => ({
        kind: 'message',
        key: `m-${message.folderPath}-${message.uid}`,
        message
      }))
    }
    // Group only conversations anchored in the current folder, but include
    // their members from every cached folder.
    const anchors = new Set(
      messages.map((message) => message.threadKey || message.messageId || `u-${message.uid}`)
    )
    const groups = groupThreads(loadedMessages).filter((group) => anchors.has(group.key))
    const result: ListItem[] = []
    for (const group of groups) {
      const expanded = expandedThreads.includes(group.key)
      result.push({ kind: 'thread', key: `t-${group.key}`, group })
      if (!expanded) continue
      for (const message of group.messages) {
        result.push({
          kind: 'message',
          key: `m-${message.folderPath}-${message.uid}`,
          message,
          indent: true
        })
      }
    }
    return result
  }, [messages, loadedMessages, threaded, expandedThreads])
  const visible = items.slice(start, start + visibleCount)

  // Infinite scroll: request the next cached page shortly before the end of
  // the list. Older mail that sync has backfilled is reachable this way.
  useEffect(() => {
    if (loading || loadingMore || searchActive) return
    if (messages.length >= total) return
    const element = viewportRef.current
    if (!element) return
    const nearBottom = scrollTop + element.clientHeight >= items.length * ROW_HEIGHT - ROW_HEIGHT * 3
    if (nearBottom) void loadMoreMessages()
  }, [
    loading,
    loadingMore,
    searchActive,
    messages.length,
    total,
    scrollTop,
    viewportHeight,
    items.length,
    loadMoreMessages
  ])

  const title = target?.kind === 'virtual' ? 'Subscriptions' : (target?.name ?? 'Mail')
  const selectable = !searchActive && target?.kind === 'mail'
  const isTrash =
    target?.kind === 'mail' &&
    folders.find((folder) => folder.path === target.folderPath)?.specialUse === 'trash'
  const isJunk =
    target?.kind === 'mail' &&
    folders.find((folder) => folder.path === target.folderPath)?.specialUse === 'junk'
  const displayedMessages = threaded ? loadedMessages : messages
  const allSelected =
    displayedMessages.length > 0 &&
    displayedMessages.every((message) => selectionIncludes(selection, message))
  const someSelected =
    !allSelected && displayedMessages.some((message) => selectionIncludes(selection, message))

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])
  const inArchive = target?.kind === 'archive'
  const currentArchive = inArchive ? archives.find((a) => a.id === target.archiveId) : undefined
  const archiveLinked = currentArchive?.mode === 'attach'
  const showListControls =
    !searchActive &&
    (target?.kind === 'mail' || (target?.kind === 'archive' && currentArchive?.mode === 'import'))
  const scopeLabel =
    searchScope === 'this-account'
      ? 'this account'
      : searchScope === 'this-archive'
        ? 'this archive'
        : searchScope === 'all-archives'
          ? 'all archives'
          : 'everything'

  function folderLabelFor(folderPath: string): string | undefined {
    if (!threaded || target?.kind !== 'mail' || folderPath === target.folderPath) return undefined
    return folders.find((folder) => folder.path === folderPath)?.name ?? folderPath
  }

  return (
    <section className="flex h-full w-[380px] shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {selectable &&
              (bulkSelecting ? (
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  aria-label="Select all loaded messages"
                  checked={allSelected}
                  onChange={(event) => {
                    if (event.target.checked) selectAllLoaded()
                    else clearSelection()
                  }}
                  className="h-3.5 w-3.5 shrink-0 accent-blue-700"
                />
              ) : (
                <button
                  className="rounded border border-slate-300 px-1.5 py-0.5 text-[10.5px] text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  aria-label="Enter selection mode"
                  onClick={startSelection}
                >
                  Select
                </button>
              ))}
            <h2 className="truncate text-sm font-semibold">{title}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {target?.kind === 'mail' && !searchActive && (
              <button
                className="rounded border border-slate-300 px-1.5 py-0.5 text-[10.5px] text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                aria-label="Mark all messages in this folder as read"
                disabled={total === 0}
                onClick={() => void markAllRead()}
              >
                Mark all read
              </button>
            )}
            {isTrash && (
              <button
                className="rounded border border-red-300 px-1.5 py-0.5 text-[10.5px] text-red-800 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                aria-label="Empty Trash permanently"
                disabled={total === 0}
                onClick={() => void emptyTrash()}
              >
                Empty Trash
              </button>
            )}
            {isJunk && (
              <button
                className="rounded border border-red-300 px-1.5 py-0.5 text-[10.5px] text-red-800 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                aria-label="Empty Junk permanently"
                disabled={total === 0}
                onClick={() => void emptyJunk()}
              >
                Empty Junk
              </button>
            )}
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {loading
                ? 'Loading…'
                : `${total} ${search ? (total === 1 ? 'result' : 'results') : 'messages'}${search ? ` · ${scopeLabel}` : ''}`}
            </span>
          </div>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void runSearch(query)
          }}
          className="flex gap-1"
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${scopeLabel}: invoice from:bob`}
            aria-label="Search mail"
            className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[12px] placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950"
          />
          {search ? (
            <button
              type="button"
              className="rounded px-2 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => {
                setQuery('')
                void clearSearch()
              }}
            >
              Clear
            </button>
          ) : (
            <button type="submit" className="rounded px-2 text-xs hover:bg-slate-100 dark:hover:bg-slate-800">
              Find
            </button>
          )}
        </form>
        {selectable && bulkSelecting && (
          <div className="mt-1 flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
            <span>
              {selectedRefs.length === 0
                ? 'Choose messages or conversations with the checkboxes'
                : selectedRefs.length === 1
                  ? '1 selected — choose at least one more'
                  : `${selectedRefs.length} selected · batch actions on the right`}
            </span>
            <button
              className="rounded px-1 hover:bg-slate-200 dark:hover:bg-slate-800"
              aria-label="Exit selection mode"
              onClick={clearSelection}
            >
              Exit
            </button>
          </div>
        )}
        {showListControls && (
          <div className="mt-1 flex items-center gap-2 text-[10.5px] text-slate-500 dark:text-slate-400">
            <span className="flex items-center gap-1">
              <label htmlFor="list-filter">Show</label>
              <select
                id="list-filter"
                aria-label="Filter messages"
                value={listFilter}
                onChange={(event) => void setListFilter(event.target.value as typeof listFilter)}
                className="rounded border border-slate-300 bg-white px-1 py-0.5 text-[10.5px] dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="all">All</option>
                <option value="unread">Unread</option>
                <option value="starred">Starred</option>
                <option value="attachments">Attachments</option>
              </select>
            </span>
            <span className="flex items-center gap-1">
              <label htmlFor="list-sort">Sort</label>
              <select
                id="list-sort"
                aria-label="Sort messages"
                value={listSort}
                onChange={(event) => void setListSort(event.target.value as typeof listSort)}
                className="rounded border border-slate-300 bg-white px-1 py-0.5 text-[10.5px] dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="sender">Sender</option>
                <option value="subject">Subject</option>
              </select>
            </span>
          </div>
        )}
        <div className="mt-1 flex items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
          <label htmlFor="search-scope">Search in</label>
          <select
            id="search-scope"
            aria-label="Search scope"
            value={searchScope}
            onChange={(event) => void setSearchScope(event.target.value as SearchScope)}
            className="rounded border border-slate-300 bg-white px-1 py-0.5 text-[10.5px] dark:border-slate-700 dark:bg-slate-950"
          >
            {inArchive ? (
              <option value="this-archive" disabled={archiveLinked}>
                {archiveLinked ? 'This archive (linked, not indexed)' : 'This archive'}
              </option>
            ) : (
              <option value="this-account">This account</option>
            )}
            <option value="all-archives">All archives</option>
            <option value="everything">Everything</option>
          </select>
        </div>
      </div>
      <div
        ref={viewportRef}
        className="relative min-h-0 flex-1 overflow-y-auto"
        role="listbox"
        aria-label="Messages"
        onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      >
        {!loading && messages.length === 0 && (
          <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
            {search ? 'No messages match this search.' : listFilter !== 'all' ? 'No messages match this filter.' : 'This folder is empty.'}
          </div>
        )}
        <div style={{ height: items.length * ROW_HEIGHT, position: 'relative' }}>
          {visible.map((item, i) => {
            if (item.kind === 'thread') {
              const group = item.group
              const selectedCount = group.messages.filter((message) =>
                selectionIncludes(selection, message)
              ).length
              const allGroupSelected = selectedCount === group.messages.length
              const someGroupSelected = selectedCount > 0 && !allGroupSelected
              return (
                <div key={item.key} style={{ position: 'absolute', top: (start + i) * ROW_HEIGHT, left: 0, right: 0 }}>
                  <Row
                    message={group.latest}
                    threadCount={group.messages.length}
                    threadExpanded={expandedThreads.includes(group.key)}
                    groupSelected={allGroupSelected}
                    groupSome={someGroupSelected}
                    onToggleThread={() => toggleThreadExpanded(group.key)}
                    selected={selectedCount > 0}
                    focused={group.messages.some((message) => message.uid === selectedUid)}
                    selectable={selectable}
                    showCheckbox={selectable && bulkSelecting}
                    onOpen={() => void openMessage(group.latest.uid, group.latest.folderPath)}
                    onToggle={() => selectMessages(group.messages, !allGroupSelected)}
                    onRange={() => selectRange(group.latest.uid)}
                  />
                </div>
              )
            }
            const message = item.message
            return (
              <div key={item.key} style={{ position: 'absolute', top: (start + i) * ROW_HEIGHT, left: 0, right: 0 }}>
                <Row
                  message={message}
                  indent={item.indent}
                  folderLabel={folderLabelFor(message.folderPath)}
                  selected={selectionIncludes(selection, message)}
                  focused={message.uid === selectedUid}
                  selectable={selectable}
                  showCheckbox={selectable && bulkSelecting}
                  onOpen={() => void openMessage(message.uid, message.folderPath)}
                  onToggle={() => toggleSelected(message.uid, message.folderPath)}
                  onRange={() => selectRange(message.uid)}
                />
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
