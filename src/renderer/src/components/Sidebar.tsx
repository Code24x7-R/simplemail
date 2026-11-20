import { useEffect, useState } from 'react'
import { folderTreeRows } from '@shared/mail/folders'
import { badgeLabel } from '@shared/notify/count'
import { useStore } from '../store'
import { invoke, errorMessage } from '../lib/api'
import { QueueModal } from './QueueModal'
import { OAuthAccountModal } from './OAuthAccountModal'

const SPECIAL_LABEL: Record<string, string> = {
  inbox: 'Inbox',
  sent: 'Sent',
  drafts: 'Drafts',
  archive: 'Archive',
  junk: 'Junk',
  trash: 'Trash',
  none: ''
}

export function Sidebar() {
  const accounts = useStore((s) => s.accounts)
  const accountId = useStore((s) => s.accountId)
  const accountNewMail = useStore((s) => s.accountNewMail)
  const folders = useStore((s) => s.folders)
  const target = useStore((s) => s.target)
  const archives = useStore((s) => s.archives)
  const queueCount = useStore((s) => s.queueCount)
  const syncProgress = useStore((s) => s.syncProgress)
  const selectAccount = useStore((s) => s.selectAccount)
  const selectTarget = useStore((s) => s.selectTarget)
  const syncNow = useStore((s) => s.syncNow)
  const openCompose = useStore((s) => s.openCompose)
  const pickPst = useStore((s) => s.pickPst)
  const requestRemoveArchive = useStore((s) => s.requestRemoveArchive)
  const locateArchive = useStore((s) => s.locateArchive)
  const openFolderDialog = useStore((s) => s.openFolderDialog)
  const openImapDialog = useStore((s) => s.openImapDialog)
  const deleteFolder = useStore((s) => s.deleteFolder)
  const setView = useStore((s) => s.setView)
  const tags = useStore((s) => s.tags)
  const setTagFilter = useStore((s) => s.setTagFilter)
  const toast = useStore((s) => s.toast)
  const [showAdd, setShowAdd] = useState(false)
  const [oauthProvider, setOauthProvider] = useState<'google' | 'microsoft' | null>(null)
  const [archiveFolders, setArchiveFolders] = useState<Record<string, Array<{ path: string; name: string; depth: number; messageCount: number }>>>({})
  const [openArchive, setOpenArchive] = useState<string | null>(null)
  const [folderMenu, setFolderMenu] = useState<string | null>(null)
  const expandedArchiveId = useStore((s) => s.expandedArchiveId)
  const [busy, setBusy] = useState(false)
  const [showQueue, setShowQueue] = useState(false)
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (expandedArchiveId) setOpenArchive(expandedArchiveId)
  }, [expandedArchiveId])

  useEffect(() => {
    if (!openArchive) return
    if (archiveFolders[openArchive]) return
    void invoke('archives:folders', { archiveId: openArchive })
      .then((folders) => {
        setArchiveFolders((prev) => ({ ...prev, [openArchive]: folders as never }))
      })
      .catch((err) => toast('error', errorMessage(err)))
  }, [openArchive, archiveFolders, toast])

  const currentAccount = accounts.find((a) => a.id === accountId)
  const folderRows = folderTreeRows(folders, collapsedFolders)
  const isActive = (kind: 'mail' | 'archive', folderPath: string): boolean =>
    (target?.kind === kind &&
      (kind === 'mail'
        ? target.kind === 'mail' && target.folderPath === folderPath
        : target.kind === 'archive' && target.folderPath === folderPath))

  async function connectDemo() {
    setBusy(true)
    try {
      const added = (await invoke('accounts:demo', {})) as { id?: string } | undefined
      await useStore.getState().refreshAll()
      const id = added?.id ?? useStore.getState().accounts.at(-1)?.id
      if (id) await selectAccount(id)
      setShowAdd(false)
    } catch (err) {
      toast('error', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function startOAuth(provider: 'google' | 'microsoft') {
    const added = (await invoke('accounts:startAuth', { provider })) as
      | { id?: string; syncOk?: boolean; syncError?: string }
      | undefined
    await useStore.getState().refreshAll()
    const id = added?.id ?? useStore.getState().accounts.at(-1)?.id
    if (id) await selectAccount(id)
    setShowAdd(false)
    if (added?.syncOk === false) {
      throw new Error(
        added.syncError ??
          'Signed in, but the mailbox could not be loaded. Try Sync now, or check the connection error.'
      )
    }
  }

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between px-3 py-3">
        <div>
          <div className="text-base font-semibold tracking-tight">SimpleMail</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {useStore.getState().info?.edition === 'installed' ? 'Installed' : 'Development'}
          </div>
        </div>
        <button
          className="rounded-md bg-blue-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          onClick={() => openCompose()}
          disabled={!currentAccount}
          title="Compose (c)"
        >
          Compose
        </button>
      </div>

      <div className="border-b border-slate-200 px-2 pb-2 dark:border-slate-800">
        {accounts.map((account) => (
          <button
            key={account.id}
            onClick={() => void selectAccount(account.id)}
            className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
              account.id === accountId
                ? 'bg-slate-100 font-medium dark:bg-slate-800'
                : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-700 text-[11px] font-bold text-white">
              {account.displayName.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{account.displayName}</span>
              <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                {account.email}
              </span>
            </span>
            {(accountNewMail[account.id] ?? 0) > 0 && (
              <span
                className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
                title={`${accountNewMail[account.id]} new message${accountNewMail[account.id] === 1 ? '' : 's'}`}
                aria-label={`${accountNewMail[account.id]} new message${accountNewMail[account.id] === 1 ? '' : 's'}`}
              >
                {badgeLabel(accountNewMail[account.id])}
              </span>
            )}
          </button>
        ))}
        <button
          className="mt-1 w-full rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-left text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => setShowAdd((v) => !v)}
        >
          + Add account
        </button>
        {showAdd && (
          <div className="mt-1 space-y-1 rounded-md border border-slate-200 p-2 text-xs dark:border-slate-700">
            <button className="w-full rounded bg-slate-100 px-2 py-1.5 text-left hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700" disabled={busy} onClick={() => { setShowAdd(false); setOauthProvider('google') }}>
              Add Google account
            </button>
            <button className="w-full rounded bg-slate-100 px-2 py-1.5 text-left hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700" disabled={busy} onClick={() => { setShowAdd(false); setOauthProvider('microsoft') }}>
              Add Microsoft account
            </button>
            <button
              className="w-full rounded bg-slate-100 px-2 py-1.5 text-left hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700"
              disabled={busy}
              onClick={() => {
                setShowAdd(false)
                openImapDialog('add')
              }}
            >
              Add other IMAP / SMTP account…
            </button>
            {useStore.getState().info?.demo && (
              <button className="w-full rounded bg-slate-100 px-2 py-1.5 text-left hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-slate-700" disabled={busy} onClick={() => void connectDemo()}>
                Use demo mailbox
              </button>
            )}
            <p className="pt-1 text-[10px] leading-snug text-slate-500 dark:text-slate-400">
              You can add multiple Google and Microsoft accounts. Each provider uses one shared
              OAuth client; the credential form opens before the provider chooser. Other providers
              use a password or app password over SSL/TLS.
            </p>
          </div>
        )}
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-2" aria-label="Folders">
        <div className="mb-1 flex items-center justify-between px-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Folders
          </span>
          <div className="flex items-center gap-1">
            <button
              className="rounded px-1 text-[13px] font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="New folder"
              title="New folder"
              onClick={() => openFolderDialog({ mode: 'create', initialName: '' })}
            >
              +
            </button>
            <button
              className="rounded px-1 text-[11px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => void syncNow()}
              title="Sync now"
            >
              Sync
            </button>
          </div>
        </div>
        {folderRows.map(({ folder, depth, hasChildren }) => (
          <div key={folder.path}>
            <div className="group flex items-center" style={{ paddingLeft: depth * 12 }}>
              {hasChildren ? (
                <button
                  className="w-4 shrink-0 rounded text-center text-[10px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label={`${collapsedFolders.has(folder.path) ? 'Expand' : 'Collapse'} ${folder.name}`}
                  aria-expanded={!collapsedFolders.has(folder.path)}
                  onClick={() =>
                    setCollapsedFolders((current) => {
                      const next = new Set(current)
                      if (next.has(folder.path)) next.delete(folder.path)
                      else next.add(folder.path)
                      return next
                    })
                  }
                >
                  {collapsedFolders.has(folder.path) ? '▸' : '▾'}
                </button>
              ) : (
                <span className="w-4 shrink-0" />
              )}
              <button
                onClick={() => {
                  setFolderMenu(null)
                  if (currentAccount) {
                    void selectTarget({
                      kind: 'mail',
                      accountId: currentAccount.id,
                      folderPath: folder.path,
                      name: folder.name
                    })
                  }
                }}
                className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] ${
                  isActive('mail', folder.path)
                    ? 'bg-blue-50 font-medium text-blue-900 dark:bg-blue-950/50 dark:text-blue-100'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="w-4 text-center text-[11px] text-slate-500 dark:text-slate-400">
                  {folder.specialUse === 'inbox'
                    ? '▣'
                    : folder.specialUse === 'sent'
                      ? '↗'
                      : folder.specialUse === 'drafts'
                        ? '✎'
                        : folder.specialUse === 'junk'
                          ? '⊘'
                          : folder.specialUse === 'trash'
                            ? '🗑'
                            : folder.specialUse === 'archive'
                              ? '▤'
                              : '▢'}
                </span>
                <span className="flex-1 truncate" title={folder.path}>{SPECIAL_LABEL[folder.specialUse] || folder.name}</span>
                {folder.unread && folder.specialUse !== 'junk' ? (
                  <span className="rounded-full bg-blue-700 px-1.5 text-[10px] font-semibold text-white">
                    {folder.unread}
                  </span>
                ) : null}
              </button>
              <button
                className="mr-1 rounded px-1 text-[13px] text-slate-400 opacity-60 hover:bg-slate-100 hover:text-slate-700 hover:opacity-100 focus:opacity-100 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                aria-label={`Folder actions for ${folder.name}`}
                aria-expanded={folderMenu === folder.path}
                title="Folder actions"
                onClick={() => setFolderMenu((current) => (current === folder.path ? null : folder.path))}
              >
                ⋯
              </button>
            </div>
            {folderMenu === folder.path && (
              <div className="mb-1 ml-6 flex flex-wrap gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] dark:border-slate-700 dark:bg-slate-800">
                <button
                  className="rounded px-1.5 py-0.5 hover:bg-slate-200 dark:hover:bg-slate-700"
                  onClick={() => {
                    setCollapsedFolders((current) => {
                      const next = new Set(current)
                      next.delete(folder.path)
                      return next
                    })
                    openFolderDialog({ mode: 'create', parentPath: folder.path, initialName: '' })
                    setFolderMenu(null)
                  }}
                >
                  New subfolder
                </button>
                {folder.specialUse === 'none' && (
                  <button
                    className="rounded px-1.5 py-0.5 hover:bg-slate-200 dark:hover:bg-slate-700"
                    onClick={() => {
                      openFolderDialog({
                        mode: 'rename',
                        path: folder.path,
                        initialName: folder.name
                      })
                      setFolderMenu(null)
                    }}
                  >
                    Rename
                  </button>
                )}
                {folder.specialUse === 'none' && (
                  <button
                    className="rounded px-1.5 py-0.5 text-red-800 hover:bg-red-50 dark:text-red-200 dark:hover:bg-red-950"
                    onClick={() => {
                      setFolderMenu(null)
                      void deleteFolder(folder.path, folder.name)
                    }}
                  >
                    Delete folder
                  </button>
                )}
              </div>
            )}
          </div>
        ))}

        <div className="mt-3 flex items-center justify-between px-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Smart views
          </span>
          <button
            className="rounded px-1 text-[11px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={() => void setView('subscriptions')}
          >
            Manage
          </button>
        </div>
        <button
          onClick={() => void setView('subscriptions')}
          className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] ${
            target?.kind === 'virtual' && target.view === 'subscriptions'
              ? 'bg-blue-50 font-medium text-blue-900 dark:bg-blue-950/50 dark:text-blue-100'
              : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
          }`}
        >
          <span className="w-4 text-center text-[11px]">✉</span>
          <span className="flex-1 truncate">Subscriptions</span>
        </button>
        <button
          onClick={() => void setView('promotions')}
          className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] ${
            target?.kind === 'virtual' && target.view === 'promotions'
              ? 'bg-blue-50 font-medium text-blue-900 dark:bg-blue-950/50 dark:text-blue-100'
              : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
          }`}
        >
          <span className="w-4 text-center text-[11px]">%</span>
          <span className="flex-1 truncate">Promotions</span>
        </button>

        {tags.length > 0 && (
          <>
            <div className="mt-3 px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Tags
            </div>
            {tags.map((entry) => (
              <button
                key={entry.tag}
                onClick={() => void setTagFilter(entry.tag)}
                className="mb-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px] hover:bg-slate-50 dark:hover:bg-slate-800/60"
                title={`Show all mail tagged “${entry.tag}”`}
              >
                <span className="w-4 text-center text-[10px] text-blue-600">◆</span>
                <span className="flex-1 truncate">{entry.tag}</span>
                <span className="text-[10px] text-slate-500">{entry.count}</span>
              </button>
            ))}
          </>
        )}

        {archives.length > 0 && (
          <>
            <div className="mt-3 px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Archives
            </div>
            {archives.map((archive) => (
              <div key={archive.id}>
                <div className="group flex items-center">
                  <button
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    onClick={() => setOpenArchive((v) => (v === archive.id ? null : archive.id))}
                    aria-expanded={openArchive === archive.id}
                  >
                    <span className="w-4 text-center text-[11px]">{openArchive === archive.id ? '▾' : '▸'}</span>
                    <span className="min-w-0 flex-1 truncate" title={archive.sourcePath}>
                      {archive.name}
                    </span>
                    <span
                      className={`text-[10px] ${archive.mode === 'attach' && !archive.available ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500'}`}
                    >
                      {archive.mode === 'attach'
                        ? archive.available
                          ? 'linked'
                          : 'file missing'
                        : 'imported'}
                    </span>
                  </button>
                  {archive.mode === 'attach' && !archive.available && (
                    <button
                      className="mr-1 rounded border border-amber-300 px-1.5 py-0.5 text-[10px] text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-100 dark:hover:bg-amber-950"
                      aria-label={`Locate the PST file for ${archive.name}`}
                      onClick={() => void locateArchive(archive)}
                    >
                      Locate…
                    </button>
                  )}
                  <button
                    className="mr-1 rounded px-1.5 py-1 text-[11px] text-slate-400 opacity-60 hover:bg-red-50 hover:text-red-700 hover:opacity-100 focus:opacity-100 dark:hover:bg-red-950 dark:hover:text-red-300"
                    aria-label={
                      archive.mode === 'attach'
                        ? `Detach archive ${archive.name}`
                        : `Remove archive ${archive.name}`
                    }
                    title={
                      archive.mode === 'attach'
                        ? 'Detach this linked PST (the file is not deleted)'
                        : 'Remove this imported archive and its stored attachments'
                    }
                    onClick={() => requestRemoveArchive(archive)}
                  >
                    ✕
                  </button>
                </div>
                {openArchive === archive.id && (
                  <div className="ml-4">
                    {(archiveFolders[archive.id] ?? []).map((folder) => (
                      <button
                        key={folder.path}
                        onClick={() =>
                          void selectTarget({
                            kind: 'archive',
                            archiveId: archive.id,
                            folderPath: folder.path,
                            name: folder.name
                          })
                        }
                        className={`mb-0.5 flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[12px] ${
                          target?.kind === 'archive' &&
                          target.archiveId === archive.id &&
                          target.folderPath === folder.path
                            ? 'bg-blue-50 font-medium text-blue-900 dark:bg-blue-950/50 dark:text-blue-100'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <span className="flex-1 truncate">{folder.name}</span>
                        <span className="text-[10px] text-slate-500">{folder.messageCount}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </nav>

      <div className="border-t border-slate-200 p-2 text-[12px] dark:border-slate-800">
        {queueCount > 0 && (
          <button
            className="mb-1 w-full rounded bg-amber-50 px-2 py-1 text-left text-[11px] text-amber-900 hover:bg-amber-100 dark:bg-amber-950 dark:text-amber-100 dark:hover:bg-amber-900"
            onClick={() => setShowQueue(true)}
          >
            Offline queue: {queueCount} — review
          </button>
        )}
        {syncProgress && (
          <div className="mb-1 truncate px-2 text-[10px] text-slate-500 dark:text-slate-400">
            Syncing {syncProgress.folder} ({syncProgress.done}/{syncProgress.total})
          </div>
        )}
        <div className="flex gap-1">
          <button className="flex-1 rounded px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => void pickPst()}>
            Import PST…
          </button>
          <button
            className="rounded px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={() => void invoke('app:openHelp', {})}
            title="Help (F1)"
            aria-label="Open Help"
          >
            ?
          </button>
          <button className="rounded px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => void setView('settings')} title="Settings">
            ⚙
          </button>
          <button className="rounded px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => void setView('about')} title="About">
            i
          </button>
        </div>
      </div>
      {showQueue && <QueueModal onClose={() => setShowQueue(false)} />}
      {oauthProvider && (
        <OAuthAccountModal
          key={oauthProvider}
          provider={oauthProvider}
          onClose={() => setOauthProvider(null)}
          onConnect={startOAuth}
        />
      )}
    </aside>
  )
}
