import { useEffect, useState } from 'react'
import { useStore } from '../store'

export function ImportPstModal() {
  const state = useStore((s) => s.importState)
  const startImport = useStore((s) => s.startImport)
  const cancelImport = useStore((s) => s.cancelImport)
  const archives = useStore((s) => s.archives)
  const requestRemoveArchive = useStore((s) => s.requestRemoveArchive)
  const locateArchive = useStore((s) => s.locateArchive)
  const close = useStore((s) => s.dismissToast)
  void close
  const importableFolders = (state.scan?.folders ?? []).filter(
    (folder) => folder.mailFolder !== false && folder.mailCount > 0
  )
  const hasInbox = (state.scan?.folders ?? []).some((folder) => /(^|\/)inbox$/i.test(folder.path))
  const [selectedFolders, setSelectedFolders] = useState<string[]>([])

  useEffect(() => {
    setSelectedFolders(
      (state.scan?.folders ?? [])
        .filter((folder) => folder.mailFolder !== false && folder.mailCount > 0 && !folder.excludeByDefault)
        .map((folder) => folder.path)
    )
  }, [state.scan])

  if (!state.path && !state.archiveId) return null

  const progress = state.progress
  const folderPercent =
    progress && progress.foldersTotal > 0 ? (progress.foldersDone / progress.foldersTotal) * 100 : 0
  const messagePercent =
    progress && progress.messagesTotal && progress.messagesTotal > 0
      ? ((progress.messagesImported + progress.duplicates + progress.failed) / progress.messagesTotal) * 100
      : 0
  const percent = Math.min(100, Math.round(Math.max(folderPercent, messagePercent)))

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6" role="dialog" aria-modal="true" aria-label="Outlook archive">
      <div className="flex max-h-[90vh] w-[min(720px,94vw)] flex-col rounded-xl bg-white shadow-2xl dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold">Outlook data file (.pst)</h2>
          <button
            className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close"
            onClick={() => {
              useStore.setState({ importState: { path: null, starting: false, scan: null, archiveId: null, progress: null, error: null } })
            }}
          >
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12.5px]">
          <p className="mb-2 break-all text-[11px] text-slate-500">{state.path}</p>
          {state.error && (
            <div className="mb-3 rounded border border-red-300 bg-red-50 px-3 py-2 text-[11.5px] text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
              {state.error}
            </div>
          )}

          {!state.scan && !state.error && !progress && !state.starting && (
            <p className="py-6 text-center text-slate-500">Scanning the archive…</p>
          )}

          {state.starting && (
            <div className="mb-3 rounded border border-blue-200 bg-blue-50 px-3 py-2 text-[11.5px] text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100">
              <strong>Opening the archive and reading its folder list…</strong>
              <p className="mt-0.5 text-[10.5px]">
                Large PST files can take up to a minute here, especially on the first read. Progress appears after the
                first folder page is imported. You can keep this window open.
              </p>
            </div>
          )}

          {state.scan && !progress && !state.starting && (
            <>
              <dl className="mb-3 grid grid-cols-[160px_1fr] gap-y-1">
                <dt className="text-slate-500">Format</dt>
                <dd>{state.scan.format}</dd>
                <dt className="text-slate-500">Items</dt>
                <dd>
                  {state.scan.totalMessages} total · {state.scan.mailMessages} mail (only mail is imported)
                </dd>
                <dt className="text-slate-500">Size</dt>
                <dd>{Math.round(state.scan.totalBytes / 1024 / 1024)} MB</dd>
                <dt className="text-slate-500">Estimated time</dt>
                <dd>~{state.scan.estimatedSeconds}s</dd>
                <dt className="text-slate-500">Skipped item classes</dt>
                <dd>
                  {Object.keys(state.scan.skippedClasses).length
                    ? Object.entries(state.scan.skippedClasses)
                        .map(([name, count]) => `${name} (${count})`)
                        .join(', ')
                    : 'none'}
                </dd>
              </dl>
              {state.scan.format === 'ansi' && (
                <div className="mb-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
                  <strong>ANSI Outlook data file detected.</strong> SimpleMail's normal PST path is
                  Unicode; ANSI imports are accepted but less exercised. Check the imported message
                  count and attachments before removing the original file.
                </div>
              )}
              {state.scan.skippedFolders && state.scan.skippedFolders.length > 0 && (
                <div className="mb-3 rounded border border-slate-300 bg-slate-50 px-3 py-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
                  <strong>
                    {state.scan.skippedFolders.length} Outlook search/internal folder(s) skipped.
                  </strong>{' '}
                  They contain no mail; this is normal for Outlook data files.
                  <ul className="mt-1 list-disc pl-4">
                    {state.scan.skippedFolders.slice(0, 5).map((folder, index) => (
                      <li key={index}>{folder}</li>
                    ))}
                    {state.scan.skippedFolders.length > 5 && (
                      <li>…and {state.scan.skippedFolders.length - 5} more</li>
                    )}
                  </ul>
                </div>
              )}
              {state.scan.warnings && state.scan.warnings.length > 0 && (
                <div className="mb-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
                  <strong>
                    Some parts of this file could not be read ({state.scan.warnings.length}).
                  </strong>{' '}
                  The readable items can still be imported. Repairing the file with Outlook's ScanPST tool may recover
                  the rest.
                  <ul className="mt-1 list-disc pl-4">
                    {state.scan.warnings.slice(0, 5).map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                    {state.scan.warnings.length > 5 && (
                      <li>…and {state.scan.warnings.length - 5} more</li>
                    )}
                  </ul>
                </div>
              )}
              {!hasInbox && (
                <div className="mb-3 rounded border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100">
                  No folder named “Inbox” was found in this PST. The file contains only the folders
                  listed below; folder names may be localized.
                </div>
              )}
              <div className="mb-2 flex items-center justify-between text-[10.5px] text-slate-500">
                <span>
                  Choose folders to import ({selectedFolders.length}/{importableFolders.length} selected)
                </span>
                <span className="flex gap-2">
                  <button
                    className="underline hover:no-underline"
                    onClick={() => setSelectedFolders(importableFolders.map((folder) => folder.path))}
                  >
                    Select all
                  </button>
                  <button className="underline hover:no-underline" onClick={() => setSelectedFolders([])}>
                    Select none
                  </button>
                </span>
              </div>
              <div className="mb-3 max-h-40 overflow-y-auto rounded border border-slate-200 dark:border-slate-700">
                {state.scan.folders.map((folder) => (
                  <label
                    key={folder.path}
                    className="flex items-center justify-between gap-2 border-b border-slate-100 px-2 py-1 text-[11.5px] last:border-0 dark:border-slate-800"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <input
                        type="checkbox"
                        disabled={folder.mailFolder === false || folder.mailCount === 0}
                        checked={selectedFolders.includes(folder.path)}
                        onChange={(event) =>
                          setSelectedFolders((current) =>
                            event.target.checked
                              ? [...current, folder.path]
                              : current.filter((path) => path !== folder.path)
                          )
                        }
                      />
                      <span className="truncate">{folder.path}</span>
                      {folder.excludeByDefault && (
                        <span className="shrink-0 text-[9.5px] text-amber-600 dark:text-amber-400">
                          excluded by default
                        </span>
                      )}
                    </span>
                    <span className="text-slate-500">{folder.mailCount}</span>
                  </label>
                ))}
              </div>
              <p className="mb-3 text-[10.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                Trash/Deleted Items and Sync Issues are unticked by default. Folders with 0 contain no importable
                mail items.
              </p>
              <div className="flex gap-2">
                <button
                  className="rounded bg-blue-700 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                  disabled={!selectedFolders.length}
                  onClick={() => void startImport('import', selectedFolders)}
                >
                  Import selected folders
                </button>
                <button className="rounded border px-3 py-1.5 text-[12px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void startImport('attach')}>
                  Attach read-only
                </button>
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                Import copies mail into a local archive that survives cache clearing. Attach reads the PST in place;
                the file must stay where it is. The original file is never modified.
              </p>
            </>
          )}

          {progress && (
            <>
              <div className="mb-2 flex items-center justify-between text-[10.5px] text-slate-500">
                <span>{percent >= 100 ? 'Import finished' : 'Importing…'}</span>
                <span className="max-w-[60%] truncate">{progress.currentFolder}</span>
              </div>
              <div className="mb-2 h-2 overflow-hidden rounded bg-slate-200 dark:bg-slate-800">
                <div className="h-full bg-blue-700 transition-all" style={{ width: `${percent}%` }} />
              </div>
              <dl className="mb-3 grid grid-cols-2 gap-y-1 text-[11.5px]">
                <dt>Folders</dt>
                <dd>
                  {progress.foldersDone}/{progress.foldersTotal}
                </dd>
                <dt>Imported</dt>
                <dd>{progress.messagesImported}</dd>
                <dt>Duplicates skipped</dt>
                <dd>{progress.duplicates}</dd>
                <dt>Unsupported items skipped</dt>
                <dd>{progress.messagesSkipped}</dd>
                <dt>Failed</dt>
                <dd>{progress.failed}</dd>
                <dt>Content processed</dt>
                <dd>{Math.round(progress.bytes / 1024 / 1024)} MB</dd>
              </dl>
              {percent < 100 && (
                <button className="rounded border border-red-300 px-3 py-1.5 text-[12px] text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950" onClick={() => void cancelImport()}>
                  Cancel import
                </button>
              )}
              <p className="mt-2 text-[10.5px] text-slate-500">Cancelling is safe; resuming continues where it stopped without duplicates.</p>
            </>
          )}

          {archives.length > 0 && (
            <div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-800">
              <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Existing archives</h3>
              {archives.map((archive) => (
                <div key={archive.id} className="flex items-center justify-between py-0.5 text-[11.5px]">
                  <span className="truncate">
                    {archive.name} · {archive.mode} · {archive.mailMessages} mail
                    {archive.complete ? '' : ' · incomplete'}
                  </span>
                  <span className="flex gap-1">
                    {archive.mode === 'attach' && !archive.available && (
                      <button
                        className="rounded border border-amber-300 px-2 py-0.5 text-[10.5px] text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-100 dark:hover:bg-amber-950"
                        onClick={() => void locateArchive(archive)}
                      >
                        Locate…
                      </button>
                    )}
                    <button
                      className="rounded border border-red-300 px-2 py-0.5 text-[10.5px] text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-200 dark:hover:bg-red-950"
                      onClick={() => requestRemoveArchive(archive)}
                    >
                      {archive.mode === 'attach' ? 'Detach' : 'Remove'}
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
