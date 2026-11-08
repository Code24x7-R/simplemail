import { useEffect } from 'react'
import { useStore } from '../store'

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)
  useEffect(() => undefined, [toasts])
  if (!toasts.length) return null
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-96 flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={`pointer-events-auto rounded-lg border p-3 shadow-lg ${
            toast.kind === 'error'
              ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100'
              : toast.kind === 'success'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100'
                : 'border-slate-300 bg-white text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'
          }`}
        >
          <div className="flex items-start gap-2">
            <p className="flex-1 text-sm">{toast.message}</p>
            {toast.action && (
              <button
                className="rounded px-2 py-0.5 text-xs font-semibold underline hover:no-underline"
                onClick={() => {
                  toast.action?.()
                  dismiss(toast.id)
                }}
              >
                {toast.actionLabel ?? 'Action'}
              </button>
            )}
            <button
              aria-label="Dismiss"
              className="rounded px-1 text-xs opacity-60 hover:opacity-100"
              onClick={() => dismiss(toast.id)}
            >
              ✕
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
