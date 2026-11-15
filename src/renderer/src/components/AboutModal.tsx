import { useStore } from '../store'
import { invoke } from '../lib/api'

export function AboutModal() {
  const info = useStore((s) => s.info)
  const setView = useStore((s) => s.setView)
  const downloadUpdate = useStore((s) => s.downloadUpdate)
  const checkForUpdates = useStore((s) => s.checkForUpdates)
  const installUpdate = useStore((s) => s.installUpdate)
  const status = info?.updateStatus

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6" role="dialog" aria-modal="true" aria-label="About SimpleMail">
      <div className="w-[min(560px,94vw)] rounded-xl bg-white p-5 shadow-2xl dark:bg-slate-900">
        <div className="mb-3 flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold">SimpleMail</h2>
            <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
              Version {info?.version} · {info?.edition === 'installed' ? 'Installed edition' : 'Development edition'}
            </p>
          </div>
          <button className="rounded px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => void setView('mail')} aria-label="Close">
            ✕
          </button>
        </div>

        <p className="mb-3 text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-200">
          A calm, local-first Windows email client. Mail stays on this device except for your mail provider and any
          endpoint you explicitly configure. No telemetry or analytics.
        </p>

        <dl className="mb-3 grid grid-cols-[130px_1fr] gap-y-1 text-[11.5px]">
          <dt className="text-slate-500">Profile folder</dt>
          <dd className="break-all">{info?.dataDir}</dd>
          <dt className="text-slate-500">Token protection</dt>
          <dd>{info?.vaultAvailable ? 'Windows DPAPI (safeStorage)' : 'Unavailable — session-only tokens'}</dd>
          <dt className="text-slate-500">Cache encryption</dt>
          <dd>Not encrypted at rest (disclosed)</dd>
          <dt className="text-slate-500">Network</dt>
          <dd>Mail provider OAuth/IMAP/SMTP · update source · assistant endpoint · remote images only when allowed</dd>
          <dt className="text-slate-500">Updates</dt>
          <dd>
            {status?.state ?? 'unknown'}
            {status?.version ? ` · ${status.version}` : ''}
            {typeof status?.percent === 'number' ? ` · ${status.percent}%` : ''}
            {status?.message ? ` · ${status.message}` : ''}
          </dd>
        </dl>

        <div className="mb-4 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[10.5px] leading-relaxed text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
          Builds are unsigned, so Windows SmartScreen and security prompts may appear. SimpleMail never publishes,
          registers, or sends anything on its own.
        </div>

        <div className="flex flex-wrap gap-2">
          <button className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void invoke('app:openInstallFolder', {})}>
            Open installation folder
          </button>
          <button className="rounded border px-2 py-1 text-[11.5px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" onClick={() => void checkForUpdates()}>
            Check for updates
          </button>
          {status?.state === 'available' && (
            <button className="rounded bg-blue-700 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-blue-800" onClick={() => void downloadUpdate()}>
              Download update
            </button>
          )}
          {status?.state === 'ready' && (
            <button className="rounded bg-blue-700 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-blue-800" onClick={() => void installUpdate()}>
              Restart and install
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
