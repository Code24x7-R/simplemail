import { useEffect, useState } from 'react'
import { parseListUnsubscribe } from '@shared/mail/headers'
import { partitionAttachments } from '@shared/mail/attachments'
import { addressesToText } from '@shared/mail/addresses'
import { useStore } from '../store'
import { SafeMessageHtml } from './SafeMessageHtml'
import { BulkActions } from './BulkActions'
import { invoke, errorMessage } from '../lib/api'

function formatFull(ts: number): string {
  return ts ? new Date(ts).toLocaleString() : ''
}

function headerEntries(headers: Record<string, string[]>): Array<[string, string]> {
  return Object.entries(headers ?? {})
    .map(([name, values]) => [name, Array.isArray(values) ? values.join('\n') : String(values)] as [string, string])
    .sort(([a], [b]) => a.localeCompare(b))
}

function headerText(headers: Record<string, string[]>): string {
  return headerEntries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')
}

export function ReadingPane({ dark }: { dark: boolean }) {
  const detail = useStore((s) => s.detail)
  const loading = useStore((s) => s.loadingDetail)
  const target = useStore((s) => s.target)
  const folders = useStore((s) => s.folders)
  const settings = useStore((s) => s.settings)
  const action = useStore((s) => s.action)
  const openCompose = useStore((s) => s.openCompose)
  const openMove = useStore((s) => s.openMove)
  const allowImages = useStore((s) => s.allowImages)
  const runLlm = useStore((s) => s.runLlm)
  const insertLlmReply = useStore((s) => s.insertLlmReply)
  const clearLlm = useStore((s) => s.clearLlm)
  const llmOutput = useStore((s) => s.llmOutput)
  const llmBusy = useStore((s) => s.llmBusy)
  const toast = useStore((s) => s.toast)
  const unsubscribe = useStore((s) => s.unsubscribe)
  const reportJunkStore = useStore((s) => s.reportJunk)
  const reportNotJunkStore = useStore((s) => s.reportNotJunk)
  const selectedRefs = useStore((s) => s.selectedRefs)
  const selectedUids = useStore((s) => s.selectedUids)
  const threadMembers = useStore((s) => s.threadMembers)
  const bulkSelecting = useStore((s) => s.bulkSelecting)
  const openMessage = useStore((s) => s.openMessage)
  const clearSelection = useStore((s) => s.clearSelection)
  const toggleRead = useStore((s) => s.toggleRead)
  const toggleStar = useStore((s) => s.toggleStar)
  const editDraft = useStore((s) => s.editDraft)
  const threading = useStore((s) => s.settings.threading)
  const messages = useStore((s) => s.messages)
  const tags = useStore((s) => s.tags)
  const addTag = useStore((s) => s.addTag)
  const removeTag = useStore((s) => s.removeTag)
  const setTagFilter = useStore((s) => s.setTagFilter)
  const sendReceipt = useStore((s) => s.sendReceipt)
  const [showInlineImages, setShowInlineImages] = useState(false)
  const [showHeaders, setShowHeaders] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const [receiptDismissed, setReceiptDismissed] = useState(false)

  useEffect(() => {
    setShowInlineImages(false)
    setShowHeaders(false)
    setTagDraft('')
    setReceiptDismissed(false)
  }, [detail?.uid, detail?.archiveId, detail?.folderPath])

  if (loading) {
    return <div className="flex flex-1 items-center justify-center text-sm text-slate-500">Loading message…</div>
  }
  const selectionCount = selectedRefs.length || selectedUids.length
  if (bulkSelecting && selectionCount === 1) {
    const uid = selectedRefs[0]?.uid ?? selectedUids[0]
    const folderPath =
      selectedRefs[0]?.folderPath ??
      detail?.folderPath ??
      (target && target.kind !== 'virtual' ? target.folderPath : '')
    return (
      <section className="flex min-w-0 flex-1 flex-col gap-3 bg-white p-6 dark:bg-slate-900">
        <div>
          <h2 className="text-base font-semibold">1 message selected</h2>
          <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
            Select at least one more message to use batch actions. Checkbox selection does not open
            or mark messages as read.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="rounded border border-slate-300 px-2.5 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={() => void openMessage(uid, folderPath)}
          >
            Open message
          </button>
          <button
            className="rounded border border-slate-300 px-2.5 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={() => void toggleRead([uid])}
          >
            {messages.find((message) => message.uid === uid)?.flags.seen ? 'Mark unread' : 'Mark read'}
          </button>
          <button
            className="rounded border border-slate-300 px-2.5 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={clearSelection}
          >
            Clear selection
          </button>
        </div>
      </section>
    )
  }

  if (bulkSelecting && selectionCount >= 2) {
    const count = selectionCount
    return (
      <section className="flex min-w-0 flex-1 flex-col gap-3 bg-white p-6 dark:bg-slate-900">
        <div>
          <h2 className="text-base font-semibold">{count} messages selected</h2>
          <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
            Batch mode. Choose an action for the whole selection; checkbox selection does not open
            or mark messages as read. Moves and deletes are confirmed for large selections.
          </p>
        </div>
        <BulkActions count={count} />
      </section>
    )
  }
  if (!detail) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-sm text-slate-500 dark:text-slate-400">
        <div className="text-3xl">✉</div>
        <p>Select a message to read it.</p>
        <p className="max-w-sm text-xs">
          Remote content is blocked by default. Nothing is sent anywhere until you ask for it.
        </p>
      </div>
    )
  }

  const isArchive = Boolean(detail.archiveId) || target?.kind === 'archive'
  const isDraft = folders.some(
    (folder) => folder.path === detail.folderPath && folder.specialUse === 'drafts'
  )
  const threadMessages =
    threading && detail.threadKey
      ? [...messages, ...threadMembers]
          .filter((message) => message.threadKey === detail.threadKey)
          .filter(
            (message, index, all) =>
              all.findIndex(
                (candidate) =>
                  candidate.uid === message.uid && candidate.folderPath === message.folderPath
              ) === index
          )
          .slice()
          .sort((a, b) => a.date - b.date)
      : []
  const info = parseListUnsubscribe(detail.headers)
  const junk = folders.find((f) => f.specialUse === 'junk')
  const inJunk =
    target?.kind === 'mail' &&
    folders.find((folder) => folder.path === target.folderPath)?.specialUse === 'junk'
  const from = detail.from[0]
  const senderDomain = from?.address.split('@')[1] ?? ''

  function confirmAllowImages(scope: 'message' | 'sender') {
    if (inJunk || detail!.suspicious?.severity === 'high') {
      const label = inJunk
        ? 'This message is in Junk. Loading remote images confirms that you opened it. Continue?'
        : 'This message looks suspicious. Loading remote images can confirm that you opened it. Continue?'
      if (!window.confirm(label)) return
    }
    void allowImages(scope)
  }

  function reportJunk() {
    if (!target || target.kind !== 'mail') return
    if (inJunk) {
      void reportNotJunkStore([detail!.uid])
      return
    }
    if (!junk) return
    void reportJunkStore([detail!.uid])
  }

  async function saveAttachment(attachmentId: string) {
    if (!target) return
    try {
      const result = (await invoke('mail:saveAttachment', {
        accountId: target.kind === 'mail' ? target.accountId : undefined,
        archiveId: target.kind === 'archive' ? target.archiveId : undefined,
        folderPath: detail!.folderPath,
        uid: detail!.uid,
        attachmentId
      })) as { saved: boolean; path?: string }
      if (result.saved) toast('success', `Saved to ${result.path}`)
    } catch (err) {
      toast('error', errorMessage(err))
    }
  }

  function confirmUnsubscribe(method: 'oneClick' | 'mailto' | 'browser') {
    const label =
      method === 'oneClick'
        ? `Send a one-click unsubscribe request to ${senderDomain}?`
        : method === 'mailto'
          ? `Send an unsubscribe email to ${senderDomain}?`
          : `Open the unsubscribe page for ${senderDomain} in your browser?`
    if (!window.confirm(label)) return
    if (!target || target.kind !== 'mail') return
    void unsubscribe(
      {
        name: from?.name ?? '',
        address: from?.address ?? '',
        count: 0,
        lastDate: detail!.date,
        unread: 0,
        unreadShare: 0,
        approxPerMonth: 0,
        unsubscribeAvailable: info.available,
        oneClick: info.oneClick,
        folderPath: detail!.folderPath,
        uid: detail!.uid
      },
      method
    )
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-white dark:bg-slate-900">
      <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{detail.subject || '(no subject)'}</h2>
            <p
              className="mt-0.5 truncate text-[12px] text-slate-600 dark:text-slate-300"
              title={
                from
                  ? from.name
                    ? `${from.name} <${from.address}>`
                    : from.address
                  : 'Unknown sender'
              }
            >
              {from?.name ? `${from.name} <${from.address}>` : (from?.address ?? 'Unknown sender')}
            </p>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              To: {addressesToText(detail.to) || '—'} · {formatFull(detail.date)}
              {detail.category ? ` · ${detail.category}` : ''}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1">
            {isDraft && !detail.archiveId && (
              <button
                className="rounded border border-blue-300 px-2 py-1 text-[11px] font-medium text-blue-900 hover:bg-blue-50 dark:border-blue-900 dark:text-blue-100 dark:hover:bg-blue-950"
                onClick={() => editDraft(detail)}
              >
                Edit draft
              </button>
            )}
            {!isArchive && (
              <>
                <button
                  className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  aria-label={detail.flags.seen ? 'Mark message unread' : 'Mark message read'}
                  onClick={() => void toggleRead([detail.uid])}
                >
                  {detail.flags.seen ? 'Mark unread' : 'Mark read'}
                </button>
                <button
                  className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  aria-label={detail.flags.flagged ? 'Remove star from message' : 'Star message'}
                  onClick={() => void toggleStar([detail.uid])}
                >
                  {detail.flags.flagged ? 'Unstar' : 'Star'}
                </button>
              </>
            )}
            <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => openCompose({ mode: 'reply' })}>
              Reply
            </button>
            <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => openCompose({ mode: 'replyAll' })}>
              Reply all
            </button>
            <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => openCompose({ mode: 'forward' })}>
              Forward
            </button>
            <button
              className={`rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 ${showHeaders ? 'font-semibold' : ''}`}
              aria-expanded={showHeaders}
              aria-label={showHeaders ? 'Hide message headers' : 'Show message headers'}
              onClick={() => setShowHeaders((value) => !value)}
            >
              {showHeaders ? 'Hide headers' : 'Headers'}
            </button>
            {!isArchive && (
              <>
                <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void openMove()}>
                  Move
                </button>
                <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void action('archive')}>
                  Archive
                </button>
                <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void reportJunk()} disabled={!inJunk && !junk}>
                  {inJunk ? 'Not junk' : 'Junk'}
                </button>
                <button className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void action('delete')}>
                  Delete
                </button>
              </>
            )}
          </div>
        </div>

        {showHeaders && (
          <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] dark:border-slate-700 dark:bg-slate-950" aria-label="Message headers">
            <div className="mb-1 flex items-center justify-between">
              <span className="font-semibold uppercase tracking-wide text-slate-500">Internet headers</span>
              <button
                className="rounded px-1.5 py-0.5 text-[10.5px] text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
                onClick={() => void navigator.clipboard?.writeText(headerText(detail.headers))}
              >
                Copy all
              </button>
            </div>
            <dl className="max-h-56 overflow-auto font-mono text-[10.5px] leading-relaxed">
              {headerEntries(detail.headers).map(([name, value]) => (
                <div key={name} className="flex gap-2 border-b border-slate-100 py-0.5 last:border-0 dark:border-slate-800">
                  <dt className="w-44 shrink-0 break-all text-slate-500">{name}</dt>
                  <dd className="min-w-0 flex-1 break-all whitespace-pre-wrap text-slate-800 dark:text-slate-200">{value}</dd>
                </div>
              ))}
              {!headerEntries(detail.headers).length && (
                <p className="text-slate-500">No headers were stored for this message.</p>
              )}
            </dl>
          </div>
        )}

        {threadMessages.length > 1 && (
          <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 text-[10.5px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span className="mr-1 font-semibold uppercase tracking-wide">Conversation · {threadMessages.length}</span>
            {threadMessages.map((message) => (
              <button
                key={message.id}
                className={`rounded border px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800 ${
                  message.uid === detail.uid ? 'border-blue-400 font-medium text-blue-900 dark:text-blue-100' : 'border-slate-300 dark:border-slate-700'
                }`}
                aria-label={`Open conversation message from ${message.from[0]?.name ?? message.from[0]?.address ?? 'sender'} on ${new Date(message.date).toLocaleDateString()}`}
                onClick={() => void openMessage(message.uid, message.folderPath)}
              >
                {new Date(message.date).toLocaleDateString([], { month: 'short', day: 'numeric' })} ·{' '}
                {(message.from[0]?.name || message.from[0]?.address || 'Unknown').slice(0, 18)}
              </button>
            ))}
          </div>
        )}

        {detail.suspicious && detail.suspicious.severity !== 'info' && detail.suspicious.reasons.length > 0 && (
          <div
            className={`mt-2 rounded-md border px-3 py-2 text-[11.5px] ${
              detail.suspicious.severity === 'high'
                ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100'
                : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100'
            }`}
            role="alert"
          >
            <strong>{detail.suspicious.severity === 'high' ? 'This message looks suspicious.' : 'Check this message carefully.'}</strong>
            <ul className="mt-1 list-disc pl-4">
              {detail.suspicious.reasons.map((reason, index) => (
                <li key={`${reason.code}-${index}`}>{reason.message}</li>
              ))}
            </ul>
          </div>
        )}

        {!isArchive && detail.readReceipt?.requested && !receiptDismissed && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-[11.5px] text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100">
            <span>
              {detail.readReceipt.sent
                ? 'A read receipt has been sent to the sender.'
                : 'The sender asked for a read receipt.'}
              {settings.readReceipts === 'never' && !detail.readReceipt.sent
                ? ' Sending receipts is turned off in Settings.'
                : ''}
            </span>
            {!detail.readReceipt.sent && settings.readReceipts !== 'never' && (
              <span className="flex gap-1">
                <button
                  className="rounded border border-blue-300 px-2 py-0.5 text-[10.5px] font-medium hover:bg-blue-100 dark:border-blue-800 dark:hover:bg-blue-900"
                  onClick={() => void sendReceipt()}
                >
                  Send receipt
                </button>
                <button
                  className="rounded border border-blue-300 px-2 py-0.5 text-[10.5px] hover:bg-blue-100 dark:border-blue-800 dark:hover:bg-blue-900"
                  onClick={() => setReceiptDismissed(true)}
                >
                  Don’t send
                </button>
              </span>
            )}
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1">
          {detail.hasBlockedImages && (
            <button className="rounded bg-slate-100 px-2 py-1 text-[11px] hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700" onClick={() => confirmAllowImages('message')}>
              Show images for this message
            </button>
          )}
          {detail.hasBlockedImages && from && (
            <button className="rounded bg-slate-100 px-2 py-1 text-[11px] hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700" onClick={() => confirmAllowImages('sender')}>
              Always show images from {senderDomain}
            </button>
          )}
          {!isArchive && info.available && detail.suspicious?.severity !== 'high' && (
            <>
              {info.oneClick && (
                <button className="rounded bg-slate-100 px-2 py-1 text-[11px] hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700" onClick={() => confirmUnsubscribe('oneClick')}>
                  Unsubscribe
                </button>
              )}
              {!info.oneClick && info.https && (
                <button className="rounded bg-slate-100 px-2 py-1 text-[11px] hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700" onClick={() => confirmUnsubscribe('browser')}>
                  Unsubscribe in browser
                </button>
              )}
              {info.mailto && (
                <button className="rounded bg-slate-100 px-2 py-1 text-[11px] hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700" onClick={() => confirmUnsubscribe('mailto')}>
                  Unsubscribe by email
                </button>
              )}
            </>
          )}
          {isArchive && (
            <span className="rounded bg-slate-100 px-2 py-1 text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              Read-only archive · server actions disabled
            </span>
          )}
        </div>

        {!isArchive && (
          <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 dark:border-slate-800">
            <span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Tags</span>
            {(detail.tags ?? []).map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-0.5 rounded-full bg-blue-50 pl-2 text-[10.5px] text-blue-900 dark:bg-blue-950/60 dark:text-blue-100"
              >
                <button className="hover:underline" onClick={() => void setTagFilter(tag)} title={`Show all mail tagged ${tag}`}>
                  {tag}
                </button>
                <button
                  className="rounded-full px-1 text-[10px] opacity-60 hover:bg-blue-100 hover:opacity-100 dark:hover:bg-blue-900"
                  aria-label={`Remove tag ${tag}`}
                  onClick={() => void removeTag(tag)}
                >
                  ✕
                </button>
              </span>
            ))}
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault()
                const value = tagDraft.trim()
                if (!value) return
                void addTag(value)
                setTagDraft('')
              }}
            >
              <input
                className="w-32 rounded border border-slate-300 px-1.5 py-0.5 text-[10.5px] dark:border-slate-700 dark:bg-slate-950"
                aria-label="Add a tag"
                list="simplemail-tag-options"
                placeholder="Add tag…"
                maxLength={40}
                value={tagDraft}
                onChange={(event) => setTagDraft(event.target.value)}
              />
              <button className="rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" type="submit">
                Add
              </button>
            </form>
            <datalist id="simplemail-tag-options">
              {tags.map((entry) => (
                <option key={entry.tag} value={entry.tag} />
              ))}
            </datalist>
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 dark:border-slate-800">
          <span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Assistant</span>
          <button
            className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={llmBusy || !settings.llmEnabled}
            title={settings.llmEnabled ? 'Send this message’s text to your configured endpoint' : 'Enable the assistant in Settings first'}
            onClick={() => void runLlm('summarize')}
          >
            Summarize
          </button>
          <button
            className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={llmBusy || !settings.llmEnabled}
            onClick={() => void runLlm('suggestReply')}
          >
            Suggest reply
          </button>
          <button
            className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={llmBusy || !settings.llmEnabled}
            onClick={() => void runLlm('classify')}
          >
            Classify
          </button>
          {!settings.llmEnabled && (
            <span className="text-[10.5px] text-slate-500 dark:text-slate-400">Off by default</span>
          )}
        </div>
      </div>

      {llmOutput && (
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Assistant draft (review before use)</span>
            <div className="flex gap-1">
              <button className="rounded px-2 py-0.5 text-[11px] hover:bg-slate-200 dark:hover:bg-slate-800" onClick={insertLlmReply}>
                Insert
              </button>
              <button className="rounded px-2 py-0.5 text-[11px] hover:bg-slate-200 dark:hover:bg-slate-800" onClick={clearLlm}>
                Close
              </button>
            </div>
          </div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-sans text-[12px] leading-relaxed">{llmOutput}</pre>
        </div>
      )}

      {(() => {
        const { documents, inline } = partitionAttachments(detail.attachments)
        if (!documents.length && !inline.length) return null
        return (
          <div className="border-b border-slate-200 px-4 py-2 dark:border-slate-800">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                {documents.length > 0
                  ? `${documents.length} attachment${documents.length === 1 ? '' : 's'}`
                  : 'No document attachments'}
              </span>
              {inline.length > 0 && (
                <button
                  className="rounded px-1.5 py-0.5 text-[10.5px] text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  aria-expanded={showInlineImages}
                  aria-label={showInlineImages ? 'Hide inline images' : `Show ${inline.length} inline images`}
                  onClick={() => setShowInlineImages((value) => !value)}
                >
                  {showInlineImages ? 'Hide inline images' : `Show ${inline.length} inline image${inline.length === 1 ? '' : 's'}`}
                </button>
              )}
            </div>
            {documents.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {documents.map((attachment) => (
                  <div key={attachment.id} className="flex items-center gap-2 rounded border border-slate-200 px-2 py-1 text-[11.5px] dark:border-slate-700">
                    <span className="max-w-[220px] truncate" title={attachment.filename}>
                      {attachment.filename}
                    </span>
                    <span className="text-[10px] text-slate-500">{Math.max(1, Math.round(attachment.size / 1024))} KB</span>
                    {attachment.warning && (
                      <span className="text-[10px] text-amber-700 dark:text-amber-400" title={attachment.warning}>
                        ⚠
                      </span>
                    )}
                    <button
                      className="rounded px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                      onClick={() => void saveAttachment(attachment.id)}
                    >
                      Save
                    </button>
                  </div>
                ))}
              </div>
            )}
            {inline.length > 0 && (
              <div className={showInlineImages ? 'mt-2' : 'mt-1'}>
                {!showInlineImages && (
                  <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    {inline.length} inline image{inline.length === 1 ? '' : 's'} used for formatting (logos,
                    backgrounds) {inline.length === 1 ? 'is' : 'are'} hidden from the attachment list.
                  </p>
                )}
                {showInlineImages && (
                  <div className="flex flex-wrap gap-2">
                    {inline.map((attachment) => (
                      <div
                        key={attachment.id}
                        className="flex items-center gap-2 rounded border border-dashed border-slate-300 px-2 py-1 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
                      >
                        <span className="max-w-[220px] truncate" title={attachment.filename}>
                          {attachment.filename || 'inline image'}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {Math.max(1, Math.round(attachment.size / 1024))} KB
                        </span>
                        <button
                          className="rounded px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                          onClick={() => void saveAttachment(attachment.id)}
                        >
                          Save
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })()}

      <div className="min-h-0 flex-1 bg-white dark:bg-slate-900">
        {detail.html ? (
          <SafeMessageHtml html={detail.html} dark={dark} />
        ) : (
          <pre className="h-full overflow-auto whitespace-pre-wrap p-4 text-[13px] leading-relaxed">
            {detail.text ?? detail.snippet}
          </pre>
        )}
      </div>
    </section>
  )
}
