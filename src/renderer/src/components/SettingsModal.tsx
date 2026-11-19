import { useState } from 'react'
import type { AppSettings } from '@shared/types'
import { useStore } from '../store'
import { RulesSettings } from './RulesSettings'
import { invoke, errorMessage } from '../lib/api'
import { playNewMailChime } from '../lib/sound'

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="mb-3 block">
      <span className="mb-0.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </span>
      {children}
      {hint && <span className="mt-0.5 block text-[10.5px] text-slate-500 dark:text-slate-400">{hint}</span>}
    </label>
  )
}

export function SettingsModal() {
  const settings = useStore((s) => s.settings)
  const llmKeySet = useStore((s) => s.llmKeySet)
  const toast = useStore((s) => s.toast)
  const oauthSecretsSet = useStore((s) => s.oauthSecretsSet)
  const vaultAvailable = useStore((s) => s.info?.vaultAvailable ?? false)
  const save = useStore((s) => s.setSettings)
  const setView = useStore((s) => s.setView)
  const clearCache = useStore((s) => s.clearCache)
  const resetSorting = useStore((s) => s.resetSortingData)
  const refreshAll = useStore((s) => s.refreshAll)
  const removeAccount = useStore((s) => s.removeAccount)
  const reauth = useStore((s) => s.reauth)
  const accounts = useStore((s) => s.accounts)
  const [draft, setDraft] = useState<AppSettings>(settings)
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [googleSecret, setGoogleSecret] = useState('')
  const [microsoftSecret, setMicrosoftSecret] = useState('')
  const [llmTesting, setLlmTesting] = useState(false)
  const [llmTestResult, setLlmTestResult] = useState<string | null>(null)

  function patch<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    setDraft((d) => ({ ...d, [key]: value }))
    void save({ [key]: value } as Partial<AppSettings>)
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="flex h-[min(760px,92vh)] w-[min(780px,94vw)] flex-col rounded-xl bg-white shadow-2xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold">Settings</h2>
          <button className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => void setView('mail')} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Appearance</h3>
          <Field label="Theme">
            <select
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.theme}
              onChange={(e) => patch('theme', e.target.value as AppSettings['theme'])}
            >
              <option value="system">Follow Windows</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </Field>

          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Privacy & mail</h3>
          <Field label="Remote images" hint="Blocked by default. You can allow them per message or sender while reading.">
            <select
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.remoteImages}
              onChange={(e) => patch('remoteImages', e.target.value as AppSettings['remoteImages'])}
            >
              <option value="block">Always block</option>
              <option value="ask">Ask per message (default)</option>
              <option value="allow">Allow for all senders</option>
            </select>
          </Field>
          <label className="mb-2 flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" checked={draft.hidePromotions} onChange={(e) => patch('hidePromotions', e.target.checked)} />
            Hide promotions from the Inbox view (never moves mail)
          </label>
          <label className="mb-3 flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" checked={draft.threading} onChange={(e) => patch('threading', e.target.checked)} />
            Group messages by conversation (threads)
          </label>
          <Field
            label="Read receipts"
            hint="A sender can ask for confirmation that you read a message. SimpleMail never sends one without your action unless you choose “Always” here."
          >
            <select
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.readReceipts}
              onChange={(e) => patch('readReceipts', e.target.value as AppSettings['readReceipts'])}
            >
              <option value="ask">Ask before sending a receipt (default)</option>
              <option value="never">Never send read receipts</option>
              <option value="always">Send automatically when requested</option>
            </select>
          </Field>
          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">New mail alerts</h3>
          <p className="mb-2 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
            Alerts fire only when SimpleMail is minimised or another app has focus. The badge
            clears when you return to SimpleMail.
          </p>
          <label className="mb-2 flex items-center gap-2 text-[12.5px]">
            <input
              type="checkbox"
              checked={draft.newMailBadge}
              onChange={(e) => patch('newMailBadge', e.target.checked)}
            />
            Show a new-message counter on the app icon and flash the taskbar
          </label>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-[12.5px]">
              <input
                type="checkbox"
                checked={draft.newMailSound}
                onChange={(e) => patch('newMailSound', e.target.checked)}
              />
              Play a chime for new mail
            </label>
            <button
              className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              onClick={() => playNewMailChime()}
            >
              Test sound
            </button>
          </div>
          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Compose signatures</h3>
          <Field
            label="Default signature"
            hint="Plain-text templates. Compose can switch to another template or none."
          >
            <select
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.defaultSignature}
              onChange={(e) => patch('defaultSignature', e.target.value)}
              aria-label="Default signature"
            >
              <option value="">None</option>
              {draft.signatureTemplates.map((template) => (
                <option key={template.name} value={template.name}>
                  {template.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="mb-3 space-y-2">
            {draft.signatureTemplates.map((template, index) => (
              <div key={index} className="rounded border border-slate-200 p-2 dark:border-slate-700">
                <div className="mb-1 flex gap-1">
                  <input
                    className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
                    value={template.name}
                    aria-label={`Signature ${index + 1} name`}
                    placeholder="Template name"
                    onChange={(e) => {
                      const name = e.target.value
                      const next = draft.signatureTemplates.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, name } : item
                      )
                      patch('signatureTemplates', next)
                      if (draft.defaultSignature === template.name) patch('defaultSignature', name)
                    }}
                  />
                  <button
                    className="rounded border border-red-300 px-1.5 py-0.5 text-[10.5px] text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                    onClick={() => {
                      const removed = template.name
                      patch(
                        'signatureTemplates',
                        draft.signatureTemplates.filter((_item, itemIndex) => itemIndex !== index)
                      )
                      if (draft.defaultSignature === removed) patch('defaultSignature', '')
                    }}
                  >
                    Remove
                  </button>
                </div>
                <textarea
                  className="min-h-16 w-full rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
                  value={template.text}
                  aria-label={`Signature ${index + 1} text`}
                  placeholder="Name, title, phone…"
                  onChange={(e) => {
                    const next = draft.signatureTemplates.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, text: e.target.value } : item
                    )
                    patch('signatureTemplates', next)
                  }}
                />
              </div>
            ))}
            <button
              className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              onClick={() => {
                let number = draft.signatureTemplates.length + 1
                while (draft.signatureTemplates.some((template) => template.name === `Signature ${number}`)) {
                  number += 1
                }
                patch('signatureTemplates', [
                  ...draft.signatureTemplates,
                  { name: `Signature ${number}`, text: '' }
                ])
              }}
            >
              Add signature template
            </button>
          </div>
          <Field label="Local cache cap (MB)">
            <input
              type="number"
              min={128}
              className="w-40 rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.cacheCapMb}
              onChange={(e) => patch('cacheCapMb', Number(e.target.value) || 2048)}
            />
          </Field>
          <div className="mb-4 flex flex-wrap gap-2">
            <button className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void clearCache()}>
              Clear local cache
            </button>
            <button className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void resetSorting()}>
              Reset sorting data
            </button>
          </div>

          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Accounts (OAuth client IDs)</h3>
          <p className="mb-2 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
            SimpleMail ships with no client IDs. Create an OAuth client of type <strong>Desktop app</strong> (Google)
            or add the <strong>Mobile and desktop applications</strong> platform (Microsoft) with the loopback
            redirect
            <code className="mx-1 rounded bg-slate-100 px-1 dark:bg-slate-800">http://127.0.0.1/callback</code>
            and paste the Client ID here. Web application clients require a client secret and are not supported.
            See docs/provider-setup.md.
          </p>
          <Field label="Google client ID">
            <input
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.oauthClientIds.google ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, oauthClientIds: { ...d.oauthClientIds, google: e.target.value } }))}
              onBlur={(e) => void save({ oauthClientIds: { ...draft.oauthClientIds, google: e.target.value } })}
            />
          </Field>
          <Field
            label="Google client secret"
            hint={
              oauthSecretsSet.google
                ? `A secret is ${vaultAvailable ? 'stored with Windows protection' : 'kept in memory for this session only'}. Paste a new value to replace it, or save an empty field to remove it.`
                : 'Required for Google Desktop app clients. Copy the secret from the same OAuth client in Google Cloud Console.'
            }
          >
            <input
              type="password"
              aria-label="Google client secret"
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={googleSecret}
              onChange={(e) => setGoogleSecret(e.target.value)}
              placeholder={oauthSecretsSet.google ? '•••••••• (set)' : 'not set'}
            />
          </Field>
          <button
            className="mb-4 rounded bg-blue-700 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-blue-800"
            onClick={() => {
              void save({ oauthClientSecrets: { google: googleSecret } })
              setGoogleSecret('')
            }}
          >
            Save Google secret
          </button>

          <Field label="Microsoft client ID">
            <input
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.oauthClientIds.microsoft ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, oauthClientIds: { ...d.oauthClientIds, microsoft: e.target.value } }))}
              onBlur={(e) => void save({ oauthClientIds: { ...draft.oauthClientIds, microsoft: e.target.value } })}
            />
          </Field>

          <Field
            label="Microsoft client secret (optional)"
            hint={
              oauthSecretsSet.microsoft
                ? `A secret is ${vaultAvailable ? 'stored with Windows protection' : 'kept in memory for this session only'}. Save an empty field to remove it.`
                : 'Not needed for public/native app registrations. Only set this if your tenant requires a secret.'
            }
          >
            <input
              type="password"
              aria-label="Microsoft client secret"
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={microsoftSecret}
              onChange={(e) => setMicrosoftSecret(e.target.value)}
              placeholder={oauthSecretsSet.microsoft ? '•••••••• (set)' : 'not set'}
            />
          </Field>
          <button
            className="mb-4 rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            onClick={() => {
              void save({ oauthClientSecrets: { microsoft: microsoftSecret } })
              setMicrosoftSecret('')
            }}
          >
            Save Microsoft secret
          </button>

          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Assistant (optional)</h3>
          <p className="mb-2 rounded bg-amber-50 px-2 py-1.5 text-[10.5px] leading-snug text-amber-900 dark:bg-amber-950 dark:text-amber-100">
            Off by default. When enabled, the text of a message you explicitly select is sent to the endpoint you configure.
            Attachments are never sent. The assistant cannot send, move, delete or fetch anything.
          </p>
          <label className="mb-3 flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" checked={draft.llmEnabled} onChange={(e) => patch('llmEnabled', e.target.checked)} />
            Enable the assistant
          </label>
          <Field
            label="Endpoint (LM Studio or OpenAI-compatible)"
            hint="LM Studio native: http://localhost:1234/api/v1/chat · OpenAI base: http://localhost:1234/v1 · Ollama: http://127.0.0.1:11434/v1"
          >
            <input
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.llmEndpoint}
              onChange={(e) => patch('llmEndpoint', e.target.value)}
            />
          </Field>
          <Field label="Model">
            <input
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={draft.llmModel}
              onChange={(e) => patch('llmModel', e.target.value)}
            />
          </Field>
          <Field label="API key" hint={llmKeySet ? 'A key is stored (encrypted with Windows protection). Type a new one to replace it.' : 'Stored with Windows safeStorage when available; never in the database.'}>
            <input
              type="password"
              className="w-full rounded border border-slate-300 px-2 py-1 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value)
                setClearKey(false)
              }}
              placeholder={llmKeySet ? '•••••••• (set)' : 'not set'}
            />
          </Field>
          <div className="mb-3 flex items-center gap-3">
            <button
              className="rounded bg-blue-700 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-blue-800"
              onClick={() => {
                void save({ llmApiKey: clearKey ? '' : apiKey })
                setApiKey('')
                setClearKey(false)
              }}
            >
              Save key
            </button>
            <label className="flex items-center gap-1 text-[11.5px]">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => {
                  setClearKey(e.target.checked)
                  setApiKey('')
                }}
              />
              Remove stored key
            </label>
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <button
              className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
              disabled={llmTesting || !draft.llmEnabled}
              onClick={async () => {
                setLlmTesting(true)
                setLlmTestResult(null)
                try {
                  const result = (await invoke('llm:test', {})) as { text?: string }
                  setLlmTestResult(`Connected — ${result.text || 'ok'}`)
                  toast('success', 'Assistant connection works')
                } catch (err) {
                  setLlmTestResult(errorMessage(err))
                  toast('error', errorMessage(err))
                } finally {
                  setLlmTesting(false)
                }
              }}
            >
              {llmTesting ? 'Testing…' : 'Test assistant'}
            </button>
            {llmTestResult && (
              <span className="text-[10.5px] text-slate-500 dark:text-slate-400">{llmTestResult}</span>
            )}
          </div>

          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Storage disclosure</h3>
          <ul className="mb-2 list-disc pl-5 text-[10.5px] leading-relaxed text-slate-600 dark:text-slate-300">
            <li>OAuth tokens and mailbox passwords are protected by Windows DPAPI via Electron safeStorage. {vaultAvailable ? 'Available on this device.' : 'Unavailable: secrets stay in memory for this session only.'}</li>
            <li>DPAPI protects tokens from other Windows users, not from malware running as you.</li>
            <li>The local message cache and imported PST archives are stored unencrypted on this PC.</li>
            <li>Clear local cache never deletes imported archives; use “Remove archive” for those.</li>
          </ul>

          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">
            Confirmed rules
          </h3>
          <RulesSettings />

          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-slate-500">Accounts</h3>
          {accounts.map((account) => (
            <div key={account.id} className="mb-1 flex items-center justify-between text-[12px]">
              <span>{account.email}</span>
              <span className="flex gap-2">
                {account.provider === 'imap' && (
                  <button
                    className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    onClick={() => void reauth(account.id)}
                  >
                    Update password
                  </button>
                )}
                <button
                  className="rounded border border-red-300 px-2 py-0.5 text-[11px] text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                  onClick={() => {
                    if (!window.confirm(`Remove ${account.email}? Its tokens, cache and queued actions will be deleted.`)) return
                    void removeAccount(account.id)
                    void refreshAll()
                  }}
                >
                  Remove
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
