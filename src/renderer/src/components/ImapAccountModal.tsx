import { useEffect, useState } from 'react'
import type { Account, MailServerConfig } from '@shared/types'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'

interface FormState {
  email: string
  displayName: string
  username: string
  password: string
  imap: MailServerConfig
  smtp: MailServerConfig
}

const EMPTY: FormState = {
  email: '',
  displayName: '',
  username: '',
  password: '',
  imap: { host: '', port: 993, secure: true },
  smtp: { host: '', port: 465, secure: true }
}

function Field({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <label className="mb-3 block">
      <span className="mb-0.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-0.5 block text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
          {hint}
        </span>
      )}
    </label>
  )
}

const inputClass =
  'w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950'

function serverLabel(server: MailServerConfig | undefined): string {
  if (!server) return 'not configured'
  return `${server.host}:${server.port} (${server.secure ? 'SSL/TLS' : 'STARTTLS'})`
}

export function ImapAccountModal(): React.JSX.Element | null {
  const dialog = useStore((s) => s.imapDialog)
  const accounts = useStore((s) => s.accounts)
  const close = useStore((s) => s.closeImapDialog)
  const refreshAll = useStore((s) => s.refreshAll)
  const selectAccount = useStore((s) => s.selectAccount)
  const toast = useStore((s) => s.toast)
  const [form, setForm] = useState<FormState>(EMPTY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reauthAccount: Account | undefined =
    dialog?.mode === 'reauth'
      ? accounts.find((account) => account.id === dialog.accountId)
      : undefined

  useEffect(() => {
    if (!dialog) return
    setError(null)
    if (dialog.mode === 'reauth') {
      setForm({ ...EMPTY, password: '' })
    } else {
      setForm({ ...EMPTY, imap: { ...EMPTY.imap }, smtp: { ...EMPTY.smtp } })
    }
  }, [dialog])

  if (!dialog) return null

  const isReauth = dialog.mode === 'reauth'
  if (isReauth && !reauthAccount) return null

  function patch(patchValue: Partial<FormState>): void {
    setForm((current) => ({ ...current, ...patchValue }))
  }

  function setServer(kind: 'imap' | 'smtp', patchValue: Partial<MailServerConfig>): void {
    setForm((current) => ({
      ...current,
      [kind]: { ...current[kind], ...patchValue }
    }))
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (isReauth && reauthAccount) {
        await invoke('accounts:reauth', {
          accountId: reauthAccount.id,
          password: form.password
        })
        await refreshAll()
        useStore.setState((state) => ({
          needsReauth: { ...state.needsReauth, [reauthAccount.id]: false },
          imapDialog: null
        }))
        toast('success', 'Password updated and mailbox connected')
      } else {
        const account = (await invoke('accounts:addImap', {
          email: form.email.trim(),
          displayName: form.displayName.trim() || form.email.trim(),
          username: form.username.trim() || undefined,
          password: form.password,
          imap: form.imap,
          smtp: form.smtp
        })) as Account
        await refreshAll()
        await selectAccount(account.id)
        useStore.setState({ imapDialog: null })
        toast('success', `Added ${account.email}`)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      role="dialog"
      aria-modal="true"
      aria-label={isReauth ? 'Update mailbox password' : 'Add IMAP account'}
    >
      <form
        className="flex max-h-[92vh] w-[min(620px,94vw)] flex-col overflow-hidden rounded-xl bg-white shadow-2xl dark:bg-slate-900"
        onSubmit={(event) => void submit(event)}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold">
              {isReauth ? 'Update mailbox password' : 'Add IMAP / SMTP account'}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isReauth
                ? reauthAccount?.email
                : 'Standard password authentication with SSL/TLS or STARTTLS.'}
            </p>
          </div>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={close}
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {isReauth ? (
            <>
              <div className="mb-4 rounded border border-slate-200 bg-slate-50 p-2 text-[11.5px] text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
                <div>Incoming: {serverLabel(reauthAccount?.imap)}</div>
                <div>Outgoing: {serverLabel(reauthAccount?.smtp)}</div>
                <div>Username: {reauthAccount?.username ?? reauthAccount?.email}</div>
              </div>
              <Field label="Password or app password">
                <input
                  className={inputClass}
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={form.password}
                  onChange={(event) => patch({ password: event.target.value })}
                  required
                />
              </Field>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-x-3">
                <Field label="Email address">
                  <input
                    className={inputClass}
                    type="email"
                    autoComplete="email"
                    value={form.email}
                    onChange={(event) => patch({ email: event.target.value })}
                    required
                  />
                </Field>
                <Field label="Display name">
                  <input
                    className={inputClass}
                    value={form.displayName}
                    onChange={(event) => patch({ displayName: event.target.value })}
                    placeholder="Defaults to the email address"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-x-3">
                <Field
                  label="Username"
                  hint="Leave blank when it is the same as the email address."
                >
                  <input
                    className={inputClass}
                    autoComplete="username"
                    value={form.username}
                    onChange={(event) => patch({ username: event.target.value })}
                    placeholder={form.email || 'Same as email'}
                  />
                </Field>
                <Field
                  label="Password / app password"
                  hint="Stored encrypted with Windows DPAPI. Never written in plaintext."
                >
                  <input
                    className={inputClass}
                    type="password"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(event) => patch({ password: event.target.value })}
                    required
                  />
                </Field>
              </div>

              <h3 className="mb-2 mt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Incoming IMAP
              </h3>
              <div className="grid grid-cols-[1fr_90px_130px] gap-x-3">
                <Field label="IMAP server">
                  <input
                    className={inputClass}
                    value={form.imap.host}
                    onChange={(event) => setServer('imap', { host: event.target.value })}
                    placeholder="imap.example.com"
                    required
                  />
                </Field>
                <Field label="IMAP port">
                  <input
                    className={inputClass}
                    type="number"
                    min={1}
                    max={65535}
                    value={form.imap.port}
                    onChange={(event) => setServer('imap', { port: Number(event.target.value) || 993 })}
                    required
                  />
                </Field>
                <Field label="IMAP security">
                  <select
                    className={inputClass}
                    value={form.imap.secure ? 'ssl' : 'starttls'}
                    onChange={(event) => {
                      const secure = event.target.value === 'ssl'
                      setServer('imap', {
                        secure,
                        port: secure ? 993 : 143
                      })
                    }}
                  >
                    <option value="ssl">SSL/TLS</option>
                    <option value="starttls">STARTTLS</option>
                  </select>
                </Field>
              </div>

              <h3 className="mb-2 mt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Outgoing SMTP
              </h3>
              <div className="grid grid-cols-[1fr_90px_130px] gap-x-3">
                <Field label="SMTP server">
                  <input
                    className={inputClass}
                    value={form.smtp.host}
                    onChange={(event) => setServer('smtp', { host: event.target.value })}
                    placeholder="smtp.example.com"
                    required
                  />
                </Field>
                <Field label="SMTP port">
                  <input
                    className={inputClass}
                    type="number"
                    min={1}
                    max={65535}
                    value={form.smtp.port}
                    onChange={(event) => setServer('smtp', { port: Number(event.target.value) || 465 })}
                    required
                  />
                </Field>
                <Field label="SMTP security">
                  <select
                    className={inputClass}
                    value={form.smtp.secure ? 'ssl' : 'starttls'}
                    onChange={(event) => {
                      const secure = event.target.value === 'ssl'
                      setServer('smtp', {
                        secure,
                        port: secure ? 465 : 587
                      })
                    }}
                  >
                    <option value="ssl">SSL/TLS</option>
                    <option value="starttls">STARTTLS</option>
                  </select>
                </Field>
              </div>

              <p className="text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                SimpleMail checks both servers before saving. Many providers require an app
                password when two-step verification is enabled. Certificates are always verified.
              </p>
            </>
          )}

          {error && (
            <p role="alert" className="mt-3 rounded border border-red-300 bg-red-50 p-2 text-[11.5px] text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <button
            type="button"
            className="rounded border border-slate-300 px-3 py-1 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded bg-blue-700 px-3 py-1 text-[12px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            disabled={busy || form.password.length === 0}
          >
            {busy ? 'Checking servers…' : isReauth ? 'Update password' : 'Add account'}
          </button>
        </div>
      </form>
    </div>
  )
}
