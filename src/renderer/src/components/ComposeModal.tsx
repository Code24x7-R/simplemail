import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'

export function ComposeModal() {
  const compose = useStore((s) => s.compose)
  const update = useStore((s) => s.updateCompose)
  const close = useStore((s) => s.closeCompose)
  const send = useStore((s) => s.sendCompose)
  const saveDraftToServer = useStore((s) => s.saveDraftToServer)
  const draftSaving = useStore((s) => s.draftSaving)
  const draftSyncError = useStore((s) => s.draftSyncError)
  const toast = useStore((s) => s.toast)
  const applySignature = useStore((s) => s.applySignature)
  const settings = useStore((s) => s.settings)
  const accountId = useStore((s) => s.accountId)
  const accounts = useStore((s) => s.accounts)
  const [busy, setBusy] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [contacts, setContacts] = useState<Array<{ address: string; name: string }>>([])
  const composeOpen = Boolean(compose)
  const composeAccountId = compose?.accountId ?? accountId
  const fromAccount = accounts.find((account) => account.id === composeAccountId)

  useEffect(() => {
    if (!composeOpen || !composeAccountId) return
    let active = true
    void invoke('contacts:recent', { accountId: composeAccountId, limit: 100 })
      .then((result) => {
        if (active && Array.isArray(result)) setContacts(result as Array<{ address: string; name: string }>)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [composeOpen, composeAccountId])

  if (!compose) return null

  async function pickFiles() {
    try {
      const result = (await invoke('mail:pickAttachments', {})) as { paths: string[] }
      if (result.paths.length) {
        update({ attachments: [...compose!.attachments, ...result.paths] })
      }
    } catch (err) {
      toast('error', errorMessage(err))
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6" role="dialog" aria-modal="true" aria-label="Compose message">
      <div className="flex h-[min(720px,92vh)] w-[min(880px,94vw)] flex-col rounded-xl bg-white shadow-2xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold">
              {compose.mode === 'reply' ? 'Reply' : compose.mode === 'replyAll' ? 'Reply all' : compose.mode === 'forward' ? 'Forward' : 'New message'}
            </h2>
            {fromAccount && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                From {fromAccount.displayName} &lt;{fromAccount.email}&gt;
              </p>
            )}
          </div>
          <button className="rounded px-2 py-1 text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={close} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="grid gap-2 border-b border-slate-200 px-4 py-3 text-[12.5px] dark:border-slate-800">
          <label className="flex items-center gap-2">
            <span className="w-14 text-slate-500">To</span>
            <input
              className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              value={compose.to}
              onChange={(e) => update({ to: e.target.value })}
              aria-label="To"
              list="compose-contacts"
              placeholder="name@example.com"
              autoFocus
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-14 text-slate-500">Cc</span>
            <input
              className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              value={compose.cc}
              onChange={(e) => update({ cc: e.target.value })}
              aria-label="Cc"
              list="compose-contacts"
              placeholder="optional"
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-14 text-slate-500">Bcc</span>
            <input
              className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              value={compose.bcc ?? ''}
              onChange={(e) => update({ bcc: e.target.value })}
              aria-label="Bcc"
              list="compose-contacts"
              placeholder="optional — hidden from other recipients"
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-14 text-slate-500">Signature</span>
            <select
              className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              value={compose.signatureName ?? ''}
              onChange={(e) => applySignature(e.target.value)}
              aria-label="Signature"
            >
              <option value="">No signature</option>
              {settings.signatureTemplates.map((template) => (
                <option key={template.name} value={template.name}>
                  {template.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="w-14 text-slate-500">Subject</span>
            <input
              className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              aria-label="Subject"
              value={compose.subject}
              onChange={(e) => update({ subject: e.target.value })}
            />
          </label>
          <label className="ml-14 flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={Boolean(compose.requestReadReceipt)}
              onChange={(e) => update({ requestReadReceipt: e.target.checked })}
            />
            Request a read receipt (the recipient may decline)
          </label>
          <label className="ml-14 flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={Boolean(compose.requestDeliveryReceipt)}
              onChange={(e) => update({ requestDeliveryReceipt: e.target.checked })}
            />
            Request a delivery receipt (only when your mail server supports it)
          </label>
        </div>
        <datalist id="compose-contacts">
          {contacts.map((contact) => (
            <option key={contact.address} value={contact.address}>
              {contact.name}
            </option>
          ))}
        </datalist>
        <textarea
          className="min-h-0 flex-1 resize-none border-0 px-4 py-3 text-[13px] leading-relaxed outline-none dark:bg-slate-900"
          value={compose.text}
          onChange={(e) => update({ text: e.target.value })}
          aria-label="Message body"
          placeholder="Write your message…"
        />
        {compose.attachments.length > 0 && (
          <div className="border-t border-slate-200 px-4 py-2 dark:border-slate-800">
            {compose.attachments.map((path) => (
              <div key={path} className="flex items-center justify-between text-[11.5px]">
                <span className="truncate">{path.split(/[\\/]/).pop()}</span>
                <button
                  className="rounded px-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  onClick={() => update({ attachments: compose.attachments.filter((p) => p !== path) })}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex gap-2">
            <button className="rounded border px-2 py-1 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void pickFiles()}>
              Attach files
            </button>
            <button
              className="rounded border px-2 py-1 text-[12px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
              disabled={savingDraft || draftSaving}
              onClick={async () => {
                setSavingDraft(true)
                await saveDraftToServer()
                setSavingDraft(false)
              }}
            >
              {savingDraft ? 'Saving…' : 'Save draft'}
            </button>
            <span className="self-center text-[10.5px] text-slate-500" role="status">
              {draftSaving || savingDraft
                ? 'Syncing draft…'
                : draftSyncError
                  ? 'Draft sync failed; local copy is safe'
                  : compose.dirty
                    ? 'Local draft saved'
                    : compose.draftUid
                      ? 'Draft synced'
                      : 'Local draft saved'}
            </span>
          </div>
          <button
            className="rounded-md bg-blue-700 px-4 py-1.5 text-[12.5px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              await send()
              setBusy(false)
            }}
          >
            {busy ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  )
}
