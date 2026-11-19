import { useEffect, useState } from 'react'
import { EVENT_CHANNELS } from '@shared/api'
import { useStore } from './store'
import { Sidebar } from './components/Sidebar'
import { MessageList } from './components/MessageList'
import { ReadingPane } from './components/ReadingPane'
import { SubscriptionsView } from './components/SubscriptionsView'
import { PromotionsView } from './components/PromotionsView'
import { ComposeModal } from './components/ComposeModal'
import { MovePicker } from './components/MovePicker'
import { SettingsModal } from './components/SettingsModal'
import { AboutModal } from './components/AboutModal'
import { ImportPstModal } from './components/ImportPstModal'
import { FolderEditorModal } from './components/FolderEditorModal'
import { RemoveArchiveModal } from './components/RemoveArchiveModal'
import { ImapAccountModal } from './components/ImapAccountModal'
import { Toasts } from './components/Toasts'

export default function App() {
  const ready = useStore((s) => s.ready)
  const view = useStore((s) => s.view)
  const settings = useStore((s) => s.settings)
  const needsReauth = useStore((s) => s.needsReauth)
  const accounts = useStore((s) => s.accounts)
  const init = useStore((s) => s.init)
  const handleEvent = useStore((s) => s.handleEvent)
  const [systemDark, setSystemDark] = useState(
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
  )

  const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!media) return
    const onChange = (event: MediaQueryListEvent): void => setSystemDark(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    const subscriptions = EVENT_CHANNELS.map((channel) =>
      window.simplemail.on(channel, (payload) => handleEvent(channel, payload))
    )
    return () => subscriptions.forEach((off) => off())
  }, [handleEvent])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'F1') {
        event.preventDefault()
        void window.simplemail.invoke('app:openHelp', {})
        return
      }
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      const state = useStore.getState()
      const canSelect = !state.search.trim() && state.target?.kind === 'mail'
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && canSelect) {
        event.preventDefault()
        state.selectAllLoaded()
        return
      }
      const index = state.messages.findIndex((m) => m.uid === state.selectedUid)
      const openAt = (next: number): void => {
        const message = state.messages[next]
        if (message) void state.openMessage(message.uid, message.folderPath)
      }
      switch (event.key) {
        case 'j':
        case 'ArrowDown':
          event.preventDefault()
          openAt(Math.min(state.messages.length - 1, index + 1))
          break
        case 'k':
        case 'ArrowUp':
          event.preventDefault()
          openAt(Math.max(0, index <= 0 ? 0 : index - 1))
          break
        case 'c':
          state.openCompose()
          break
        case 'r':
          state.openCompose({ mode: 'reply' })
          break
        case 'a':
          state.openCompose({ mode: 'replyAll' })
          break
        case 's':
          if (canSelect) void state.toggleStar()
          break
        case 'e':
          void state.action('archive')
          break
        case 'Delete':
          void state.action('delete')
          break
        case 'm':
          void state.openMove()
          break
        case 'x':
          if (canSelect && state.selectedUid != null) {
            const current = [...state.messages, ...state.threadMembers].find(
              (message) => message.uid === state.selectedUid
            )
            state.toggleSelected(state.selectedUid, current?.folderPath)
          }
          break
        case 'u':
          if (canSelect) void state.toggleRead()
          break
        case '/': {
          event.preventDefault()
          const input = document.querySelector<HTMLInputElement>('[aria-label="Search mail"]')
          input?.focus()
          break
        }
        case 'Escape':
          if (state.folderDialog) state.closeFolderDialog()
          else if (state.archiveToRemove) state.cancelRemoveArchive()
          else if (state.compose) state.closeCompose()
          else if (state.move) state.closeMove()
          else if (state.bulkSelecting) state.clearSelection()
          else if (state.view !== 'mail') void state.setView('mail')
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!ready) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500">Starting SimpleMail…</div>
    )
  }

  const reauthAccount = accounts.find((account) => needsReauth[account.id])

  return (
    <div className="flex h-full flex-col">
      {reauthAccount && (
        <div className="flex items-center justify-between bg-amber-100 px-4 py-1.5 text-[12px] text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <span>{reauthAccount.email} needs you to sign in again.</span>
          <button
            className="rounded border border-amber-400 px-2 py-0.5 text-[11px] font-medium hover:bg-amber-200 dark:border-amber-800 dark:hover:bg-amber-900"
            onClick={() => void useStore.getState().reauth(reauthAccount.id)}
          >
            Re-sign in
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {view === 'subscriptions' ? (
          <SubscriptionsView />
        ) : view === 'promotions' ? (
          <PromotionsView />
        ) : (
          <>
            <MessageList />
            <ReadingPane dark={dark} />
          </>
        )}
      </div>
      {accounts.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="pointer-events-auto max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <h1 className="mb-1 text-lg font-semibold">Welcome to SimpleMail</h1>
            <p className="mb-3 text-[12.5px] text-slate-600 dark:text-slate-300">
              Connect one or more Google/Microsoft accounts or add any standard IMAP/SMTP mailbox from the sidebar, or try the built-in demo mailbox. Remote content
              stays blocked and no telemetry is collected.
            </p>
            <p className="text-[11px] text-slate-500">
              OAuth client IDs are configured in Settings → Accounts. IMAP/SMTP accounts use a password or app password. See docs/provider-setup.md.
            </p>
          </div>
        </div>
      )}
      {view === 'settings' && <SettingsModal />}
      {view === 'about' && <AboutModal />}
      <ComposeModal />
      <MovePicker />
      <ImportPstModal />
      <FolderEditorModal />
      <RemoveArchiveModal />
      <ImapAccountModal />
      <Toasts />
    </div>
  )
}
