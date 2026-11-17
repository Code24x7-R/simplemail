import { create } from 'zustand'
import type {
  Account,
  MessageFlags,
  AppSettings,
  Category,
  Folder,
  FolderSuggestion,
  MessageDetail,
  MessageSummary,
  RemoteAttachmentRef
} from '@shared/types'
import type { EventChannel } from '@shared/api'
import { invoke, errorMessage } from './lib/api'
import { mergeSettings } from '@shared/settings'
import { folderLeaf, isPathInside } from '@shared/mail/folders'
import { dedupeAddresses, parseAddressList } from '@shared/mail/addresses'
import { partitionAttachments } from '@shared/mail/attachments'
import { normalizeTag } from '@shared/mail/tags'

export interface AppInfo {
  version: string
  edition: string
  dataDir: string
  vaultAvailable: boolean
  demo: boolean
  platform: string
  blockedRequests: number
  settings: AppSettings
  llmKeySet: boolean
  oauthSecretsSet: { google: boolean; microsoft: boolean }
  updateStatus: { state: string; version?: string; percent?: number; message?: string }
}

export interface ArchiveInfo {
  id: string
  name: string
  sourcePath: string
  mode: 'import' | 'attach'
  pstFormat: string
  totalMessages: number
  mailMessages: number
  skipped: Record<string, number>
  createdAt: number
  complete: boolean
  available: boolean
}

export interface SubscriptionRow {
  name: string
  address: string
  count: number
  lastDate: number
  unread: number
  unreadShare: number
  approxPerMonth: number
  unsubscribeAvailable: boolean
  oneClick: boolean
  hasMailto?: boolean
  hasHttps?: boolean
  folderPath: string
  uid: number
  /** When this sender was last asked to unsubscribe (local history). */
  requestedAt?: number
}

export type Target =
  | { kind: 'mail'; accountId: string; folderPath: string; name: string }
  | { kind: 'archive'; archiveId: string; folderPath: string; name: string }
  | { kind: 'virtual'; view: 'subscriptions' | 'promotions' }

export type SearchScope = 'this-account' | 'this-archive' | 'all-archives' | 'everything'
export type ListFilter = 'all' | 'unread' | 'starred' | 'attachments'
export type ListSort = 'newest' | 'oldest' | 'sender' | 'subject'

interface MessageCacheEntry {
  messages: MessageSummary[]
  total: number
  updatedAt: number
}

const MESSAGE_CACHE_LIMIT = 24

function messageCacheKey(target: Target | null, filter: ListFilter, sort: ListSort): string | null {
  if (!target || target.kind === 'virtual') return null
  if (target.kind === 'mail') {
    return `mail\u0000${target.accountId}\u0000${target.folderPath}\u0000${filter}\u0000${sort}`
  }
  return `archive\u0000${target.archiveId}\u0000${target.folderPath}\u0000all\u0000newest`
}

function rememberMessages(
  cache: Record<string, MessageCacheEntry>,
  key: string,
  entry: MessageCacheEntry
): Record<string, MessageCacheEntry> {
  const next = { ...cache, [key]: entry }
  const keys = Object.keys(next)
  if (keys.length <= MESSAGE_CACHE_LIMIT) return next
  keys
    .sort((a, b) => next[a].updatedAt - next[b].updatedAt)
    .slice(0, keys.length - MESSAGE_CACHE_LIMIT)
    .forEach((oldKey) => delete next[oldKey])
  return next
}

function searchParams(
  target: Target | null,
  scope: SearchScope,
  query: string,
  fallbackAccountId: string | null
): {
  accountId?: string
  archiveId?: string
  query: string
  scope: SearchScope
  limit: number
} {
  const accountId =
    scope === 'this-account'
      ? target?.kind === 'mail'
        ? target.accountId
        : (fallbackAccountId ?? undefined)
      : undefined
  const archiveId =
    scope === 'this-archive' && target?.kind === 'archive' ? target.archiveId : undefined
  return { accountId, archiveId, query, scope, limit: 200 }
}

export interface ToastOptions {
  /**
   * Stable identity for a *condition* toast (auth needed, sync failed). A later
   * toast with the same key replaces it instead of stacking a duplicate.
   */
  key?: string
  /** Keep the toast until it is resolved or dismissed by the user. */
  sticky?: boolean
  durationMs?: number
}

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'success'
  message: string
  actionLabel?: string
  action?: () => void
  key?: string
  sticky?: boolean
}

export interface ComposeDraft {
  /** Account that owns this compose window and its local draft. */
  accountId: string
  /** Identifies this compose session so late saves cannot touch a newer window. */
  sessionId?: string
  /** True when there are changes not yet written to the server draft. */
  dirty?: boolean
  mode: 'new' | 'reply' | 'replyAll' | 'forward'
  to: string
  cc: string
  subject: string
  text: string
  inReplyTo?: string
  references?: string[]
  attachments: string[]
  remoteAttachments: RemoteAttachmentRef[]
  /** Adds Disposition-Notification-To so the recipient is asked to confirm reading. */
  requestReadReceipt?: boolean
  draftUid?: number
  draftFolderPath?: string
  source?: MessageDetail
}

export interface FolderDialog {
  mode: 'create' | 'rename'
  parentPath?: string
  path?: string
  initialName: string
}

export interface ImportState {
  path: string | null
  starting: boolean
  scan: {
    format: string
    folders: Array<{ path: string; messageCount: number; mailCount: number }>
    totalMessages: number
    mailMessages: number
    skippedClasses: Record<string, number>
    totalBytes: number
    estimatedSeconds: number
    warnings?: string[]
    skippedFolders?: string[]
  } | null
  archiveId: string | null
  progress: {
    foldersDone: number
    foldersTotal: number
    messagesTotal?: number
    messagesImported: number
    messagesSkipped: number
    duplicates: number
    failed: number
    bytes: number
    currentFolder?: string
  } | null
  error: string | null
}

interface State {
  ready: boolean
  info: AppInfo | null
  settings: AppSettings
  llmKeySet: boolean
  oauthSecretsSet: { google: boolean; microsoft: boolean }
  accounts: Account[]
  accountId: string | null
  folders: Folder[]
  /** Last known folder tree per account, used to avoid a blank/flash on switch. */
  foldersByAccount: Record<string, Folder[]>
  /** Bounded last-known message window per target/filter/sort. Search is never cached. */
  messageCache: Record<string, MessageCacheEntry>
  archives: ArchiveInfo[]
  target: Target | null
  messages: MessageSummary[]
  total: number
  selectedUid: number | null
  selectedUids: number[]
  selectionAnchor: number | null
  /** True when selection came from checkboxes/modifiers (show bulk UI, never auto-open). */
  bulkSelecting: boolean
  detail: MessageDetail | null
  loadingMessages: boolean
  /** True while an older page is being appended by loadMoreMessages(). */
  loadingMoreMessages: boolean
  loadingDetail: boolean
  search: string
  searchScope: SearchScope
  listFilter: ListFilter
  listSort: ListSort
  searching: boolean
  view: 'mail' | 'subscriptions' | 'promotions' | 'settings' | 'about'
  folderDialog: FolderDialog | null
  imapDialog: { mode: 'add' } | { mode: 'reauth'; accountId: string } | null
  /** Most recently used move destinations for the current account. */
  mruFolders: string[]
  subscriptions: SubscriptionRow[]
  /** Tag names for the current account with cached-message counts. */
  tags: Array<{ tag: string; count: number }>
  promotionMessages: MessageSummary[]
  promotionTotal: number
  promotionsLoading: boolean
  queueCount: number
  syncProgress: { folder: string; done: number; total: number } | null
  toasts: Toast[]
  compose: ComposeDraft | null
  draftSaving: boolean
  draftSyncError: string | null
  move: { from: string; uids: number[]; suggestions: FolderSuggestion[] } | null
  importState: ImportState
  llmBusy: boolean
  llmOutput: string
  llmKind: string | null
  needsReauth: Record<string, boolean>
  lastMoveId: number | null
  expandedArchiveId: string | null
  archiveToRemove: ArchiveInfo | null

  init(): Promise<void>
  refreshAll(): Promise<void>
  selectAccount(id: string): Promise<void>
  setFolders(folders: Folder[]): void
  selectTarget(target: Target): Promise<void>
  openMessage(uid: number): Promise<void>
  closeMessage(): void
  toggleSelected(uid: number): void
  selectRange(uid: number): void
  selectAllLoaded(): void
  startSelection(): void
  clearSelection(): void
  reloadMessages(): Promise<void>
  loadMoreMessages(): Promise<void>
  runSearch(query: string): Promise<void>
  clearSearch(): Promise<void>
  setSearchScope(scope: SearchScope): Promise<void>
  setListFilter(filter: ListFilter): Promise<void>
  setListSort(sort: ListSort): Promise<void>
  setView(view: State['view']): Promise<void>
  openFolderDialog(dialog: FolderDialog): void
  closeFolderDialog(): void
  openImapDialog(mode: 'add' | 'reauth', accountId?: string): void
  closeImapDialog(): void
  submitFolderDialog(name: string): Promise<boolean>
  deleteFolder(path: string, name: string): Promise<void>
  recordMruFolder(path: string): void
  setSettings(
    patch: Partial<AppSettings> & {
      llmApiKey?: string
      oauthClientSecrets?: Partial<Record<'google' | 'microsoft', string>>
    }
  ): Promise<void>
  syncNow(): Promise<void>
  openCompose(draft?: Partial<ComposeDraft>): void
  closeCompose(): void
  updateCompose(patch: Partial<ComposeDraft>): void
  sendCompose(): Promise<boolean>
  sendReceipt(silent?: boolean): Promise<void>
  saveDraftToServer(silent?: boolean): Promise<void>
  editDraft(detail: MessageDetail): void
  action(
    action: 'markRead' | 'markUnread' | 'star' | 'unstar' | 'delete' | 'archive',
    uids?: number[],
    folderPath?: string
  ): Promise<void>
  toggleRead(uids?: number[]): Promise<void>
  toggleStar(uids?: number[]): Promise<void>
  markAllRead(): Promise<void>
  openMove(uids?: number[]): Promise<void>
  closeMove(): void
  performMove(to: string): Promise<void>
  undoLastMove(): Promise<void>
  allowImages(scope: 'message' | 'sender'): Promise<void>
  runLlm(kind: 'summarize' | 'suggestReply' | 'classify'): Promise<void>
  insertLlmReply(): void
  clearLlm(): void
  loadSubscriptions(): Promise<void>
  loadTags(): Promise<void>
  addTag(tag: string): Promise<void>
  removeTag(tag: string): Promise<void>
  setTagFilter(tag: string | null): Promise<void>
  loadPromotions(): Promise<void>
  unsubscribe(row: SubscriptionRow, method: 'oneClick' | 'mailto' | 'browser'): Promise<void>
  reportJunk(uids?: number[]): Promise<void>
  emptyTrash(): Promise<void>
  pickPst(): Promise<void>
  scanPst(path: string): Promise<void>
  startImport(mode: 'import' | 'attach', folders?: string[]): Promise<void>
  cancelImport(): Promise<void>
  locateArchive(archive: ArchiveInfo): Promise<void>
  requestRemoveArchive(archive: ArchiveInfo, closeImport?: boolean): void
  cancelRemoveArchive(): void
  confirmRemoveArchive(): Promise<void>
  clearCache(): Promise<void>
  resetSortingData(): Promise<void>
  reauth(accountId: string, password?: string): Promise<void>
  removeAccount(accountId: string): Promise<void>
  toast(
    kind: Toast['kind'],
    message: string,
    actionLabel?: string,
    action?: () => void,
    options?: ToastOptions
  ): void
  dismissToast(id: number): void
  resolveToast(key: string): void
  handleEvent(channel: EventChannel, payload: any): void
  checkForUpdates(): Promise<void>
  downloadUpdate(): Promise<void>
  installUpdate(): Promise<void>
}

const emptyImport: ImportState = {
  path: null,
  starting: false,
  scan: null,
  archiveId: null,
  progress: null,
  error: null
}
let toastId = 1
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()

function clearToastTimer(id: number): void {
  const timer = toastTimers.get(id)
  if (timer) clearTimeout(timer)
  toastTimers.delete(id)
}

function scheduleToastDismiss(
  id: number,
  kind: Toast['kind'],
  action: (() => void) | undefined,
  options: ToastOptions
): void {
  clearToastTimer(id)
  if (options.sticky || action) return
  const duration = options.durationMs ?? (kind === 'error' ? 9000 : 5000)
  toastTimers.set(
    id,
    setTimeout(() => {
      toastTimers.delete(id)
      useStore.getState().dismissToast(id)
    }, duration)
  )
}
let reloadSequence = 0
const DRAFT_KEY_PREFIX = 'simplemail:draft:'

function saveDraft(accountId: string, draft: ComposeDraft | null): void {
  try {
    const key = `${DRAFT_KEY_PREFIX}${accountId}`
    if (draft) localStorage.setItem(key, JSON.stringify(draft))
    else localStorage.removeItem(key)
  } catch {
    /* storage may be unavailable */
  }
}

function loadDraft(accountId: string): ComposeDraft | null {
  try {
    const raw = localStorage.getItem(`${DRAFT_KEY_PREFIX}${accountId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ComposeDraft
    return parsed && typeof parsed.text === 'string'
      ? {
          ...parsed,
          accountId,
          attachments: parsed.attachments ?? [],
          remoteAttachments: parsed.remoteAttachments ?? []
        }
      : null
  } catch {
    return null
  }
}

/** Cheap structural comparison so sync updates do not re-render the folder tree. */
function folderSignature(folders: Folder[]): string {
  return folders
    .map((folder) =>
      [
        folder.path,
        folder.delimiter,
        folder.specialUse,
        [...folder.attributes].sort().join(','),
        folder.total ?? '',
        folder.unread ?? ''
      ].join('\u0000')
    )
    .sort()
    .join('\u0001')
}

const MRU_LIMIT = 5

function loadMru(accountId: string): string[] {
  try {
    const raw = localStorage.getItem(`simplemail:mru-folders:${accountId}`)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string').slice(0, MRU_LIMIT) : []
  } catch {
    return []
  }
}

function saveMru(accountId: string, folders: string[]): void {
  try {
    localStorage.setItem(`simplemail:mru-folders:${accountId}`, JSON.stringify(folders))
  } catch {
    /* storage unavailable */
  }
}

const DRAFT_SYNC_DEBOUNCE_MS = 1500
let draftSyncTimer: ReturnType<typeof setTimeout> | null = null
let draftSyncChain: Promise<void> = Promise.resolve()

function clearDraftSyncTimer(): void {
  if (draftSyncTimer) {
    clearTimeout(draftSyncTimer)
    draftSyncTimer = null
  }
}

function hasDraftContent(draft: ComposeDraft): boolean {
  return Boolean(
    draft.to.trim() ||
      draft.cc.trim() ||
      draft.subject.trim() ||
      draft.text.trim() ||
      draft.attachments.length ||
      draft.remoteAttachments.length
  )
}

function newComposeSessionId(): string {
  try {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export const useStore = create<State>((set, get) => ({
  ready: false,
  info: null,
  settings: mergeSettings({}),
  llmKeySet: false,
  oauthSecretsSet: { google: false, microsoft: false },
  accounts: [],
  accountId: null,
  folders: [],
  foldersByAccount: {},
  messageCache: {},
  archives: [],
  target: null,
  messages: [],
  total: 0,
  selectedUid: null,
  selectedUids: [],
  selectionAnchor: null,
  bulkSelecting: false,
  detail: null,
  loadingMessages: false,
  loadingMoreMessages: false,
  loadingDetail: false,
  search: '',
  searchScope: 'this-account',
  listFilter: 'all',
  listSort: 'newest',
  searching: false,
  folderDialog: null,
  imapDialog: null,
  mruFolders: [],
  view: 'mail',
  subscriptions: [],
  tags: [],
  promotionMessages: [],
  promotionTotal: 0,
  promotionsLoading: false,
  queueCount: 0,
  syncProgress: null,
  toasts: [],
  compose: null,
  draftSaving: false,
  draftSyncError: null,
  move: null,
  importState: { ...emptyImport },
  llmBusy: false,
  llmOutput: '',
  llmKind: null,
  needsReauth: {},
  lastMoveId: null,
  expandedArchiveId: null,
  archiveToRemove: null,

  toast(kind, message, actionLabel, action, options = {}) {
    const existing = options.key
      ? get().toasts.find((t) => t.key === options.key)
      : get().toasts.find((t) => !t.key && t.kind === kind && t.message === message && !t.sticky)
    if (existing) {
      // Replace the condition instead of stacking a second copy. The timer is
      // restarted so the updated message gets the full reading time.
      clearToastTimer(existing.id)
      set((s) => ({
        toasts: s.toasts.map((t) =>
          t.id === existing.id
            ? {
                ...t,
                kind,
                message,
                actionLabel,
                action,
                key: options.key ?? t.key,
                sticky: options.sticky ?? t.sticky
              }
            : t
        )
      }))
      scheduleToastDismiss(existing.id, kind, action, options)
      return
    }
    const id = toastId++
    set((s) => ({
      toasts: [
        ...s.toasts,
        { id, kind, message, actionLabel, action, key: options.key, sticky: options.sticky }
      ]
    }))
    scheduleToastDismiss(id, kind, action, options)
  },

  dismissToast(id) {
    clearToastTimer(id)
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },

  resolveToast(key) {
    const ids = get()
      .toasts.filter((t) => t.key === key)
      .map((t) => t.id)
    for (const id of ids) {
      clearToastTimer(id)
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }
  },

  async init() {
    try {
      const info = (await invoke('app:info', {})) as AppInfo
      const accounts = ((await invoke('accounts:list', {})) as Account[]) ?? []
      const archives = ((await invoke('archives:list', {})) as ArchiveInfo[]) ?? []
      set({
        info,
        settings: mergeSettings(info.settings),
        llmKeySet: info.llmKeySet,
        oauthSecretsSet: info.oauthSecretsSet ?? { google: false, microsoft: false },
        accounts,
        archives,
        expandedArchiveId: archives[0]?.id ?? null,
        ready: true
      })
      if (accounts.length) {
        await get().selectAccount(accounts[0].id)
      }
    } catch (err) {
      set({ ready: true })
      get().toast('error', `SimpleMail could not load: ${errorMessage(err)}`)
    }
  },

  async refreshAll() {
    const { accountId, target } = get()
    const accounts = ((await invoke('accounts:list', {})) as Account[]) ?? []
    const archives = ((await invoke('archives:list', {})) as ArchiveInfo[]) ?? []
    set({ accounts, archives })
    if (accountId) {
      const folders = ((await invoke('mail:folders', { accountId })) as Folder[]) ?? []
      if (get().accountId === accountId) get().setFolders(folders)
      await get().loadTags()
    }
    if (target) await get().reloadMessages()
  },

  setFolders(folders) {
    const accountId = get().accountId
    if (!accountId) {
      set({ folders })
      return
    }
    const cached = get().foldersByAccount[accountId]
    if (cached && folderSignature(cached) === folderSignature(folders)) {
      if (get().folders !== cached) set({ folders: cached })
      return
    }
    const current = get().folders
    if (folderSignature(current) === folderSignature(folders)) {
      set((state) => ({
        folders: current,
        foldersByAccount: { ...state.foldersByAccount, [accountId]: current }
      }))
      return
    }
    set((state) => ({
      folders,
      foldersByAccount: { ...state.foldersByAccount, [accountId]: folders }
    }))
  },

  async selectAccount(id) {
    const previous = get()
    reloadSequence += 1
    const openCompose = previous.compose
    if (openCompose && (openCompose.accountId ?? previous.accountId) !== id) {
      const owner = openCompose.accountId ?? previous.accountId
      clearDraftSyncTimer()
      if (openCompose.dirty && hasDraftContent(openCompose)) void get().saveDraftToServer(true)
      if (owner) saveDraft(owner, openCompose)
      set({ compose: null })
    }
    const cachedFolders = previous.foldersByAccount[id] ?? []
    const cachedInbox = cachedFolders.find((folder) => folder.specialUse === 'inbox') ?? cachedFolders[0]
    const initialTarget: Target | null = cachedInbox
      ? { kind: 'mail', accountId: id, folderPath: cachedInbox.path, name: cachedInbox.name }
      : null
    const initialKey = messageCacheKey(initialTarget, previous.listFilter, previous.listSort)
    const cachedMessages = initialKey ? previous.messageCache[initialKey] : undefined
    set({
      accountId: id,
      folders: cachedFolders,
      target: initialTarget,
      messages: cachedMessages?.messages ?? [],
      total: cachedMessages?.total ?? 0,
      detail: null,
      selectedUid: null,
      selectedUids: [],
      selectionAnchor: null,
      bulkSelecting: false,
      mruFolders: loadMru(id),
      syncProgress: null,
      loadingMoreMessages: false,
      view: 'mail'
    })
    try {
      let folders = previous.foldersByAccount[id] ?? []
      if (!folders.length) {
        folders = ((await invoke('mail:folders', { accountId: id })) as Folder[]) ?? []
        if (get().accountId !== id) return
        get().setFolders(folders)
      }
      const inbox = folders.find((f) => f.specialUse === 'inbox') ?? folders[0]
      if (inbox) {
        await get().selectTarget({ kind: 'mail', accountId: id, folderPath: inbox.path, name: inbox.name })
      }
      if (get().accountId !== id) return
      void get().loadTags()
      // Kick off a background sync; events refresh the list.
      void invoke('mail:sync', { accountId: id }).catch((err) =>
        get().toast('error', `Sync failed: ${errorMessage(err)}`, undefined, undefined, {
          key: `sync-error:${id}`
        })
      )
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async selectTarget(target) {
    const archiveMode =
      target.kind === 'archive'
        ? get().archives.find((archive) => archive.id === target.archiveId)?.mode
        : undefined
    const searchScope: SearchScope =
      target.kind === 'archive'
        ? archiveMode === 'attach'
          ? 'everything'
          : 'this-archive'
        : 'this-account'
    const cacheKey = messageCacheKey(target, get().listFilter, get().listSort)
    const cached = cacheKey ? get().messageCache[cacheKey] : undefined
    set({
      target,
      selectedUid: null,
      selectedUids: [],
      selectionAnchor: null,
      bulkSelecting: false,
      detail: null,
      messages: cached?.messages ?? [],
      total: cached?.total ?? 0,
      search: '',
      searchScope,
      searching: false,
      loadingMoreMessages: false,
      view: target.kind === 'virtual' ? 'subscriptions' : 'mail'
    })
    if (target.kind === 'virtual') {
      await get().loadSubscriptions()
      return
    }
    await get().reloadMessages()
  },

  async reloadMessages() {
    const { target, search } = get()
    const filter = get().listFilter
    const sort = get().listSort
    const sequence = ++reloadSequence
    if (!target || target.kind === 'virtual') {
      set({ loadingMessages: false })
      return
    }
    const cacheKey = search.trim() ? null : messageCacheKey(target, filter, sort)
    set({ loadingMessages: true, loadingMoreMessages: false })
    try {
      if (search.trim()) {
        const result = (await invoke(
          'mail:search',
          searchParams(target, get().searchScope, search, get().accountId)
        )) as { messages: MessageSummary[] }
        if (sequence !== reloadSequence) return
        set({ messages: result.messages, total: result.messages.length, loadingMessages: false })
        get().clearSelection()
        return
      }
      const payload =
        target.kind === 'mail'
          ? {
              accountId: target.accountId,
              folderPath: target.folderPath,
              offset: 0,
              limit: 300,
              filter,
              sort
            }
          : {
              archiveId: target.archiveId,
              folderPath: target.folderPath,
              offset: 0,
              limit: 300,
              filter: 'all' as const,
              sort: 'newest' as const
            }
      const result = (await invoke('mail:list', payload)) as { messages: MessageSummary[]; total: number }
      if (sequence !== reloadSequence) return
      const available = new Set(result.messages.map((m) => m.uid))
      const selectedUids = get().selectedUids.filter((uid) => available.has(uid))
      const currentUid = get().selectedUid
      const selectedUid = currentUid && available.has(currentUid) ? currentUid : (selectedUids[0] ?? null)
      set({
        messages: result.messages,
        total: result.total,
        selectedUids,
        selectedUid,
        bulkSelecting: selectedUids.length > 0 && get().bulkSelecting,
        detail: selectedUid ? get().detail : null,
        loadingMessages: false,
        ...(cacheKey
          ? {
              messageCache: rememberMessages(get().messageCache, cacheKey, {
                messages: result.messages,
                total: result.total,
                updatedAt: Date.now()
              })
            }
          : {})
      })
    } catch (err) {
      if (sequence === reloadSequence) {
        set({ loadingMessages: false })
        get().toast('error', errorMessage(err))
      }
    }
  },

  async loadMoreMessages() {
    const { target, search, messages, total } = get()
    if (!target || target.kind === 'virtual' || search.trim()) return
    if (get().loadingMessages || get().loadingMoreMessages || messages.length >= total) return
    const sequence = reloadSequence
    const offset = messages.length
    const filter = get().listFilter
    const sort = get().listSort
    const cacheKey = messageCacheKey(target, filter, sort)
    set({ loadingMoreMessages: true })
    try {
      const payload =
        target.kind === 'mail'
          ? {
              accountId: target.accountId,
              folderPath: target.folderPath,
              offset,
              limit: 300,
              filter,
              sort
            }
          : {
              archiveId: target.archiveId,
              folderPath: target.folderPath,
              offset,
              limit: 300,
              filter: 'all' as const,
              sort: 'newest' as const
            }
      const result = (await invoke('mail:list', payload)) as {
        messages: MessageSummary[]
        total: number
      }
      if (sequence !== reloadSequence || get().target !== target) return
      const seen = new Set(get().messages.map((message) => message.id))
      const appended = result.messages.filter((message) => !seen.has(message.id))
      const nextMessages = appended.length ? [...get().messages, ...appended] : get().messages
      set({
        messages: nextMessages,
        // An empty page means the cached folder is exhausted for this query;
        // stop retrying on every scroll until the next reload.
        total: appended.length ? result.total : nextMessages.length,
        loadingMoreMessages: false,
        ...(cacheKey
          ? {
              messageCache: rememberMessages(get().messageCache, cacheKey, {
                messages: nextMessages,
                total: appended.length ? result.total : nextMessages.length,
                updatedAt: Date.now()
              })
            }
          : {})
      })
    } catch (err) {
      if (sequence === reloadSequence) set({ loadingMoreMessages: false })
      get().toast('error', errorMessage(err))
    }
  },

  async runSearch(query) {
    set({ search: query })
    if (!query.trim()) {
      await get().reloadMessages()
      return
    }
    const target = get().target
    if (!target || target.kind === 'virtual') return
    set({ searching: true, loadingMessages: true })
    try {
      const result = (await invoke(
        'mail:search',
        searchParams(target, get().searchScope, query, get().accountId)
      )) as { messages: MessageSummary[] }
      set({ messages: result.messages, total: result.messages.length, searching: false, loadingMessages: false })
    } catch (err) {
      set({ searching: false, loadingMessages: false })
      get().toast('error', errorMessage(err))
    }
  },

  async clearSearch() {
    set({ search: '' })
    await get().reloadMessages()
  },

  async setSearchScope(scope) {
    set({ searchScope: scope })
    const query = get().search
    if (query.trim()) await get().runSearch(query)
  },

  async setListFilter(filter) {
    set({ listFilter: filter })
    if (!get().search.trim()) await get().reloadMessages()
  },

  async setListSort(sort) {
    set({ listSort: sort })
    if (!get().search.trim()) await get().reloadMessages()
  },

  async openMessage(uid) {
    const target = get().target
    if (!target || target.kind === 'virtual') return
    const summary = get().messages.find((m) => m.uid === uid)
    set({
      selectedUid: uid,
      selectedUids: [uid],
      selectionAnchor: uid,
      bulkSelecting: false,
      loadingDetail: true,
      detail: null,
      llmOutput: '',
      llmKind: null
    })
    try {
      const payload = summary?.archiveId
        ? { archiveId: summary.archiveId, folderPath: summary.folderPath, uid }
        : target.kind === 'mail'
          ? {
              // Search and tag views can span accounts/folders; prefer the row's own.
              accountId: summary?.accountId || target.accountId,
              folderPath: summary?.folderPath || target.folderPath,
              uid
            }
          : { archiveId: target.archiveId, folderPath: target.folderPath, uid }
      const detail = (await invoke('mail:get', payload)) as MessageDetail
      set({ detail, loadingDetail: false })
      if (
        get().settings.readReceipts === 'always' &&
        detail.readReceipt?.requested &&
        !detail.readReceipt.sent
      ) {
        void get().sendReceipt(true)
      }
      if (summary && !summary.flags.seen && target.kind === 'mail' && !summary.archiveId) {
        void get().action('markRead', [uid], summary.folderPath)
      }
    } catch (err) {
      set({ loadingDetail: false })
      get().toast('error', errorMessage(err))
    }
  },

  closeMessage() {
    set({
      selectedUid: null,
      selectedUids: [],
      selectionAnchor: null,
      bulkSelecting: false,
      detail: null
    })
  },

  toggleSelected(uid) {
    set((state) => {
      const next = state.selectedUids.includes(uid)
        ? state.selectedUids.filter((u) => u !== uid)
        : [...state.selectedUids, uid]
      return {
        selectedUids: next,
        selectionAnchor: uid,
        selectedUid: next.length ? uid : null,
        bulkSelecting: next.length > 0,
        detail: next.length ? state.detail : null
      }
    })
  },

  selectRange(uid) {
    set((state) => {
      const anchor = state.selectionAnchor ?? state.selectedUid ?? uid
      const from = state.messages.findIndex((m) => m.uid === anchor)
      const to = state.messages.findIndex((m) => m.uid === uid)
      if (from < 0 || to < 0) {
        return { selectedUids: [uid], selectedUid: uid, selectionAnchor: uid, bulkSelecting: true }
      }
      const [lo, hi] = from <= to ? [from, to] : [to, from]
      return {
        selectedUids: state.messages.slice(lo, hi + 1).map((m) => m.uid),
        selectedUid: uid,
        selectionAnchor: anchor,
        bulkSelecting: true,
        detail: state.detail
      }
    })
  },

  selectAllLoaded() {
    set((state) => {
      const messages = state.messages
      if (!messages.length) return {}
      return {
        selectedUids: messages.map((m) => m.uid),
        selectedUid: messages[0].uid,
        selectionAnchor: messages[0].uid,
        bulkSelecting: true,
        detail: null
      }
    })
  },

  startSelection() {
    set({
      bulkSelecting: true,
      selectedUids: [],
      selectedUid: null,
      selectionAnchor: null,
      detail: null
    })
  },

  clearSelection() {
    set({
      selectedUids: [],
      selectedUid: null,
      selectionAnchor: null,
      bulkSelecting: false,
      detail: null
    })
  },

  openFolderDialog(dialog) {
    set({ folderDialog: dialog })
  },

  closeFolderDialog() {
    set({ folderDialog: null })
  },

  async submitFolderDialog(name) {
    const dialog = get().folderDialog
    const accountId = get().accountId
    if (!dialog || !accountId) return false
    try {
      if (dialog.mode === 'create') {
        const result = (await invoke('folders:create', {
          accountId,
          parentPath: dialog.parentPath,
          name
        })) as { folders: Folder[]; path: string }
        get().setFolders(result.folders)
        set({ folderDialog: null })
        const folder = result.folders.find((candidate) => candidate.path === result.path)
        await get().selectTarget({
          kind: 'mail',
          accountId,
          folderPath: result.path,
          name: folder?.name ?? result.path
        })
        get().toast('success', `Created folder “${folder?.name ?? result.path}”`)
      } else {
        const path = dialog.path
        if (!path) return false
        const result = (await invoke('folders:rename', {
          accountId,
          path,
          name
        })) as { folders: Folder[]; path: string }
        const delimiter =
          get().folders.find((candidate) => candidate.path === path)?.delimiter ??
          get().folders[0]?.delimiter ??
          '/'
        const target = get().target
        get().setFolders(result.folders)
        set({ folderDialog: null })
        if (target?.kind === 'mail' && isPathInside(target.folderPath, path, delimiter)) {
          const suffix = target.folderPath === path ? '' : target.folderPath.slice(path.length)
          const newFolderPath = `${result.path}${suffix}`
          set({
            target: {
              ...target,
              folderPath: newFolderPath,
              name: folderLeaf(newFolderPath, delimiter)
            },
            messages: [],
            selectedUid: null,
            selectedUids: [],
            selectionAnchor: null,
            bulkSelecting: false,
            detail: null
          })
          await get().reloadMessages()
        }
        get().toast('success', 'Folder renamed')
      }
      return true
    } catch (err) {
      get().toast('error', errorMessage(err))
      return false
    }
  },

  async deleteFolder(path, name) {
    const accountId = get().accountId
    const folder = get().folders.find((candidate) => candidate.path === path)
    if (!accountId || !folder) return
    const delimiter = folder.delimiter || '/'
    const count = folder.total ?? 0
    const message =
      count > 0
        ? `Delete the folder “${name}” and remove its ${count} cached messages from SimpleMail? Mail may remain in All Mail or other labels on the server.`
        : `Delete the folder “${name}”?`
    if (!window.confirm(`${message} This cannot be undone.`)) return
    try {
      const result = (await invoke('folders:delete', {
        accountId,
        path,
        confirm: true
      })) as { folders: Folder[]; deletedMessages: number }
      const target = get().target
      get().setFolders(result.folders)
      get().toast('success', `Deleted folder “${name}”`)
      if (target?.kind === 'mail' && isPathInside(target.folderPath, path, delimiter)) {
        await get().selectAccount(accountId)
      }
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  recordMruFolder(path) {
    const accountId = get().accountId
    if (!accountId) return
    const current = get().mruFolders.filter((folder) => folder !== path)
    const next = [path, ...current].slice(0, MRU_LIMIT)
    set({ mruFolders: next })
    saveMru(accountId, next)
  },

  async setView(view) {
    set({ view })
    if (view === 'subscriptions') {
      set({ target: { kind: 'virtual', view: 'subscriptions' } })
      await get().loadSubscriptions()
    }
    if (view === 'promotions') {
      set({ target: { kind: 'virtual', view: 'promotions' } })
      await get().loadPromotions()
    }
  },

  async setSettings(patch) {
    try {
      const result = (await invoke('settings:update', { patch: patch as Record<string, unknown> })) as {
        settings: AppSettings
        llmKeySet: boolean
        oauthSecretsSet?: { google: boolean; microsoft: boolean }
        vaultAvailable: boolean
      }
      set({
        settings: mergeSettings(result.settings),
        llmKeySet: result.llmKeySet,
        ...(result.oauthSecretsSet ? { oauthSecretsSet: result.oauthSecretsSet } : {})
      })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async syncNow() {
    const id = get().accountId
    if (!id) return
    try {
      await invoke('mail:sync', { accountId: id, force: true })
      get().resolveToast(`sync-error:${id}`)
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', `Sync failed: ${errorMessage(err)}`, undefined, undefined, {
        key: `sync-error:${id}`
      })
    }
  },

  openCompose(draft) {
    clearDraftSyncTimer()
    const target = get().target
    const detail = get().detail
    const accountId = draft?.accountId ?? get().accountId
    if (!accountId) return
    let base: ComposeDraft = {
      accountId,
      sessionId: newComposeSessionId(),
      dirty: false,
      mode: 'new',
      to: '',
      cc: '',
      subject: '',
      text: '',
      attachments: [],
      remoteAttachments: []
    }
    if ((draft?.mode === 'reply' || draft?.mode === 'replyAll') && detail) {
      const account = get().accounts.find((candidate) => candidate.id === accountId)
      const me = account?.email.toLowerCase()
      const from = detail.from[0]?.address ?? ''
      const ccAddresses = parseAddressList(detail.headers['cc']?.[0])
      let to = from
      let cc = ''
      if (draft.mode === 'replyAll') {
        const recipients = dedupeAddresses([...detail.from, ...detail.to]).filter(
          (address) => address.address.toLowerCase() !== me
        )
        const ccOnly = dedupeAddresses(ccAddresses).filter(
          (address) =>
            address.address.toLowerCase() !== me &&
            !recipients.some(
              (toAddress) => toAddress.address.toLowerCase() === address.address.toLowerCase()
            )
        )
        to = recipients.map((address) => address.address).join(', ')
        cc = ccOnly.map((address) => address.address).join(', ')
      }
      base = {
        ...base,
        mode: draft.mode,
        to,
        cc,
        subject: detail.subject.toLowerCase().startsWith('re:') ? detail.subject : `Re: ${detail.subject}`,
        text: `\n\n---\nOn ${new Date(detail.date).toLocaleString()}, ${from} wrote:\n> ${(detail.text ?? detail.snippet).split('\n').join('\n> ')}`,
        inReplyTo: detail.messageId,
        references: [...(detail.headers['references']?.[0]?.split(/\s+/) ?? []), detail.messageId].filter(Boolean),
        source: detail
      }
    } else if (draft?.mode === 'forward' && detail) {
      const forwarded = partitionAttachments(detail.attachments).documents.map((attachment) => ({
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        attachmentId: attachment.id,
        filename: attachment.filename,
        size: attachment.size,
        mimeType: attachment.mimeType
      }))
      base = {
        ...base,
        mode: 'forward',
        subject: detail.subject.toLowerCase().startsWith('fwd:') ? detail.subject : `Fwd: ${detail.subject}`,
        text: `\n\n--- Forwarded message ---\nFrom: ${detail.from.map((a) => a.address).join(', ')}\nSubject: ${detail.subject}\n\n${detail.text ?? detail.snippet}`,
        remoteAttachments: detail.archiveId ? [] : forwarded,
        source: detail
      }
    }
    void target
    if (!draft && base.mode === 'new') {
      const saved = loadDraft(accountId)
      if (saved && saved.text.trim()) {
        const restored = { ...saved, sessionId: newComposeSessionId(), dirty: false }
        set({ compose: restored, draftSaving: false, draftSyncError: null })
        saveDraft(accountId, restored)
        return
      }
    }
    const next = {
      ...base,
      accountId,
      ...draft,
      sessionId: newComposeSessionId(),
      dirty: false
    }
    set({ compose: next, draftSaving: false, draftSyncError: null })
    saveDraft(accountId, next)
  },

  closeCompose() {
    const compose = get().compose
    clearDraftSyncTimer()
    if (compose?.dirty && hasDraftContent(compose)) void get().saveDraftToServer(true)
    if (compose) saveDraft(compose.accountId ?? '', compose)
    set({ compose: null })
  },

  updateCompose(patch) {
    const compose = get().compose
    if (!compose) return
    const next = { ...compose, ...patch, dirty: true }
    set({ compose: next, draftSyncError: null })
    saveDraft(compose.accountId, next)
    clearDraftSyncTimer()
    const sessionId = next.sessionId
    if (!hasDraftContent(next)) return
    draftSyncTimer = setTimeout(() => {
      draftSyncTimer = null
      if (get().compose?.sessionId === sessionId) void get().saveDraftToServer(true)
    }, DRAFT_SYNC_DEBOUNCE_MS)
  },

  async saveDraftToServer(silent = false) {
    clearDraftSyncTimer()
    const snapshot = get().compose
    const accountId = snapshot?.accountId ?? get().accountId
    if (!snapshot || !accountId) return
    if (silent && !hasDraftContent(snapshot)) return
    set({ draftSaving: true })
    const task = async (): Promise<void> => {
      try {
        const pending = get().compose
        const active =
          pending && (pending.sessionId ?? '') === (snapshot.sessionId ?? '') ? pending : snapshot
        const result = (await invoke('mail:saveDraft', {
          accountId: active.accountId,
          draftUid: active.draftUid,
          draftFolderPath: active.draftFolderPath,
          to: active.to.split(/[,;]/).map((value) => value.trim()).filter(Boolean),
          cc: active.cc
            ? active.cc.split(/[,;]/).map((value) => value.trim()).filter(Boolean)
            : undefined,
          subject: active.subject,
          text: active.text,
          attachmentPaths: active.attachments,
          remoteAttachments: active.remoteAttachments
        })) as { uid?: number; folderPath: string }
        const current = get().compose
        if (
          current &&
          (current.sessionId ?? '') === (snapshot.sessionId ?? '')
        ) {
          const unchanged = current === active
          set((state) => ({
            compose: state.compose
              ? {
                  ...state.compose,
                  draftUid: result.uid,
                  draftFolderPath: result.folderPath,
                  dirty: unchanged ? false : state.compose.dirty
                }
              : null,
            draftSyncError: null
          }))
          const updated = get().compose
          if (updated) saveDraft(updated.accountId, updated)
        } else if (!current) {
          const saved = loadDraft(accountId)
          if (saved && (saved.sessionId ?? '') === (snapshot.sessionId ?? '')) {
            saveDraft(accountId, {
              ...saved,
              draftUid: result.uid,
              draftFolderPath: result.folderPath
            })
          }
        }
        if (!silent) get().toast('success', 'Draft saved to the Drafts folder')
      } catch (err) {
        set({ draftSyncError: errorMessage(err) })
        if (!silent) get().toast('error', `Could not save draft: ${errorMessage(err)}`)
      } finally {
        set({ draftSaving: false })
      }
    }
    draftSyncChain = draftSyncChain.then(task, task)
    await draftSyncChain
  },

  editDraft(detail) {
    const accountId = detail.accountId || get().accountId
    if (!accountId) return
    const cc = parseAddressList(detail.headers['cc']?.[0])
    const documents = partitionAttachments(detail.attachments).documents.map((attachment) => ({
      accountId,
      folderPath: detail.folderPath,
      uid: detail.uid,
      attachmentId: attachment.id,
      filename: attachment.filename,
      size: attachment.size,
      mimeType: attachment.mimeType
    }))
    const compose: ComposeDraft = {
      accountId,
      sessionId: newComposeSessionId(),
      dirty: false,
      mode: 'new',
      to: detail.to.map((address) => address.address).join(', '),
      cc: cc.map((address) => address.address).join(', '),
      subject: detail.subject,
      text: detail.text ?? detail.snippet,
      attachments: [],
      remoteAttachments: detail.archiveId ? [] : documents,
      draftUid: detail.uid,
      draftFolderPath: detail.folderPath,
      source: detail
    }
    set({ compose, draftSaving: false, draftSyncError: null })
    saveDraft(accountId, compose)
  },

  async sendCompose() {
    clearDraftSyncTimer()
    await draftSyncChain
    const compose = get().compose
    const accountId = compose?.accountId ?? get().accountId
    if (!compose || !accountId) return false
    try {
      await invoke('mail:send', {
        accountId,
        to: compose.to.split(/[,;]/).map((s) => s.trim()).filter(Boolean),
        cc: compose.cc ? compose.cc.split(/[,;]/).map((s) => s.trim()).filter(Boolean) : undefined,
        subject: compose.subject,
        text: compose.text,
        inReplyTo: compose.inReplyTo,
        references: compose.references,
        attachmentPaths: compose.attachments,
        remoteAttachments: compose.remoteAttachments,
        draftUid: compose.draftUid,
        draftFolderPath: compose.draftFolderPath
      })
      set({ compose: null, draftSaving: false, draftSyncError: null })
      saveDraft(accountId, null)
      get().toast('success', 'Message sent')
      void get().syncNow()
      return true
    } catch (err) {
      get().toast('error', `Send failed: ${errorMessage(err)}`)
      return false
    }
  },

  async action(action, uids, folderPath) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'This action is not available for imported archives')
      return
    }
    const detail = get().detail
    const effectiveFolder = folderPath ?? detail?.folderPath ?? target.folderPath
    const effectiveAccount =
      detail?.accountId && detail.accountId !== 'archive' ? detail.accountId : target.accountId
    const currentUid = get().selectedUid
    const selected =
      uids ?? (get().selectedUids.length ? get().selectedUids : currentUid != null ? [currentUid] : [])
    if (!selected.length) return
    if (
      (action === 'delete' || action === 'archive') &&
      selected.length > 50 &&
      !window.confirm(`Move ${selected.length} messages?`)
    ) {
      return
    }
    try {
      const result = (await invoke('mail:action', {
        accountId: effectiveAccount,
        folderPath: effectiveFolder,
        uids: selected,
        action
      })) as { moveId?: number; moved?: number; queued?: boolean }
      if (action === 'delete' || action === 'archive') {
        set({
          selectedUids: [],
          selectedUid: null,
          selectionAnchor: null,
          bulkSelecting: false,
          detail: null,
          lastMoveId: result.moveId ?? null
        })
        if (result.queued) {
          get().toast('info', `Offline: ${selected.length} action${selected.length === 1 ? '' : 's'} queued`)
        } else {
          get().toast(
            'success',
            `${action === 'archive' ? 'Archived' : 'Deleted'} ${selected.length} message${selected.length === 1 ? '' : 's'}`,
            result.moveId ? 'Undo' : undefined,
            result.moveId ? () => void get().undoLastMove() : undefined
          )
        }
      } else {
        const flagPatch: Partial<MessageFlags> =
          action === 'markRead'
            ? { seen: true }
            : action === 'markUnread'
              ? { seen: false }
              : action === 'star'
                ? { flagged: true }
                : action === 'unstar'
                  ? { flagged: false }
                  : {}
        set((state) => ({
          messages: state.messages.map((message) =>
            selected.includes(message.uid)
              ? { ...message, flags: { ...message.flags, ...flagPatch } }
              : message
          ),
          detail:
            state.detail && selected.includes(state.detail.uid)
              ? { ...state.detail, flags: { ...state.detail.flags, ...flagPatch } }
              : state.detail
        }))
      }
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async toggleRead(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Read state is read-only for imported archives')
      return
    }
    const currentUid = get().selectedUid
    const selected =
      uids ?? (get().selectedUids.length ? get().selectedUids : currentUid != null ? [currentUid] : [])
    if (!selected.length) return
    const selectedMessages = get().messages.filter((message) => selected.includes(message.uid))
    const allRead =
      selectedMessages.length > 0
        ? selectedMessages.every((message) => message.flags.seen)
        : Boolean(get().detail && selected.includes(get().detail!.uid) && get().detail!.flags.seen)
    await get().action(allRead ? 'markUnread' : 'markRead', selected, get().detail?.folderPath)
  },

  async toggleStar(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Stars are read-only for imported archives')
      return
    }
    const currentUid = get().selectedUid
    const selected =
      uids ?? (get().selectedUids.length ? get().selectedUids : currentUid != null ? [currentUid] : [])
    if (!selected.length) return
    const selectedMessages = get().messages.filter((message) => selected.includes(message.uid))
    const allFlagged =
      selectedMessages.length > 0
        ? selectedMessages.every((message) => message.flags.flagged)
        : Boolean(get().detail && selected.includes(get().detail!.uid) && get().detail!.flags.flagged)
    await get().action(allFlagged ? 'unstar' : 'star', selected, get().detail?.folderPath)
  },

  async markAllRead() {
    const target = get().target
    if (!target || target.kind !== 'mail') return
    try {
      await invoke('mail:markAllRead', {
        accountId: target.accountId,
        folderPath: target.folderPath
      })
      set((state) => ({
        messages: state.messages.map((message) => ({ ...message, flags: { ...message.flags, seen: true } })),
        detail: state.detail ? { ...state.detail, flags: { ...state.detail.flags, seen: true } } : state.detail
      }))
      get().toast('success', 'Marked all messages in this folder as read')
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async reportJunk(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Archived mail stays in its archive')
      return
    }
    const junk = get().folders.find((folder) => folder.specialUse === 'junk')
    if (!junk) {
      get().toast('error', 'This account has no Junk folder')
      return
    }
    const currentUid = get().selectedUid
    const selected =
      uids ?? (get().selectedUids.length ? get().selectedUids : currentUid != null ? [currentUid] : [])
    if (!selected.length) return
    if (selected.length > 50 && !window.confirm(`Move ${selected.length} messages to Junk?`)) return
    try {
      await invoke('mail:move', {
        accountId: target.accountId,
        from: target.folderPath,
        to: junk.path,
        uids: selected,
        confirm: true
      })
      set({
          selectedUids: [],
          selectedUid: null,
          selectionAnchor: null,
          bulkSelecting: false,
          detail: null
        })
      get().toast(
        'success',
        `Moved ${selected.length} message${selected.length === 1 ? '' : 's'} to Junk`
      )
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async emptyTrash() {
    const target = get().target
    if (!target || target.kind !== 'mail') return
    const folder = get().folders.find((f) => f.path === target.folderPath)
    if (folder?.specialUse !== 'trash') return
    if (
      !window.confirm(
        'Permanently delete every message in Trash? This cannot be undone and is not covered by Undo.'
      )
    ) {
      return
    }
    try {
      const result = (await invoke('mail:emptyTrash', { accountId: target.accountId })) as {
        deleted: number
      }
      set({
        selectedUids: [],
        selectedUid: null,
        selectionAnchor: null,
        bulkSelecting: false,
        detail: null
      })
      get().toast(
        'success',
        result.deleted === 0 ? 'Trash was already empty' : `Permanently deleted ${result.deleted} message${result.deleted === 1 ? '' : 's'}`
      )
      await get().reloadMessages()
      const accountId = get().accountId
      if (accountId) {
        const folders = ((await invoke('mail:folders', { accountId })) as Folder[]) ?? []
        get().setFolders(folders)
      }
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async openMove(uids) {
    const target = get().target
    if (!target || target.kind !== 'mail') {
      get().toast('info', 'Archived mail stays in its archive')
      return
    }
    const currentUid = get().selectedUid
    const selected =
      uids ?? (get().selectedUids.length ? get().selectedUids : currentUid != null ? [currentUid] : [])
    if (!selected.length) return
    try {
      const suggestions = (await invoke('sort:suggest', {
        accountId: target.accountId,
        folderPath: target.folderPath,
        uids: selected
      })) as FolderSuggestion[]
      set({ move: { from: target.folderPath, uids: selected, suggestions } })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  closeMove() {
    set({ move: null })
  },

  async performMove(to) {
    const target = get().target
    const move = get().move
    if (!target || target.kind !== 'mail' || !move) return
    try {
      const result = (await invoke('mail:move', {
        accountId: target.accountId,
        from: move.from,
        to,
        uids: move.uids,
        confirm: move.uids.length > 50
      })) as { moveId: number; count: number; queued: boolean }
      set({
        move: null,
        lastMoveId: result.moveId || null,
        selectedUids: [],
        selectedUid: null,
        selectionAnchor: null,
        bulkSelecting: false,
        detail: null
      })
      if (!result.queued) get().recordMruFolder(to)
      if (result.queued) {
        get().toast('info', `Offline: ${result.count} action(s) queued`)
      } else {
        get().toast(
          'success',
          `Moved ${result.count} message${result.count === 1 ? '' : 's'}`,
          result.moveId ? 'Undo' : undefined,
          result.moveId ? () => void get().undoLastMove() : undefined
        )
      }
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async undoLastMove() {
    const id = get().lastMoveId
    const accountId = get().accountId
    if (!id || !accountId) return
    try {
      await invoke('mail:undoMove', { accountId, moveId: id })
      set({ lastMoveId: null })
      get().toast('success', 'Move undone')
      await get().reloadMessages()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async allowImages(scope) {
    const target = get().target
    const detail = get().detail
    if (!target || target.kind !== 'mail' || !detail) return
    try {
      const updated = (await invoke('mail:allowImages', {
        accountId: target.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        scope
      })) as MessageDetail
      set({ detail: updated })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async runLlm(kind) {
    const target = get().target
    const detail = get().detail
    if (!target || target.kind === 'virtual' || !detail) {
      get().toast('info', 'Choose a message first')
      return
    }
    set({ llmBusy: true, llmOutput: '', llmKind: kind })
    try {
      const result = (await invoke('llm:run', {
        kind,
        accountId: target.kind === 'mail' ? target.accountId : undefined,
        archiveId: target.kind === 'archive' ? target.archiveId : undefined,
        folderPath: detail.folderPath,
        uid: detail.uid
      })) as { kind: string; text?: string; category?: Category }
      if (result.category) {
        const category = result.category
        set((state) => ({
          llmOutput: `Tagged as ${category}`,
          llmBusy: false,
          detail: state.detail
            ? {
                ...state.detail,
                category,
                tags: [...new Set([...(state.detail.tags ?? []), category])]
              }
            : null,
          messages: state.messages.map((message) =>
            message.uid === detail.uid && message.folderPath === detail.folderPath
              ? {
                  ...message,
                  category,
                  tags: [...new Set([...(message.tags ?? []), category])]
                }
              : message
          )
        }))
        void get().loadTags()
        if (target.kind === 'mail') {
          get().toast(
            'success',
            `Tagged as ${category}. Nothing was moved.`,
            category === 'promotion' ? 'View promotions' : undefined,
            category === 'promotion' ? () => void get().setView('promotions') : undefined
          )
        } else {
          get().toast('info', `Suggested category: ${category}. Imported archives are read-only.`)
        }
      } else {
        set({ llmOutput: result.text ?? '', llmBusy: false })
      }
    } catch (err) {
      set({ llmBusy: false })
      get().toast('error', errorMessage(err))
    }
  },

  async sendReceipt(silent = false) {
    const detail = get().detail
    const target = get().target
    if (!detail || detail.archiveId || !target || target.kind !== 'mail') return
    if (!detail.readReceipt?.requested || detail.readReceipt.sent) return
    const recipient = detail.from[0]?.address
    if (!recipient) return
    if (!silent && !window.confirm(`Send a read receipt to ${recipient}?`)) return
    try {
      await invoke('mail:sendReceipt', {
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        confirm: true
      })
      set((state) => ({
        detail: state.detail?.readReceipt
          ? { ...state.detail, readReceipt: { ...state.detail.readReceipt, sent: true } }
          : state.detail
      }))
      get().toast('success', `Read receipt sent to ${recipient}`)
    } catch (err) {
      if (!silent) get().toast('error', errorMessage(err))
    }
  },

  insertLlmReply() {
    const output = get().llmOutput
    if (!output) return
    const compose = get().compose
    if (compose) {
      get().updateCompose({ text: compose.text ? `${compose.text}\n\n${output}` : output })
    } else {
      get().openCompose({ text: output })
    }
    get().toast('success', 'Inserted into the editor for you to review')
  },

  clearLlm() {
    set({ llmOutput: '', llmKind: null })
  },

  async loadSubscriptions() {
    const accountId = get().accountId
    if (!accountId) return
    try {
      const rows = (await invoke('sort:subscriptions', { accountId })) as SubscriptionRow[]
      set({ subscriptions: rows, view: 'subscriptions' })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async loadTags() {
    const accountId = get().accountId
    if (!accountId) {
      set({ tags: [] })
      return
    }
    try {
      const tags = (await invoke('tags:list', { accountId })) as Array<{ tag: string; count: number }>
      if (get().accountId === accountId) set({ tags: Array.isArray(tags) ? tags : [] })
    } catch {
      /* tag counts are cosmetic; never interrupt reading mail */
    }
  },

  async addTag(tag) {
    const detail = get().detail
    const target = get().target
    if (!detail || detail.archiveId || !target || target.kind !== 'mail') {
      get().toast('info', 'Tags are available for cached mail, not imported archives')
      return
    }
    const clean = normalizeTag(tag)
    if (!clean) return
    try {
      await invoke('tags:add', {
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        tags: [clean]
      })
      set((state) => ({
        detail: state.detail
          ? { ...state.detail, tags: [...new Set([...(state.detail.tags ?? []), clean])] }
          : null,
        messages: state.messages.map((message) =>
          message.folderPath === detail.folderPath && message.uid === detail.uid
            ? { ...message, tags: [...new Set([...(message.tags ?? []), clean])] }
            : message
        )
      }))
      await get().loadTags()
      if (get().search.trim()) await get().runSearch(get().search)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async removeTag(tag) {
    const detail = get().detail
    const target = get().target
    if (!detail || detail.archiveId || !target || target.kind !== 'mail') return
    try {
      await invoke('tags:remove', {
        accountId: detail.accountId,
        folderPath: detail.folderPath,
        uid: detail.uid,
        tag
      })
      const strip = (tags: string[] | undefined): string[] | undefined => {
        const next = (tags ?? []).filter((value) => value.toLowerCase() !== tag.toLowerCase())
        return next.length ? next : undefined
      }
      set((state) => ({
        detail: state.detail ? { ...state.detail, tags: strip(state.detail.tags) } : null,
        messages: state.messages.map((message) =>
          message.folderPath === detail.folderPath && message.uid === detail.uid
            ? { ...message, tags: strip(message.tags) }
            : message
        )
      }))
      await get().loadTags()
      if (get().search.trim()) await get().runSearch(get().search)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async setTagFilter(tag) {
    if (!tag) {
      await get().clearSearch()
      return
    }
    set({ view: 'mail' })
    const query = `tag:"${tag.replace(/"/g, '')}"`
    set({ search: query })
    await get().runSearch(query)
  },

  async loadPromotions() {
    const accountId = get().accountId
    if (!accountId) {
      set({ promotionMessages: [], promotionTotal: 0, promotionsLoading: false })
      return
    }
    set({ promotionsLoading: true })
    try {
      const trashPath = get().folders.find((folder) => folder.specialUse === 'trash')?.path
      const result = (await invoke('mail:list', {
        accountId,
        category: 'promotion',
        ...(trashPath ? { excludeFolderPath: trashPath } : {}),
        offset: 0,
        limit: 500,
        filter: 'all',
        sort: 'newest'
      })) as { messages: MessageSummary[]; total: number }
      if (get().accountId !== accountId) return
      set({
        promotionMessages: result.messages,
        promotionTotal: result.total,
        promotionsLoading: false,
        view: 'promotions'
      })
    } catch (err) {
      set({ promotionsLoading: false })
      get().toast('error', errorMessage(err))
    }
  },

  async unsubscribe(row, method) {
    const accountId = get().accountId
    if (!accountId) return
    try {
      const result = (await invoke('sort:unsubscribe', {
        accountId,
        folderPath: row.folderPath,
        uid: row.uid,
        method
      })) as { ok: boolean; message: string }
      get().toast('success', result.message)
      await get().loadSubscriptions()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async pickPst() {
    try {
      const result = (await invoke('pst:pick', {})) as { path: string | null }
      if (!result.path) return
      set({ importState: { ...emptyImport, path: result.path } })
      await get().scanPst(result.path)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async scanPst(path) {
    set({ importState: { ...get().importState, path, error: null, scan: null } })
    try {
      const scan = (await invoke('pst:scan', { path })) as ImportState['scan']
      set({ importState: { ...get().importState, path, scan } })
    } catch (err) {
      set({ importState: { ...get().importState, error: errorMessage(err) } })
    }
  },

  async startImport(mode, folders) {
    const path = get().importState.path
    if (!path) return
    set({ importState: { ...get().importState, starting: true, error: null, progress: null } })
    try {
      if (mode === 'attach') {
        set({ importState: { ...get().importState, starting: true } })
        const result = (await invoke('pst:attach', { path })) as {
          archive: ArchiveInfo
          scan: { warnings?: string[] }
        }
        const warnings = result.scan?.warnings?.length ?? 0
        get().toast(
          warnings ? 'info' : 'success',
          warnings
            ? `Attached ${result.archive.name}; ${warnings} part(s) could not be read.`
            : `Attached ${result.archive.name}`
        )
        set({ importState: { ...emptyImport }, expandedArchiveId: result.archive.id })
        await get().refreshAll()
      } else {
        const result = (await invoke('pst:import', {
          path,
          ...(folders?.length ? { folders } : {})
        })) as { archiveId: string; resume: boolean }
        set({ importState: { ...get().importState, starting: false, archiveId: result.archiveId } })
        if (result.resume) get().toast('info', 'Resuming the previous import')
      }
    } catch (err) {
      set({ importState: { ...get().importState, starting: false, error: errorMessage(err) } })
    }
  },

  async cancelImport() {
    const archiveId = get().importState.archiveId
    if (!archiveId) return
    try {
      await invoke('pst:cancel', { archiveId })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async locateArchive(archive) {
    try {
      const result = (await invoke('archives:locate', { archiveId: archive.id })) as {
        archive?: ArchiveInfo
        cancelled?: boolean
      }
      if (result.cancelled) return
      get().toast('success', `Linked ${result.archive?.name ?? archive.name}`)
      const archives = (await invoke('archives:list', {})) as ArchiveInfo[]
      set({ archives })
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  requestRemoveArchive(archive, closeImport = false) {
    set({
      archiveToRemove: archive,
      ...(closeImport
        ? {
            importState: {
              path: null,
              starting: false,
              scan: null,
              archiveId: null,
              progress: null,
              error: null
            }
          }
        : {})
    })
  },

  cancelRemoveArchive() {
    set({ archiveToRemove: null })
  },

  async confirmRemoveArchive() {
    const archive = get().archiveToRemove
    if (!archive) return
    try {
      await invoke('pst:remove', { archiveId: archive.id, confirm: true })
      const remaining = get().archives.filter((a) => a.id !== archive.id)
      const target = get().target
      const viewing = target?.kind === 'archive' && target.archiveId === archive.id
      set({
        archiveToRemove: null,
        archives: remaining,
        messageCache: {},
        expandedArchiveId:
          get().expandedArchiveId === archive.id ? (remaining[0]?.id ?? null) : get().expandedArchiveId
      })
      if (viewing) {
        set({ target: null, messages: [], total: 0, selectedUid: null, detail: null })
        const accountId = get().accountId
        if (accountId) await get().selectAccount(accountId)
        else set({ view: 'mail' })
      }
      get().toast(
        'success',
        archive.mode === 'attach' ? `Detached ${archive.name}` : `Removed ${archive.name}`
      )
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async clearCache() {
    try {
      await invoke('privacy:clearCache', {})
      set({ messageCache: {} })
      get().toast('success', 'Local mail cache cleared. Imported archives were kept.')
      await get().refreshAll()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async resetSortingData() {
    const accountId = get().accountId
    if (!accountId) return
    try {
      await invoke('sort:reset', { accountId })
      get().toast('success', 'Sorting data reset')
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  openImapDialog(mode, accountId) {
    set({
      imapDialog:
        mode === 'reauth' && accountId ? { mode: 'reauth', accountId } : { mode: 'add' }
    })
  },

  closeImapDialog() {
    set({ imapDialog: null })
  },

  async reauth(accountId, password) {
    const account = get().accounts.find((candidate) => candidate.id === accountId)
    if (account?.provider === 'imap' && !password) {
      set({ imapDialog: { mode: 'reauth', accountId } })
      return
    }
    try {
      await invoke('accounts:reauth', { accountId, ...(password ? { password } : {}) })
      set((s) => ({
        needsReauth: { ...s.needsReauth, [accountId]: false },
        imapDialog: null
      }))
      get().toast('success', 'Signed in again')
      get().resolveToast(`auth:${accountId}`)
      get().resolveToast(`sync-error:${accountId}`)
      await get().syncNow()
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async removeAccount(accountId) {
    try {
      clearDraftSyncTimer()
      const compose = get().compose
      saveDraft(accountId, null)
      if (compose?.accountId === accountId) set({ compose: null })
      await invoke('accounts:remove', { accountId })
      const accounts = get().accounts.filter((a) => a.id !== accountId)
      const foldersByAccount = { ...get().foldersByAccount }
      delete foldersByAccount[accountId]
      set({
        accounts,
        accountId: null,
        target: null,
        messages: [],
        detail: null,
        folders: [],
        foldersByAccount,
        messageCache: {}
      })
      if (accounts.length) await get().selectAccount(accounts[0].id)
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async checkForUpdates() {
    try {
      await invoke('updates:check', {})
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async downloadUpdate() {
    try {
      await invoke('updates:download', {})
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  async installUpdate() {
    clearDraftSyncTimer()
    const compose = get().compose
    try {
      // Protect both parts of draft state before the app process restarts:
      // the local copy is immediate, and the server copy is flushed if possible.
      if (compose) saveDraft(compose.accountId, compose)
      if (compose && hasDraftContent(compose)) await get().saveDraftToServer(true)
      else await draftSyncChain
      await invoke('updates:install', {})
    } catch (err) {
      get().toast('error', errorMessage(err))
    }
  },

  handleEvent(channel, payload) {
    const state = get()
    switch (channel) {
      case 'mail:updated': {
        const eventAccount = payload?.accountId as string | undefined
        if (eventAccount) get().resolveToast(`sync-error:${eventAccount}`)
        if (eventAccount && state.accountId && eventAccount !== state.accountId) break
        void state.reloadMessages()
        void get().loadTags()
        if (get().view === 'promotions') void get().loadPromotions()
        if (state.accountId) {
          void invoke('mail:folders', { accountId: state.accountId }).then((folders) => {
            if (get().accountId === state.accountId) get().setFolders((folders as Folder[]) ?? [])
          })
        }
        break
      }
      case 'mail:sync-progress': {
        const eventAccount = payload?.accountId as string | undefined
        if (eventAccount) get().resolveToast(`sync-error:${eventAccount}`)
        if (eventAccount && state.accountId && eventAccount !== state.accountId) break
        const done = Number(payload?.done ?? 0)
        const total = Number(payload?.total ?? 0)
        set({ syncProgress: total > 0 && done >= total ? null : payload })
        break
      }
      case 'mail:queued':
        set({ queueCount: payload?.count ?? 0 })
        if ((payload?.count ?? 0) === 0 && payload?.accountId) {
          get().resolveToast(`outbox-error:${payload.accountId}`)
        }
        break
      case 'mail:outbox-error':
        state.toast(
          'error',
          `Queued action failed: ${payload?.error ?? 'unknown error'}`,
          undefined,
          undefined,
          {
            key: payload?.accountId ? `outbox-error:${payload.accountId}` : 'outbox-error'
          }
        )
        break
      case 'mail:sync-error':
        set({ syncProgress: null })
        state.toast('error', payload?.message ?? 'Could not sync mail', undefined, undefined, {
          key: payload?.accountId ? `sync-error:${payload.accountId}` : 'sync-error'
        })
        break
      case 'mail:classification-progress':
        break
      case 'auth:needs-reauth':
        set((s) => ({ needsReauth: { ...s.needsReauth, [payload.accountId]: true } }))
        state.toast('error', payload.message ?? 'Sign in again', 'Re-sign in', () => {
          void get().reauth(payload.accountId)
        }, { key: `auth:${payload.accountId}`, sticky: true })
        break
      case 'auth:resolved':
        set((s) => ({ needsReauth: { ...s.needsReauth, [payload.accountId]: false } }))
        get().resolveToast(`auth:${payload.accountId}`)
        get().resolveToast(`sync-error:${payload.accountId}`)
        break
      case 'auth:vault-unavailable':
        state.toast(
          'error',
          payload?.message ?? 'Secure token storage is unavailable.',
          undefined,
          undefined,
          { key: 'auth:vault-unavailable' }
        )
        break
      case 'accounts:changed':
        void invoke('accounts:list', {}).then((accounts) => set({ accounts: accounts as Account[] }))
        break
      case 'archives:changed':
        void invoke('archives:list', {}).then((archives) => {
          const list = archives as ArchiveInfo[]
          set((s) => ({
            archives: list,
            expandedArchiveId: payload?.archiveId ?? s.expandedArchiveId
          }))
        })
        break
      case 'pst:progress':
        set((s) => ({
          importState: {
            ...s.importState,
            starting: false,
            archiveId: payload.archiveId,
            progress: payload.progress
          }
        }))
        break
      case 'pst:done':
        void invoke('archives:list', {}).then((archives) => {
          set({
            archives: archives as ArchiveInfo[],
            expandedArchiveId: payload?.archiveId ?? null,
            importState: { ...get().importState, starting: false, progress: payload.progress }
          })
          get().toast('success', 'Import finished. Your archive is open under Archives in the sidebar.')
        })
        break
      case 'pst:error':
        set((s) => ({ importState: { ...s.importState, starting: false, error: payload.message } }))
        state.toast('error', payload.message)
        break
      case 'pst:cancelled':
        set((s) => ({ importState: { ...s.importState, starting: false } }))
        state.toast('info', 'Import cancelled. It can be resumed later.')
        break
      case 'pst:warning':
        state.toast(
          'info',
          payload?.message ?? 'Part of the archive could not be read. Readable items will still be imported.'
        )
        break
      case 'llm:chunk':
        set((s) => ({ llmOutput: s.llmOutput + (payload?.text ?? '') }))
        break
      case 'update:status':
        set((s) => ({ info: s.info ? { ...s.info, updateStatus: payload } : s.info }))
        break
      default:
        break
    }
  }
}))

export function currentAccount(): Account | undefined {
  const state = useStore.getState()
  return state.accounts.find((a) => a.id === state.accountId)
}
