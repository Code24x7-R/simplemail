import { useEffect, useState } from 'react'
import type { OAuthProviderId } from '@shared/types'
import { useStore } from '../store'
import { errorMessage } from '../lib/api'

const inputClass =
  'w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950'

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

export function OAuthAccountModal({
  provider,
  onClose,
  onConnect
}: {
  provider: OAuthProviderId
  onClose: () => void
  onConnect: (provider: OAuthProviderId) => Promise<void>
}): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const oauthSecretsSet = useStore((s) => s.oauthSecretsSet)
  const accounts = useStore((s) => s.accounts)
  const authProgress = useStore((s) => s.authProgress)
  const setSettings = useStore((s) => s.setSettings)
  const label = provider === 'google' ? 'Google' : 'Microsoft'
  const [clientId, setClientId] = useState(settings.oauthClientIds[provider] ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const secretSet = oauthSecretsSet[provider]
  const providerAccounts = accounts.filter((account) => account.provider === provider)
  const progress = authProgress?.provider === provider ? authProgress : null

  useEffect(() => {
    useStore.setState({ authProgress: null })
  }, [provider])

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setError(null)
    const trimmedId = clientId.trim()
    const trimmedSecret = secret.trim()
    if (!trimmedId) {
      setError(`Enter the ${label} OAuth client ID.`)
      return
    }
    if (provider === 'google' && !secretSet && !trimmedSecret) {
      setError('Enter the Google client secret generated with that Desktop app client.')
      return
    }
    setBusy(true)
    try {
      const patch: Parameters<typeof setSettings>[0] = {
        oauthClientIds: { ...settings.oauthClientIds, [provider]: trimmedId }
      }
      if (trimmedSecret) patch.oauthClientSecrets = { [provider]: trimmedSecret }
      await setSettings(patch)
      const latest = useStore.getState()
      if ((latest.settings.oauthClientIds[provider] ?? '') !== trimmedId) {
        throw new Error(`The ${label} client ID could not be saved.`)
      }
      if (trimmedSecret && !latest.oauthSecretsSet[provider]) {
        throw new Error(`The ${label} client secret could not be saved.`)
      }
      if (provider === 'google' && !latest.oauthSecretsSet.google) {
        throw new Error('Google requires the client secret generated with the Desktop app client.')
      }
      await onConnect(provider)
      setCompleted(true)
      setBusy(false)
      await new Promise((resolve) => setTimeout(resolve, 900))
      onClose()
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
      aria-label={`Connect ${label} account`}
    >
      <form
        className="flex max-h-[92vh] w-[min(560px,94vw)] flex-col overflow-hidden rounded-xl bg-white shadow-2xl dark:bg-slate-900"
        onSubmit={(event) => void submit(event)}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold">Connect {label} account</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Credentials for the {label} OAuth app, then the provider account chooser.
            </p>
          </div>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={onClose}
            aria-label="Close"
            disabled={busy || completed}
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <p className="mb-4 rounded border border-blue-200 bg-blue-50 p-2 text-[11px] leading-snug text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100">
            One {label} OAuth client can connect any number of {label} accounts. These values are
            shared by every {label} mailbox in SimpleMail; there is no separate client ID per
            mailbox.
          </p>

          <Field
            label={`${label} OAuth client ID`}
            hint={
              provider === 'google'
                ? 'Create a Desktop app client in Google Cloud Console and paste its Client ID.'
                : 'Create a Mobile and desktop applications platform in Entra and paste its Application (client) ID.'
            }
          >
            <input
              className={inputClass}
              aria-label={`${label} OAuth client ID`}
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </Field>

          <Field
            label={`${label} OAuth client secret${provider === 'microsoft' ? ' (optional)' : ''}`}
            hint={
              provider === 'google'
                ? secretSet
                  ? 'A secret is already stored. Leave this blank to keep it.'
                  : 'Required for Google Desktop app clients. Stored with Windows protection.'
                : secretSet
                  ? 'A secret is already stored. Leave this blank to keep it.'
                  : 'Not needed for public/native registrations. Only set this if your tenant requires a secret.'
            }
          >
            <input
              type="password"
              aria-label={`${label} OAuth client secret`}
              className={inputClass}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={secretSet ? '•••••••• (set — leave blank to keep)' : 'not set'}
              autoComplete="off"
            />
          </Field>

          {providerAccounts.length > 0 && (
            <p className="mb-3 rounded border border-amber-200 bg-amber-50 p-2 text-[10.5px] leading-snug text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
              This OAuth app is already used by {providerAccounts.length}{' '}
              {providerAccounts.length === 1 ? 'account' : 'accounts'}. Changing the client ID or
              secret can require re-signing those accounts in.
            </p>
          )}

          <p className="text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
            {provider === 'google'
              ? 'While the Google app is in Testing, add every mailbox you connect under OAuth consent screen → Test users.'
              : 'If your Microsoft tenant restricts third-party apps, an administrator may need to grant consent or allow the app.'}
          </p>

          {(busy || completed) && (
            <div
              role="status"
              aria-live="polite"
              className="mt-3 rounded border border-blue-200 bg-blue-50 p-2.5 text-[11.5px] text-blue-950 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100"
            >
              <div className="flex items-start gap-2">
                <span
                  className={`mt-1 inline-block h-2 w-2 shrink-0 rounded-full ${
                    completed ? 'bg-green-600' : 'animate-pulse bg-blue-600'
                  }`}
                />
                <div className="min-w-0">
                  <div className="font-semibold">
                    {completed
                      ? 'Account connected. Closing…'
                      : (progress?.message ?? `Opening ${label} sign-in…`)}
                  </div>
                  {!completed && (
                    <div className="mt-0.5 leading-snug text-blue-800 dark:text-blue-200">
                      The browser handles sign-in and consent. SimpleMail continues automatically
                      after you approve access; token exchange and the first folder load can take a
                      few seconds.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="mt-3 rounded border border-red-300 bg-red-50 p-2 text-[11.5px] text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100"
            >
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <button
            type="button"
            className="rounded border border-slate-300 px-3 py-1 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={onClose}
            disabled={busy || completed}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded bg-blue-700 px-3 py-1 text-[12px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            disabled={busy || completed}
          >
            {completed
              ? 'Connected'
              : busy
                ? 'Sign-in in progress…'
                : `Open ${label} sign-in`}
          </button>
        </div>
      </form>
    </div>
  )
}
