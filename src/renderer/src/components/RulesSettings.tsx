import { useEffect, useState, type FormEvent } from 'react'
import type { MailRule } from '@shared/types'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'

export function RulesSettings(): React.JSX.Element {
  const accountId = useStore((s) => s.accountId)
  const folders = useStore((s) => s.folders)
  const toast = useStore((s) => s.toast)
  const [rules, setRules] = useState<MailRule[]>([])
  const [ruleType, setRuleType] = useState<'sender' | 'domain'>('sender')
  const [ruleValue, setRuleValue] = useState('')
  const [ruleTarget, setRuleTarget] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editType, setEditType] = useState<'sender' | 'domain'>('sender')
  const [editValue, setEditValue] = useState('')
  const [editTarget, setEditTarget] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!accountId) {
      setRules([])
      return
    }
    let active = true
    void invoke('rules:list', { accountId })
      .then((result) => {
        if (active && Array.isArray(result)) setRules(result as MailRule[])
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [accountId])

  const targets = folders.filter((folder) => folder.specialUse !== 'inbox')
  useEffect(() => {
    if (!targets.some((folder) => folder.path === ruleTarget)) {
      setRuleTarget(targets[0]?.path ?? '')
    }
  }, [folders, ruleTarget])

  async function createRule(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!accountId || !ruleValue.trim() || !ruleTarget) return
    const description =
      ruleType === 'sender'
        ? `mail from ${ruleValue.trim()}`
        : `mail from @${ruleValue.trim().replace(/^@/, '')}`
    if (
      !window.confirm(
        `Always move new Inbox ${description} to “${ruleTarget}” on sync? Existing messages are only moved if they are still in the Inbox when a sync runs.`
      )
    ) {
      return
    }
    setBusy(true)
    try {
      const rule = (await invoke('rules:create', {
        accountId,
        matchType: ruleType,
        matchValue: ruleValue.trim(),
        targetFolder: ruleTarget
      })) as MailRule
      setRules((current) => [...current, rule])
      setRuleValue('')
      toast('success', 'Rule created')
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function toggleRule(rule: MailRule): Promise<void> {
    if (!accountId) return
    try {
      const updated = (await invoke('rules:setEnabled', {
        accountId,
        id: rule.id,
        enabled: !rule.enabled
      })) as MailRule
      setRules((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    } catch (err) {
      toast('error', errorMessage(err))
    }
  }

  async function saveEdit(rule: MailRule, event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!accountId || !editValue.trim() || !editTarget) return
    setBusy(true)
    try {
      const updated = (await invoke('rules:update', {
        accountId,
        id: rule.id,
        matchType: editType,
        matchValue: editValue.trim(),
        targetFolder: editTarget
      })) as MailRule
      setRules((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      setEditingId(null)
      toast('success', 'Rule updated')
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  function startEdit(rule: MailRule): void {
    setEditingId(rule.id)
    setEditType(rule.matchType)
    setEditValue(rule.matchValue)
    setEditTarget(rule.targetFolder)
  }

  async function removeRule(rule: MailRule): Promise<void> {
    if (!accountId) return
    if (!window.confirm(`Delete the rule for ${rule.matchValue} → ${rule.targetFolder}?`)) return
    try {
      await invoke('rules:delete', { accountId, id: rule.id })
      setRules((current) => current.filter((item) => item.id !== rule.id))
      toast('success', 'Rule deleted')
    } catch (err) {
      toast('error', errorMessage(err))
    }
  }

  if (!accountId) {
    return (
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Select an account to manage its rules.
      </p>
    )
  }

  return (
    <div>
      <p className="mb-2 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
        Rules only move future Inbox mail from a sender or domain. They run after a sync, are
        logged, and can be paused or deleted here.
      </p>
      {rules.length > 0 ? (
        <ul className="mb-3 space-y-1">
          {rules.map((rule) => (
            <li
              key={rule.id}
              className="rounded border border-slate-200 px-2 py-1 text-[11.5px] dark:border-slate-700"
            >
              {editingId === rule.id ? (
                <form className="flex flex-wrap items-end gap-1.5" onSubmit={(event) => void saveEdit(rule, event)}>
                  <select
                    className="rounded border border-slate-300 px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                    value={editType}
                    onChange={(event) => setEditType(event.target.value as 'sender' | 'domain')}
                    aria-label="Edit rule match type"
                  >
                    <option value="sender">Sender address</option>
                    <option value="domain">Sender domain</option>
                  </select>
                  <input
                    className="min-w-32 flex-1 rounded border border-slate-300 px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                    value={editValue}
                    onChange={(event) => setEditValue(event.target.value)}
                    aria-label="Edit rule match value"
                  />
                  <select
                    className="rounded border border-slate-300 px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                    value={editTarget}
                    onChange={(event) => setEditTarget(event.target.value)}
                    aria-label="Edit rule destination folder"
                  >
                    {targets.map((folder) => (
                      <option key={folder.path} value={folder.path}>
                        {folder.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="rounded bg-blue-700 px-1.5 py-0.5 text-[10.5px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                    disabled={busy || !editValue.trim() || !editTarget}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    onClick={() => setEditingId(null)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={() => void toggleRule(rule)}
                      aria-label={`Enable rule for ${rule.matchValue}`}
                    />
                    <span className="truncate">
                      {rule.matchType === 'domain' ? '@' : ''}
                      {rule.matchValue} → {rule.targetFolder}
                    </span>
                  </label>
                  <span className="flex shrink-0 gap-1">
                    <button
                      className="rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      onClick={() => startEdit(rule)}
                    >
                      Edit
                    </button>
                    <button
                      className="rounded border border-red-300 px-1.5 py-0.5 text-[10.5px] text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                      onClick={() => void removeRule(rule)}
                    >
                      Delete
                    </button>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-[11px] text-slate-500 dark:text-slate-400">No rules yet.</p>
      )}
      <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(event) => void createRule(event)}>
        <label className="text-[11px]">
          <span className="mb-0.5 block text-slate-500">Match</span>
          <select
            className="rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
            value={ruleType}
            onChange={(event) => setRuleType(event.target.value as 'sender' | 'domain')}
          >
            <option value="sender">Sender address</option>
            <option value="domain">Sender domain</option>
          </select>
        </label>
        <label className="min-w-40 flex-1 text-[11px]">
          <span className="mb-0.5 block text-slate-500">
            {ruleType === 'sender' ? 'Email address' : 'Domain'}
          </span>
          <input
            className="w-full rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
            value={ruleValue}
            onChange={(event) => setRuleValue(event.target.value)}
            placeholder={ruleType === 'sender' ? 'news@example.com' : 'example.com'}
            aria-label="Rule match value"
          />
        </label>
        <label className="min-w-32 text-[11px]">
          <span className="mb-0.5 block text-slate-500">Move to</span>
          <select
            className="w-full rounded border border-slate-300 px-2 py-1 text-[12px] dark:border-slate-700 dark:bg-slate-950"
            value={ruleTarget}
            onChange={(event) => setRuleTarget(event.target.value)}
            aria-label="Rule destination folder"
          >
            {targets.map((folder) => (
              <option key={folder.path} value={folder.path}>
                {folder.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="rounded bg-blue-700 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          disabled={busy || !ruleValue.trim() || !ruleTarget}
        >
          Add rule
        </button>
      </form>
    </div>
  )
}
