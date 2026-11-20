// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SafeMessageHtml } from '@renderer/components/SafeMessageHtml'
import { Sidebar } from '@renderer/components/Sidebar'
import { MessageList } from '@renderer/components/MessageList'
import { ComposeModal } from '@renderer/components/ComposeModal'
import { RemoveArchiveModal } from '@renderer/components/RemoveArchiveModal'
import { ReadingPane } from '@renderer/components/ReadingPane'
import { FolderEditorModal } from '@renderer/components/FolderEditorModal'
import { MovePicker } from '@renderer/components/MovePicker'
import { BulkActions } from '@renderer/components/BulkActions'
import { ImapAccountModal } from '@renderer/components/ImapAccountModal'
import { OAuthAccountModal } from '@renderer/components/OAuthAccountModal'
import { ImportPstModal } from '@renderer/components/ImportPstModal'
import { RulesSettings } from '@renderer/components/RulesSettings'
import { QueueModal } from '@renderer/components/QueueModal'
import { SettingsModal } from '@renderer/components/SettingsModal'
import { PromotionsView } from '@renderer/components/PromotionsView'
import { SubscriptionsView } from '@renderer/components/SubscriptionsView'
import { useStore, type SubscriptionRow } from '@renderer/store'
import type { Folder, MessageSummary } from '@shared/types'

function message(index: number): MessageSummary {
  return {
    id: index,
    accountId: 'a1',
    folderPath: 'INBOX',
    uid: index,
    messageId: `m-${index}`,
    subject: `Message ${index}`,
    from: [{ name: `Sender ${index}`, address: `s${index}@test.test` }],
    to: [{ address: 'demo@simplemail.test' }],
    date: 1_700_000_000_000 + index * 1000,
    size: 100,
    flags: { seen: index % 2 === 0, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
    snippet: `Snippet ${index}`,
    hasAttachments: false
  }
}

beforeEach(() => {
  useStore.getState().closeCompose()
  localStorage.clear()
  const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
  invoke.mockReset()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'archives:list') return []
    if (channel === 'mail:list' || channel === 'mail:search') return { messages: [], total: 0 }
    if (channel === 'mail:folders') return []
    return {}
  })
  useStore.setState({
    archives: [],
    archiveToRemove: null,
    expandedArchiveId: null,
    accountId: null,
    view: 'mail',
    messages: [],
    total: 0,
    selectedUid: null,
    selectedUids: [],
    selectedRefs: [],
    selectionAnchor: null,
    bulkSelecting: false,
    threadMembers: [],
    expandedThreads: [],
    detail: null,
    search: '',
    searchScope: 'this-account',
    searching: false,
    settings: {
      ...useStore.getState().settings,
      threading: false,
      hidePromotions: false,
      oauthClientIds: {}
    },
    oauthSecretsSet: { google: false, microsoft: false },
    authProgress: null,
    folderDialog: null,
    foldersByAccount: {},
    messageCache: {},
    imapDialog: null,
    listFilter: 'all',
    listSort: 'newest',
    mruFolders: [],
    compose: null,
    target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
    folders: [],
    toasts: [],
    accountNewMail: {}
  })
})

describe('SafeMessageHtml', () => {
  it('uses a locked-down sandbox and a strict CSP in srcdoc', () => {
    const { container } = render(<SafeMessageHtml html="<p>Hello</p>" dark={false} />)
    const iframe = container.querySelector('iframe')!
    expect(iframe).toBeTruthy()
    expect(iframe.getAttribute('sandbox')).toBe('allow-popups')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-scripts')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin')
    const document = iframe.getAttribute('srcdoc') ?? ''
    expect(document).toContain("default-src 'none'")
    expect(document).toContain("script-src 'none'")
    expect(document).toContain('simplemail-img:')
    expect(document).toContain('<p>Hello</p>')
  })
})

describe('QueueModal', () => {
  it('lists queued actions and retries one', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'outbox:list') {
        return [
          {
            id: 7,
            accountId: 'a1',
            op: 'move',
            payload: { from: 'INBOX', to: 'Archive', uids: [1, 2] },
            status: 'error',
            attempts: 2,
            error: 'Folder renamed'
          }
        ]
      }
      if (channel === 'outbox:retry') return []
      return {}
    })
    useStore.setState({ accountId: 'a1' })
    render(<QueueModal onClose={() => {}} />)
    expect(await screen.findByText(/Move 2 messages from INBOX to Archive/)).toBeInTheDocument()
    expect(screen.getByText('Folder renamed')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(invoke).toHaveBeenCalledWith('outbox:retry', { accountId: 'a1', id: 7 })
    expect(screen.getByText('The queue is empty.')).toBeInTheDocument()
  })
})

describe('promotion tagging', () => {
  it('tags the open message after AI classification', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'llm:run') return { kind: 'classify', category: 'promotion' }
      return {}
    })
    const summary = message(1)
    const detail = { ...summary, headers: {}, attachments: [], sanitizerVersion: 3 }
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      detail,
      messages: [summary],
      llmOutput: '',
      llmBusy: false
    })
    await useStore.getState().runLlm('classify')
    expect(useStore.getState().detail?.category).toBe('promotion')
    expect(useStore.getState().messages[0].category).toBe('promotion')
    expect(useStore.getState().llmOutput).toContain('promotion')
  })
})

describe('ImportPstModal', () => {
  it('preselects mail folders but not Trash/Deleted/Sync Issues', () => {
    useStore.setState({
      importState: {
        path: 'C:\\archive.pst',
        starting: false,
        scan: {
          format: 'unicode',
          folders: [
            { path: 'Top of Outlook data file/Inbox', messageCount: 10, mailCount: 10, mailFolder: true },
            { path: 'Top of Outlook data file/Sent Items', messageCount: 5, mailCount: 5, mailFolder: true },
            {
              path: 'Top of Outlook data file/Sync Issues',
              messageCount: 3,
              mailCount: 3,
              mailFolder: true,
              excludeByDefault: true
            },
            {
              path: 'Top of Outlook data file/Deleted Items',
              messageCount: 4,
              mailCount: 4,
              mailFolder: true,
              excludeByDefault: true
            },
            { path: 'Top of Outlook data file/Calendar', messageCount: 8, mailCount: 0, mailFolder: false }
          ],
          totalMessages: 30,
          mailMessages: 22,
          skippedClasses: {},
          totalBytes: 0,
          estimatedSeconds: 1
        },
        archiveId: null,
        progress: null,
        error: null
      }
    })
    render(<ImportPstModal />)
    const row = (path: string) => screen.getByText(path).closest('label')!
    expect(within(row('Top of Outlook data file/Inbox')).getByRole('checkbox')).toBeChecked()
    expect(within(row('Top of Outlook data file/Sent Items')).getByRole('checkbox')).toBeChecked()
    expect(within(row('Top of Outlook data file/Sync Issues')).getByRole('checkbox')).not.toBeChecked()
    expect(within(row('Top of Outlook data file/Deleted Items')).getByRole('checkbox')).not.toBeChecked()
    expect(within(row('Top of Outlook data file/Calendar')).getByRole('checkbox')).toBeDisabled()
    const summary = screen.getByText(/Choose folders to import/)
    expect(summary.textContent).toContain('(2/4 selected)')
    expect(screen.queryByText(/ANSI Outlook data file detected/)).not.toBeInTheDocument()
  })

  it('flags an ANSI PST as an unexpected format while keeping it importable', () => {
    useStore.setState({
      importState: {
        path: 'C:\\legacy-ansi.pst',
        starting: false,
        scan: {
          format: 'ansi',
          folders: [
            { path: 'Top of Personal Folders/Inbox', messageCount: 2, mailCount: 2, mailFolder: true }
          ],
          totalMessages: 2,
          mailMessages: 2,
          skippedClasses: {},
          totalBytes: 8192,
          estimatedSeconds: 1
        },
        archiveId: null,
        progress: null,
        error: null
      }
    })
    render(<ImportPstModal />)
    expect(screen.getByText(/ANSI Outlook data file detected/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Import selected folders' })).toBeEnabled()
  })
})

describe('PromotionsView', () => {
  it('groups promotions by sender and archives selected messages across folders', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:move') return { moveId: 1, count: 2, queued: false }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    const first = {
      ...message(1),
      folderPath: 'INBOX',
      from: [{ name: 'Deals', address: 'deals@shop.test' }],
      category: 'promotion' as const
    }
    const second = { ...first, id: 2, uid: 2, folderPath: 'Archive' }
    const third = {
      ...message(3),
      folderPath: 'INBOX',
      from: [{ name: 'Offers', address: 'offers@shop.test' }],
      category: 'promotion' as const
    }
    useStore.setState({
      accountId: 'a1',
      promotionMessages: [first, second, third],
      promotionTotal: 3,
      folders: [
        { accountId: 'a1', path: 'INBOX', name: 'Inbox', delimiter: '/', specialUse: 'inbox', attributes: [] },
        { accountId: 'a1', path: 'Archive', name: 'Archive', delimiter: '/', specialUse: 'archive', attributes: [] },
        { accountId: 'a1', path: 'Trash', name: 'Trash', delimiter: '/', specialUse: 'trash', attributes: [] }
      ]
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PromotionsView />)
    expect(screen.getByText('Deals')).toBeInTheDocument()
    expect(screen.getByText('Offers')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Archive 3 promotions/))
    expect(invoke).toHaveBeenCalledWith('mail:move', {
      accountId: 'a1',
      from: 'INBOX',
      to: 'Archive',
      uids: [1, 3],
      confirm: true
    })
    confirm.mockRestore()
  })
})

describe('PromotionsView delete', () => {
  function promotion(id: number, folderPath: string, address: string) {
    return {
      ...message(id),
      folderPath,
      from: [{ name: address.split('@')[0], address }],
      category: 'promotion' as const
    }
  }

  const folders = [
    { accountId: 'a1', path: 'INBOX', name: 'Inbox', delimiter: '/', specialUse: 'inbox' as const, attributes: [] },
    { accountId: 'a1', path: 'Trash', name: 'Trash', delimiter: '/', specialUse: 'trash' as const, attributes: [] }
  ]

  it('deletes only non-Trash promotions and reports already-trashed items', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:move') return { moveId: 1, count: 1, queued: false }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      folders,
      promotionMessages: [promotion(1, 'INBOX', 'deals@shop.test'), promotion(2, 'Trash', 'offers@shop.test')],
      promotionTotal: 2
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PromotionsView />)
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Move 2 promotions to Trash/))
    expect(invoke).toHaveBeenCalledWith('mail:move', {
      accountId: 'a1',
      from: 'INBOX',
      to: 'Trash',
      uids: [1],
      confirm: true
    })
    expect(invoke).toHaveBeenCalledWith(
      'mail:list',
      expect.objectContaining({ category: 'promotion', excludeFolderPath: 'Trash' })
    )
    expect(useStore.getState().toasts.some((toast) => /already in Trash/i.test(toast.message))).toBe(true)
    confirm.mockRestore()
  })

  it('explains that selected promotions are already in Trash', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      folders,
      promotionMessages: [promotion(3, 'Trash', 'already@shop.test')],
      promotionTotal: 1
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PromotionsView />)
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(invoke.mock.calls.some((call) => call[0] === 'mail:move')).toBe(false)
    expect(useStore.getState().toasts.some((toast) => /already in Trash.*Empty Trash/i.test(toast.message))).toBe(true)
    confirm.mockRestore()
  })
})

describe('SubscriptionsView', () => {
  const row = (overrides: Partial<SubscriptionRow> = {}): SubscriptionRow => ({
    name: 'News',
    address: 'news@list.test',
    count: 2,
    lastDate: Date.now(),
    unread: 0,
    unreadShare: 0,
    approxPerMonth: 1,
    unsubscribeAvailable: true,
    oneClick: false,
    hasMailto: false,
    hasHttps: false,
    folderPath: 'INBOX',
    uid: 1,
    ...overrides
  })

  it('shows unsubscribe history by default and can hide it', () => {
    useStore.setState({
      accountId: 'a1',
      subscriptions: [
        row({ name: 'Active', address: 'active@list.test' }),
        row({ name: 'Old', address: 'old@list.test', requestedAt: Date.now() })
      ]
    })
    render(<SubscriptionsView />)
    expect(screen.getByText('active@list.test')).toBeInTheDocument()
    expect(screen.getByText('old@list.test')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/Show unsubscribed/))
    expect(screen.getByText('active@list.test')).toBeInTheDocument()
    expect(screen.queryByText('old@list.test')).toBeNull()
  })

  it('prefers mailto over a plain browser link and keeps the row after unsubscribe', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const target = row({ hasMailto: true, hasHttps: true })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'sort:unsubscribe') return { ok: true, message: 'Unsubscribe email sent.' }
      if (channel === 'sort:subscriptions') {
        return [{ ...target, requestedAt: Date.now() }]
      }
      return {}
    })
    useStore.setState({ accountId: 'a1', subscriptions: [target] })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SubscriptionsView />)
    fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }))
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(invoke).toHaveBeenCalledWith('sort:unsubscribe', {
      accountId: 'a1',
      folderPath: 'INBOX',
      uid: 1,
      method: 'mailto'
    })
    expect(screen.getByText(/Unsubscribed/)).toBeInTheDocument()
    confirm.mockRestore()
  })
  it('offers per-row move/archive/delete and a follow-up junk action', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const target = row({ followUpDue: true, followUpDays: 14 })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'sort:senderMessages') return [message(1)]
      if (channel === 'mail:action') return { ok: true, moveId: 3, moved: 1 }
      return {}
    })
    useStore.setState({ accountId: 'a1', subscriptions: [target] })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SubscriptionsView />)
    expect(screen.getByText(/Still mailing 14\+ days/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Report junk' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Archive 1 message from news@list.test/))
    expect(invoke).toHaveBeenCalledWith('mail:action', {
      accountId: 'a1',
      folderPath: 'INBOX',
      uids: [1],
      action: 'archive'
    })
    confirm.mockRestore()
  })
})

describe('RulesSettings', () => {
  it('lists and creates a confirmed sender rule', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'rules:list') return []
      if (channel === 'rules:create') {
        return {
          id: 1,
          matchType: 'sender',
          matchValue: 'news@example.test',
          targetFolder: 'Archive',
          enabled: true
        }
      }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      folders: [
        {
          accountId: 'a1',
          path: 'INBOX',
          name: 'Inbox',
          delimiter: '/',
          specialUse: 'inbox',
          attributes: []
        },
        {
          accountId: 'a1',
          path: 'Archive',
          name: 'Archive',
          delimiter: '/',
          specialUse: 'archive',
          attributes: []
        }
      ]
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<RulesSettings />)
    expect(screen.getByText('No rules yet.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Rule match value'), {
      target: { value: 'News@Example.Test' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Always move new Inbox mail/))
    expect(invoke).toHaveBeenCalledWith('rules:create', {
      accountId: 'a1',
      matchType: 'sender',
      matchValue: 'News@Example.Test',
      targetFolder: 'Archive'
    })
    expect(screen.getByText(/news@example.test/)).toBeInTheDocument()
    confirm.mockRestore()
  })

  it('edits an existing rule in place', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const existing = {
      id: 4,
      matchType: 'sender' as const,
      matchValue: 'news@example.test',
      targetFolder: 'Archive',
      enabled: true,
      createdAt: 1
    }
    invoke.mockImplementation(async (channel: string, payload: any) => {
      if (channel === 'rules:list') return [existing]
      if (channel === 'rules:update') return { ...existing, ...payload }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      folders: [
        { accountId: 'a1', path: 'Archive', name: 'Archive', delimiter: '/', specialUse: 'archive', attributes: [] },
        { accountId: 'a1', path: 'Later', name: 'Later', delimiter: '/', specialUse: 'none', attributes: [] }
      ]
    })
    render(<RulesSettings />)
    await new Promise((resolve) => setTimeout(resolve, 30))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Edit rule match value'), {
      target: { value: 'updated@example.test' }
    })
    fireEvent.change(screen.getByLabelText('Edit rule destination folder'), {
      target: { value: 'Later' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(invoke).toHaveBeenCalledWith('rules:update', {
      accountId: 'a1',
      id: 4,
      matchType: 'sender',
      matchValue: 'updated@example.test',
      targetFolder: 'Later'
    })
    expect(screen.getByText(/updated@example.test → Later/)).toBeInTheDocument()
  })
})

describe('account-scoped compose and folder cache', () => {
  const accountA = {
    id: 'a1',
    provider: 'google' as const,
    email: 'a@example.test',
    displayName: 'Account A',
    createdAt: 1
  }
  const accountB = {
    id: 'a2',
    provider: 'imap' as const,
    email: 'b@example.test',
    displayName: 'Account B',
    createdAt: 2
  }
  const folder = {
    accountId: 'a1',
    path: 'INBOX',
    name: 'Inbox',
    delimiter: '/',
    specialUse: 'inbox' as const,
    attributes: ['\\Inbox']
  }

  it('keeps reply drafts with their account and closes compose on switch', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:folders') return []
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accounts: [accountA, accountB],
      accountId: 'a1',
      detail: { ...message(7), accountId: 'a1', headers: {}, attachments: [], sanitizerVersion: 3 }
    })
    useStore.getState().openCompose({ mode: 'reply' })
    expect(useStore.getState().compose).toMatchObject({ accountId: 'a1', mode: 'reply' })
    useStore.getState().updateCompose({ text: 'reply draft for A' })

    await useStore.getState().selectAccount('a2')
    expect(useStore.getState().compose).toBeNull()
    expect(localStorage.getItem('simplemail:draft:a1')).toContain('reply draft for A')
    expect(localStorage.getItem('simplemail:draft:a2')).toBeNull()

    useStore.getState().openCompose()
    expect(useStore.getState().compose).toMatchObject({
      accountId: 'a2',
      mode: 'new',
      text: ''
    })

    await useStore.getState().selectAccount('a1')
    useStore.getState().openCompose()
    expect(useStore.getState().compose).toMatchObject({
      accountId: 'a1',
      mode: 'reply',
      text: 'reply draft for A'
    })
  })

  it('does not load a legacy global draft for another account', () => {
    localStorage.setItem(
      'simplemail:draft',
      JSON.stringify({ mode: 'reply', to: 'old@example.test', text: 'old account reply' })
    )
    useStore.setState({ accounts: [accountA, accountB], accountId: 'a2', compose: null })
    useStore.getState().openCompose()
    expect(useStore.getState().compose).toMatchObject({ accountId: 'a2', mode: 'new', text: '' })
  })

  it('keeps the same folder array when a sync refreshes an unchanged tree', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:folders') return [folder]
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({ accounts: [accountA], accountId: 'a1', folders: [] })
    await useStore.getState().selectAccount('a1')
    const tree = useStore.getState().folders
    expect(tree).toHaveLength(1)

    useStore.getState().handleEvent('mail:updated', { accountId: 'a1' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(useStore.getState().folders).toBe(tree)
  })

  it('restores the cached tree immediately when switching back', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:folders') return [folder]
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accounts: [accountA, accountB],
      accountId: 'a2',
      foldersByAccount: { a1: [folder] }
    })
    const switching = useStore.getState().selectAccount('a1')
    expect(useStore.getState().folders).toEqual([folder])
    await switching
  })

  it('paints a cached folder window while the refresh is in flight', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const inbox = {
      kind: 'mail' as const,
      accountId: 'a1',
      folderPath: 'INBOX',
      name: 'Inbox'
    }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') return { messages: [message(1)], total: 1 }
      return {}
    })
    useStore.setState({ accountId: 'a1', target: inbox, folders: [folder] })
    await useStore.getState().reloadMessages()
    expect(useStore.getState().messages.map((row) => row.uid)).toEqual([1])

    let resolveRefresh: ((value: unknown) => void) | undefined
    invoke.mockImplementation((channel: string) => {
      if (channel === 'mail:list') {
        return new Promise((resolve) => {
          resolveRefresh = resolve
        })
      }
      return Promise.resolve({})
    })
    const refresh = useStore.getState().selectTarget(inbox)
    expect(useStore.getState().messages.map((row) => row.uid)).toEqual([1])
    resolveRefresh?.({ messages: [message(2)], total: 1 })
    await refresh
    expect(useStore.getState().messages.map((row) => row.uid)).toEqual([2])
  })

  it('paints a cached inbox immediately when switching back to an account', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:folders') return [folder]
      if (channel === 'mail:list') return { messages: [message(1)], total: 1 }
      return {}
    })
    useStore.setState({ accounts: [accountA, accountB], accountId: 'a1' })
    await useStore.getState().selectAccount('a1')
    expect(useStore.getState().messages.map((row) => row.uid)).toEqual([1])

    useStore.setState({ accountId: 'a2', target: null, messages: [], detail: null })
    const switching = useStore.getState().selectAccount('a1')
    expect(useStore.getState().target).toMatchObject({ kind: 'mail', folderPath: 'INBOX' })
    expect(useStore.getState().messages.map((row) => row.uid)).toEqual([1])
    await switching
  })

  it('ignores a stale message-list response after an account switch', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    let resolveOld: ((value: unknown) => void) | undefined
    invoke.mockImplementation((channel: string) => {
      if (channel === 'mail:list') {
        return new Promise((resolve) => {
          resolveOld = resolve
        })
      }
      return Promise.resolve({})
    })
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' }
    })
    const oldLoad = useStore.getState().reloadMessages()

    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') {
        return { messages: [{ ...message(2), accountId: 'a2' }], total: 1 }
      }
      return {}
    })
    useStore.setState({
      accountId: 'a2',
      target: { kind: 'mail', accountId: 'a2', folderPath: 'INBOX', name: 'Inbox' }
    })
    await useStore.getState().reloadMessages()
    resolveOld?.({ messages: [message(1)], total: 1 })
    await oldLoad

    expect(useStore.getState().messages.map((row) => row.accountId)).toEqual(['a2'])
  })

  it('ignores sync progress from a different account', () => {
    useStore.setState({ accountId: 'a2', syncProgress: null })
    useStore.getState().handleEvent('mail:sync-progress', {
      accountId: 'a1',
      folder: 'INBOX',
      done: 1,
      total: 2
    })
    expect(useStore.getState().syncProgress).toBeNull()
  })
})

describe('IMAP account modal', () => {
  const created = {
    id: 'imap1',
    provider: 'imap' as const,
    email: 'user@example.test',
    displayName: 'Example',
    createdAt: 1,
    username: 'user@example.test',
    imap: { host: 'imap.example.test', port: 993, secure: true },
    smtp: { host: 'smtp.example.test', port: 465, secure: true }
  }

  it('checks and adds a password-authenticated account', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'accounts:addImap') return created
      if (channel === 'accounts:list') return [created]
      if (channel === 'mail:folders') return []
      if (channel === 'archives:list') return []
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({ imapDialog: { mode: 'add' }, accounts: [] })
    render(<ImapAccountModal />)

    fireEvent.change(screen.getByLabelText(/Email address/), {
      target: { value: 'user@example.test' }
    })
    fireEvent.change(screen.getByLabelText(/Display name/), { target: { value: 'Example' } })
    fireEvent.change(screen.getByLabelText(/Password \/ app password/), {
      target: { value: 'app-password' }
    })
    fireEvent.change(screen.getByLabelText(/IMAP server/), {
      target: { value: 'imap.example.test' }
    })
    fireEvent.change(screen.getByLabelText(/SMTP server/), {
      target: { value: 'smtp.example.test' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
    await new Promise((resolve) => setTimeout(resolve, 60))

    const call = invoke.mock.calls.find((c) => c[0] === 'accounts:addImap')
    expect(call?.[1]).toMatchObject({
      email: 'user@example.test',
      displayName: 'Example',
      password: 'app-password',
      imap: { host: 'imap.example.test', port: 993, secure: true },
      smtp: { host: 'smtp.example.test', port: 465, secure: true }
    })
    expect(useStore.getState().accountId).toBe('imap1')
    expect(useStore.getState().imapDialog).toBeNull()
  })

  it('prompts for a replacement password on re-auth', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'accounts:reauth') return created
      if (channel === 'accounts:list') return [created]
      if (channel === 'mail:folders') return []
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accounts: [created],
      imapDialog: { mode: 'reauth', accountId: created.id },
      needsReauth: { [created.id]: true }
    })
    render(<ImapAccountModal />)
    fireEvent.change(screen.getByLabelText(/Password or app password/), {
      target: { value: 'new-password' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }))
    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(invoke).toHaveBeenCalledWith('accounts:reauth', {
      accountId: created.id,
      password: 'new-password'
    })
    expect(useStore.getState().needsReauth[created.id]).toBe(false)
    expect(useStore.getState().imapDialog).toBeNull()
  })
})

describe('folder tree', () => {
  it('indents duplicate leaf names and collapses children', () => {
    const folder = (path: string, name: string): Folder => ({
      accountId: 'a1',
      path,
      name,
      delimiter: '/',
      specialUse: 'none',
      attributes: []
    })
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'Projects', name: 'Projects' },
      folders: [
        folder('Projects', 'Projects'),
        folder('Projects/2024', '2024'),
        folder('Archive', 'Archive'),
        folder('Archive/2024', '2024')
      ]
    })
    render(<Sidebar />)
    expect(screen.getAllByText('2024')).toHaveLength(2)
    expect(screen.getByTitle('Projects/2024')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Projects' }))
    expect(screen.queryByTitle('Projects/2024')).toBeNull()
    expect(screen.getByTitle('Archive/2024')).toBeInTheDocument()
  })
})

describe('multiple OAuth accounts', () => {
  it('shows the shared OAuth client form and adds another Google account', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const existing = {
      id: 'a1',
      provider: 'google' as const,
      email: 'personal@simplemail.test',
      displayName: 'Personal',
      createdAt: 1
    }
    const added = {
      id: 'a2',
      provider: 'google' as const,
      email: 'work@simplemail.test',
      displayName: 'Work',
      createdAt: 2
    }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'settings:update') {
        const current = useStore.getState()
        return {
          settings: {
            ...current.settings,
            oauthClientIds: { ...current.settings.oauthClientIds, google: 'google-client.apps.test' }
          },
          llmKeySet: false,
          oauthSecretsSet: current.oauthSecretsSet,
          vaultAvailable: true
        }
      }
      if (channel === 'accounts:startAuth') return added
      if (channel === 'accounts:list') return [existing, added]
      if (channel === 'mail:folders') return []
      if (channel === 'mail:list') return { messages: [], total: 0 }
      if (channel === 'archives:list') return []
      return {}
    })
    useStore.setState({
      accounts: [existing],
      accountId: 'a1',
      target: null,
      view: 'mail',
      settings: {
        ...useStore.getState().settings,
        oauthClientIds: { google: 'google-client.apps.test' }
      },
      oauthSecretsSet: { google: true, microsoft: false }
    })
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: /\+ Add account/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Google account' }))
    expect(screen.getByRole('dialog', { name: 'Connect Google account' })).toBeInTheDocument()
    expect(screen.getByLabelText('Google OAuth client ID')).toHaveValue('google-client.apps.test')
    expect(screen.getByText(/One Google OAuth client can connect any number/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open Google sign-in' }))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(invoke).toHaveBeenCalledWith('settings:update', {
      patch: { oauthClientIds: { google: 'google-client.apps.test' } }
    })
    expect(invoke).toHaveBeenCalledWith('accounts:startAuth', { provider: 'google' })
    expect(useStore.getState().accountId).toBe('a2')
  })

  it('requires and saves the Google client ID and secret before sign-in', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const added = {
      id: 'a2',
      provider: 'google' as const,
      email: 'work@simplemail.test',
      displayName: 'Work',
      createdAt: 2
    }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'settings:update') {
        const current = useStore.getState()
        return {
          settings: {
            ...current.settings,
            oauthClientIds: { google: 'new-google-client.apps.test' }
          },
          llmKeySet: false,
          oauthSecretsSet: { google: true, microsoft: false },
          vaultAvailable: true
        }
      }
      if (channel === 'accounts:startAuth') return added
      if (channel === 'accounts:list') return [added]
      if (channel === 'mail:folders') return []
      if (channel === 'mail:list') return { messages: [], total: 0 }
      if (channel === 'archives:list') return []
      return {}
    })
    useStore.setState({ accounts: [], accountId: null, target: null, view: 'mail' })
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: /\+ Add account/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Google account' }))
    fireEvent.change(screen.getByLabelText('Google OAuth client ID'), {
      target: { value: 'new-google-client.apps.test' }
    })
    fireEvent.change(screen.getByLabelText('Google OAuth client secret'), {
      target: { value: 'new-google-secret' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open Google sign-in' }))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(invoke).toHaveBeenCalledWith('settings:update', {
      patch: {
        oauthClientIds: { google: 'new-google-client.apps.test' },
        oauthClientSecrets: { google: 'new-google-secret' }
      }
    })
    expect(invoke).toHaveBeenCalledWith('accounts:startAuth', { provider: 'google' })
    expect(useStore.getState().accountId).toBe('a2')
  })

  it('blocks Google sign-in until the client secret is provided', () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({ accounts: [], accountId: null, target: null, view: 'mail' })
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: /\+ Add account/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Google account' }))
    fireEvent.change(screen.getByLabelText('Google OAuth client ID'), {
      target: { value: 'new-google-client.apps.test' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open Google sign-in' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/client secret/i)
    expect(invoke).not.toHaveBeenCalledWith('accounts:startAuth', { provider: 'google' })
  })
})

describe('OAuth progress feedback', () => {
  it('shows live phase messages while waiting for the browser', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'settings:update') {
        const current = useStore.getState()
        return {
          settings: current.settings,
          llmKeySet: false,
          oauthSecretsSet: current.oauthSecretsSet,
          vaultAvailable: true
        }
      }
      return {}
    })
    useStore.setState({
      settings: {
        ...useStore.getState().settings,
        oauthClientIds: { google: 'google-client.apps.test' }
      },
      oauthSecretsSet: { google: true, microsoft: false }
    })
    render(
      <OAuthAccountModal
        provider="google"
        onClose={() => {}}
        onConnect={() => new Promise<void>(() => {})}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open Google sign-in' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    useStore.getState().handleEvent('auth:progress', {
      provider: 'google',
      phase: 'waiting',
      message: 'Waiting for Google to return control to SimpleMail. Keep this window open.'
    })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Waiting for Google/))
    expect(screen.getByRole('status')).toHaveTextContent(/continues automatically/)
    expect(screen.getByRole('button', { name: 'Sign-in in progress…' })).toBeDisabled()
  })

  it('keeps the dialog open when sign-in succeeded but the first sync failed', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const added = {
      id: 'a2',
      provider: 'google' as const,
      email: 'work@simplemail.test',
      displayName: 'Work',
      createdAt: 2,
      syncOk: false,
      syncError: 'Could not sign in to work@simplemail.test: IMAP is disabled.'
    }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'settings:update') {
        const current = useStore.getState()
        return {
          settings: current.settings,
          llmKeySet: false,
          oauthSecretsSet: current.oauthSecretsSet,
          vaultAvailable: true
        }
      }
      if (channel === 'accounts:startAuth') return added
      if (channel === 'accounts:list') return [added]
      if (channel === 'mail:folders') return []
      if (channel === 'mail:list') return { messages: [], total: 0 }
      if (channel === 'archives:list') return []
      return {}
    })
    useStore.setState({
      accounts: [],
      accountId: null,
      target: null,
      view: 'mail',
      settings: {
        ...useStore.getState().settings,
        oauthClientIds: { google: 'google-client.apps.test' }
      },
      oauthSecretsSet: { google: true, microsoft: false }
    })
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: /\+ Add account/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add Google account' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open Google sign-in' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/IMAP is disabled/i))
    expect(screen.getByRole('dialog', { name: 'Connect Google account' })).toBeInTheDocument()
  })
})

describe('account new-mail badges', () => {
  const personal = {
    id: 'a1',
    provider: 'google' as const,
    email: 'personal@simplemail.test',
    displayName: 'Personal',
    createdAt: 1
  }
  const work = {
    id: 'a2',
    provider: 'google' as const,
    email: 'work@simplemail.test',
    displayName: 'Work',
    createdAt: 2
  }

  it('counts new mail per account and clears the badge when that account opens', async () => {
    useStore.setState({ accounts: [personal, work], accountId: 'a1', target: null })
    render(<Sidebar />)
    useStore.getState().handleEvent('mail:new-arrival', {
      accountId: 'a2',
      count: 2,
      attention: true
    })
    await waitFor(() => expect(screen.getByLabelText('2 new messages')).toBeInTheDocument())
    useStore.getState().handleEvent('mail:new-arrival', {
      accountId: 'a2',
      count: 3,
      attention: true
    })
    await waitFor(() => expect(screen.getByLabelText('5 new messages')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /work@simplemail\.test/ }))
    await waitFor(() => expect(screen.queryByLabelText(/new messages?/)).toBeNull())
  })

  it('caps the badge at 99+', async () => {
    useStore.setState({ accounts: [personal, work], accountId: 'a1', target: null })
    render(<Sidebar />)
    useStore.getState().handleEvent('mail:new-arrival', {
      accountId: 'a2',
      count: 150,
      attention: true
    })
    await waitFor(() => expect(screen.getByLabelText('150 new messages')).toHaveTextContent('99+'))
  })

  it('does not badge the inbox already being viewed unless the app is in the background', async () => {
    const inbox: Folder = {
      accountId: 'a1',
      path: 'INBOX',
      name: 'Inbox',
      delimiter: '/',
      specialUse: 'inbox',
      attributes: []
    }
    useStore.setState({
      accounts: [personal],
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      folders: [inbox],
      view: 'mail'
    })
    render(<Sidebar />)
    useStore.getState().handleEvent('mail:new-arrival', {
      accountId: 'a1',
      count: 1,
      attention: false
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByLabelText('1 new message')).toBeNull()
    useStore.getState().handleEvent('mail:new-arrival', {
      accountId: 'a1',
      count: 2,
      attention: true
    })
    await waitFor(() => expect(screen.getByLabelText('2 new messages')).toBeInTheDocument())
  })
})

describe('MessageList pagination', () => {
  it('appends the next page of older cached mail', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const firstPage = Array.from({ length: 300 }, (_, i) => message(i + 1))
    const secondPage = Array.from({ length: 100 }, (_, i) => message(i + 301))
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') return { messages: secondPage, total: 620 }
      return {}
    })
    useStore.setState({
      messages: firstPage,
      total: 620,
      loadingMessages: false,
      loadingMoreMessages: false,
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' }
    })
    await useStore.getState().loadMoreMessages()
    expect(invoke).toHaveBeenCalledWith(
      'mail:list',
      expect.objectContaining({ offset: 300, limit: 300, folderPath: 'INBOX' })
    )
    expect(useStore.getState().messages).toHaveLength(400)
    expect(useStore.getState().messages.at(-1)?.uid).toBe(400)
    expect(useStore.getState().total).toBe(620)
    expect(useStore.getState().loadingMoreMessages).toBe(false)
  })
})

describe('MessageList multi-select', () => {
  const messages = () =>
    Array.from({ length: 5 }, (_, i) => {
      const msg = message(i + 1)
      return { ...msg, flags: { ...msg.flags, seen: true } }
    })

  it('selects with checkboxes and archives the whole selection', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({ messages: messages(), total: 5, selectedUids: [], selectedUid: null })
    render(
      <>
        <MessageList />
        <ReadingPane dark={false} />
      </>
    )
    expect(screen.queryByLabelText('Select message: Message 1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Enter selection mode' }))
    fireEvent.click(screen.getByLabelText('Select message: Message 1'))
    fireEvent.click(screen.getByLabelText('Select message: Message 2'))
    expect(useStore.getState().selectedUids).toEqual([1, 2])
    expect(screen.getAllByText(/2 selected/).length).toBeGreaterThan(0)
    expect(screen.getByRole('group', { name: 'Bulk actions for selection' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Archive selected messages' }))
    await new Promise((r) => setTimeout(r, 40))
    const call = invoke.mock.calls.filter((c) => c[0] === 'mail:action').at(-1)
    expect(call?.[1]).toMatchObject({ action: 'archive', uids: [1, 2] })
    expect(useStore.getState().selectedUids).toEqual([])
    expect(useStore.getState().toasts.some((t) => t.message === 'Archived 2 messages')).toBe(true)
  })

  it('supports shift-range selection and select all', () => {
    useStore.setState({ messages: messages(), total: 5, selectedUids: [], selectedUid: null })
    const { container } = render(<MessageList />)
    const rows = container.querySelectorAll('[role="option"]')
    fireEvent.click(rows[0])
    fireEvent.click(rows[2], { shiftKey: true })
    expect(useStore.getState().selectedUids).toEqual([1, 2, 3])
    expect(screen.getByText(/3 selected/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Select all loaded messages'))
    expect(useStore.getState().selectedUids).toHaveLength(5)
    expect(screen.getByText(/5 selected/)).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Select all loaded messages'))
    expect(useStore.getState().selectedUids).toEqual([])
  })

  it('keeps non-contiguous checkbox selections stable', () => {
    useStore.setState({ messages: messages(), total: 5, selectedUids: [], selectedUid: null })
    render(<MessageList />)
    fireEvent.click(screen.getByRole('button', { name: 'Enter selection mode' }))
    fireEvent.click(screen.getByLabelText('Select message: Message 1'))
    fireEvent.click(screen.getByLabelText('Select message: Message 3'))
    fireEvent.click(screen.getByLabelText('Select message: Message 5'))
    expect(useStore.getState().selectedUids).toEqual([1, 3, 5])
    expect(screen.getByText(/3 selected/)).toBeInTheDocument()
    for (const n of [1, 3, 5]) {
      expect(screen.getByLabelText(`Select message: Message ${n}`)).toBeChecked()
    }
    // Deselect the middle item; the others stay selected.
    fireEvent.click(screen.getByLabelText('Select message: Message 3'))
    expect(useStore.getState().selectedUids).toEqual([1, 5])
    expect(screen.getByLabelText('Select message: Message 1')).toBeChecked()
    expect(screen.getByLabelText('Select message: Message 5')).toBeChecked()
    expect(screen.getByLabelText('Select message: Message 3')).not.toBeChecked()
  })

  it('does not open or mark a message read when it is only checked', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({ messages: messages(), total: 5, selectedUids: [], selectedUid: null })
    render(<MessageList />)
    fireEvent.click(screen.getByRole('button', { name: 'Enter selection mode' }))
    fireEvent.click(screen.getByLabelText('Select message: Message 1'))
    await new Promise((r) => setTimeout(r, 20))
    expect(useStore.getState().selectedUids).toEqual([1])
    expect(useStore.getState().bulkSelecting).toBe(true)
    expect(useStore.getState().detail).toBeNull()
    expect(invoke.mock.calls.some((c) => c[0] === 'mail:get')).toBe(false)
    expect(invoke.mock.calls.some((c) => c[0] === 'mail:action')).toBe(false)
  })

  it('permanently empties Trash only from the Trash folder', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:emptyTrash') return { deleted: 4 }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      if (channel === 'mail:folders') return []
      return {}
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    useStore.setState({
      target: { kind: 'mail', accountId: 'a1', folderPath: 'Trash', name: 'Trash' },
      folders: [
        { accountId: 'a1', path: 'Trash', name: 'Trash', delimiter: '/', specialUse: 'trash', attributes: [] }
      ],
      messages: [],
      total: 4
    })
    render(<MessageList />)
    fireEvent.click(screen.getByRole('button', { name: 'Empty Trash permanently' }))
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith('mail:emptyTrash', { accountId: 'a1' })
    expect(useStore.getState().toasts.some((t) => t.message.includes('Permanently deleted 4'))).toBe(true)
    confirm.mockRestore()
  })

  it('passes the whole selection to the move picker', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({
      messages: messages(),
      total: 5,
      selectedUids: [1, 2, 3],
      selectedUid: 3,
      folders: []
    })
    await useStore.getState().openMove()
    const call = invoke.mock.calls.filter((c) => c[0] === 'sort:suggest').at(-1)
    expect(call?.[1]).toMatchObject({ uids: [1, 2, 3] })
  })
})

describe('read/unread toggle', () => {
  it('toggles a single message from the reading pane', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const summary = { ...message(1), flags: { ...message(1).flags, seen: true } }
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') return { messages: [summary], total: 1 }
      return {}
    })
    useStore.setState({
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: [summary],
      selectedUid: 1,
      selectedUids: [1],
      detail: {
        ...summary,
        headers: {},
        attachments: [],
        sanitizerVersion: 3,
        html: '<p>x</p>'
      }
    })
    render(<ReadingPane dark={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark message unread' }))
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith(
      'mail:action',
      expect.objectContaining({ action: 'markUnread', uids: [1] })
    )
    expect(useStore.getState().detail?.flags.seen).toBe(false)
    expect(screen.getByRole('button', { name: 'Mark message read' })).toBeInTheDocument()
  })

  it('toggles the whole selection in batch actions', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const msgs = [message(1), message(2)].map((m) => ({
      ...m,
      flags: { ...m.flags, seen: true }
    }))
    useStore.setState({
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: msgs,
      selectedUids: [1, 2],
      bulkSelecting: true
    })
    render(<BulkActions count={2} />)
    const toggle = screen.getByRole('button', { name: 'Mark selected messages as unread' })
    fireEvent.click(toggle)
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith(
      'mail:action',
      expect.objectContaining({ action: 'markUnread', uids: [1, 2] })
    )
  })
})

describe('quick filters, sorting and threading', () => {
  it('reloads with the chosen filter and sort', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({ messages: [message(1), message(2)], total: 2 })
    render(<MessageList />)
    fireEvent.change(screen.getByLabelText('Filter messages'), { target: { value: 'unread' } })
    await new Promise((r) => setTimeout(r, 30))
    let call = invoke.mock.calls.filter((c) => c[0] === 'mail:list').at(-1)
    expect(call?.[1]).toMatchObject({ filter: 'unread', sort: 'newest' })
    fireEvent.change(screen.getByLabelText('Sort messages'), { target: { value: 'sender' } })
    await new Promise((r) => setTimeout(r, 30))
    call = invoke.mock.calls.filter((c) => c[0] === 'mail:list').at(-1)
    expect(call?.[1]).toMatchObject({ filter: 'unread', sort: 'sender' })
  })

  it('groups messages into one conversation row when threading is on', () => {
    useStore.setState({
      settings: { ...useStore.getState().settings, threading: true },
      messages: [
        { ...message(1), threadKey: 'root@test', date: 100 },
        { ...message(2), threadKey: 'root@test', date: 200 }
      ],
      total: 2
    })
    const { container } = render(<MessageList />)
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(screen.queryByLabelText('Select message: Message 1')).toBeNull()
  })

  it('expands a conversation and selects the whole collapsed thread', () => {
    useStore.setState({
      settings: { ...useStore.getState().settings, threading: true },
      messages: [
        { ...message(1), threadKey: 'root@test', date: 100 },
        { ...message(2), threadKey: 'root@test', date: 200 }
      ],
      total: 2,
      bulkSelecting: true
    })
    const { container } = render(<MessageList />)
    fireEvent.click(screen.getByRole('button', { name: 'Expand conversation' }))
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(3)
    expect(screen.getByLabelText('Select message: Message 1')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Select conversation: Message 2'))
    expect(useStore.getState().selectedUids.sort()).toEqual([1, 2])
    expect(useStore.getState().selectedRefs).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse conversation' }))
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(1)
  })

  it('groups conversation members from other folders and actions them by folder', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') return { messages: [], total: 0 }
      if (channel === 'mail:action') return { ok: true, moved: 1 }
      return {}
    })
    useStore.setState({
      settings: { ...useStore.getState().settings, threading: true },
      messages: [{ ...message(1), threadKey: 'root@test', date: 100 }],
      threadMembers: [
        { ...message(2), folderPath: 'Archive', threadKey: 'root@test', date: 200 }
      ],
      total: 1,
      bulkSelecting: true,
      folders: [
        { accountId: 'a1', path: 'INBOX', name: 'Inbox', delimiter: '/', specialUse: 'inbox', attributes: [] },
        { accountId: 'a1', path: 'Archive', name: 'Archive', delimiter: '/', specialUse: 'archive', attributes: [] }
      ]
    })
    const { container } = render(<MessageList />)
    expect(screen.getByText('2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Expand conversation' }))
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(3)
    expect(screen.getByTitle('Archive')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Select conversation: Message 2'))
    const state = useStore.getState()
    expect(state.selectedRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uid: 1, folderPath: 'INBOX' }),
        expect.objectContaining({ uid: 2, folderPath: 'Archive' })
      ])
    )
    await state.action('archive')
    await new Promise((resolve) => setTimeout(resolve, 30))
    const calls = invoke.mock.calls.filter((call) => call[0] === 'mail:action')
    expect(calls).toEqual([
      ['mail:action', expect.objectContaining({ folderPath: 'INBOX', uids: [1], action: 'archive' })],
      ['mail:action', expect.objectContaining({ folderPath: 'Archive', uids: [2], action: 'archive' })]
    ])
  })

  it('shows quick filters and sorting for imported archives', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:list') return { messages: [message(1)], total: 1 }
      return {}
    })
    useStore.setState({
      target: { kind: 'archive', archiveId: 'arc1', folderPath: 'Inbox', name: 'Legacy Inbox' },
      archives: [
        {
          id: 'arc1',
          name: 'Legacy',
          sourcePath: 'C:\\legacy.pst',
          mode: 'import',
          pstFormat: 'unicode',
          totalMessages: 1,
          mailMessages: 1,
          skipped: {},
          createdAt: 1,
          complete: true,
          available: true
        }
      ],
      messages: [message(1)],
      total: 1
    })
    render(<MessageList />)
    fireEvent.change(screen.getByLabelText('Filter messages'), { target: { value: 'unread' } })
    await new Promise((resolve) => setTimeout(resolve, 30))
    let call = invoke.mock.calls.filter((c) => c[0] === 'mail:list').at(-1)
    expect(call?.[1]).toMatchObject({ archiveId: 'arc1', filter: 'unread', sort: 'newest' })
    fireEvent.change(screen.getByLabelText('Sort messages'), { target: { value: 'subject' } })
    await new Promise((resolve) => setTimeout(resolve, 30))
    call = invoke.mock.calls.filter((c) => c[0] === 'mail:list').at(-1)
    expect(call?.[1]).toMatchObject({ archiveId: 'arc1', filter: 'unread', sort: 'subject' })
  })

  it('hides filters for linked archives that are browsed in place', () => {
    useStore.setState({
      target: { kind: 'archive', archiveId: 'arc2', folderPath: 'Inbox', name: 'Linked Inbox' },
      archives: [
        {
          id: 'arc2',
          name: 'Linked',
          sourcePath: 'C:\\linked.pst',
          mode: 'attach',
          pstFormat: 'unicode',
          totalMessages: 1,
          mailMessages: 1,
          skipped: {},
          createdAt: 1,
          complete: true,
          available: true
        }
      ]
    })
    render(<MessageList />)
    expect(screen.queryByLabelText('Filter messages')).toBeNull()
    expect(screen.queryByLabelText('Sort messages')).toBeNull()
  })
})

describe('recipient autocomplete', () => {
  it('shows recent contacts in the compose datalist', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'contacts:recent') {
        return [{ address: 'alice@friend.test', name: 'Alice', lastDate: 1 }]
      }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      compose: {
        accountId: 'a1',
        mode: 'new',
        to: '',
        cc: '',
        subject: '',
        text: '',
        attachments: [],
        remoteAttachments: []
      }
    })
    const { container } = render(<ComposeModal />)
    await new Promise((r) => setTimeout(r, 30))
    const option = container.querySelector('#compose-contacts option') as HTMLOptionElement
    expect(option?.value).toBe('alice@friend.test')
  })
})

describe('forward attachments and drafts', () => {
  const detail = {
    ...message(7),
    accountId: 'a1',
    folderPath: 'INBOX',
    headers: {},
    attachments: [
      { id: '7-0', filename: 'report.pdf', mimeType: 'application/pdf', size: 9000, kind: 'attachment' as const }
    ],
    sanitizerVersion: 3,
    html: '<p>See attached</p>'
  }

  it('shows the full sender address as a tooltip', () => {
    useStore.setState({ detail })
    render(<ReadingPane dark={false} />)
    expect(screen.getByText('Sender 7 <s7@test.test>')).toHaveAttribute(
      'title',
      'Sender 7 <s7@test.test>'
    )
  })

  it('forward carries document attachments by reference', () => {
    useStore.setState({ detail, accountId: 'a1' })
    useStore.getState().openCompose({ mode: 'forward' })
    const compose = useStore.getState().compose!
    expect(compose.remoteAttachments).toHaveLength(1)
    expect(compose.remoteAttachments[0]).toMatchObject({
      filename: 'report.pdf',
      uid: 7,
      attachmentId: '7-0'
    })
  })

  it('saves the compose draft to the server', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:saveDraft') return { uid: 11, folderPath: 'Drafts' }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      compose: {
        accountId: 'a1',
        mode: 'new',
        to: 'alice@friend.test',
        cc: '',
        subject: 'Draft',
        text: 'Body',
        attachments: [],
        remoteAttachments: []
      }
    })
    render(<ComposeModal />)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith(
      'mail:saveDraft',
      expect.objectContaining({ accountId: 'a1', subject: 'Draft', draftUid: undefined })
    )
    expect(useStore.getState().compose?.draftUid).toBe(11)
  })

  it('opens a server draft for editing', () => {
    const draft = { ...detail, folderPath: 'Drafts' }
    useStore.setState({
      folders: [
        { accountId: 'a1', path: 'Drafts', name: 'Drafts', delimiter: '/', specialUse: 'drafts', attributes: [] }
      ],
      detail: draft,
      accountId: 'a1'
    })
    render(<ReadingPane dark={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }))
    expect(useStore.getState().compose).toMatchObject({
      subject: draft.subject,
      draftUid: 7,
      draftFolderPath: 'Drafts'
    })
  })

  it('restores a saved read-receipt request when editing a draft', () => {
    const draft = {
      ...detail,
      folderPath: 'Drafts',
      readReceipt: { requested: true, to: 'alice@friend.test', sent: false }
    }
    useStore.setState({
      folders: [
        { accountId: 'a1', path: 'Drafts', name: 'Drafts', delimiter: '/', specialUse: 'drafts', attributes: [] }
      ],
      detail: draft,
      accountId: 'a1'
    })
    useStore.getState().editDraft(draft)
    expect(useStore.getState().compose?.requestReadReceipt).toBe(true)
  })
})

describe('reply all', () => {
  it('includes sender/To/Cc and excludes the account address', () => {
    useStore.setState({
      accountId: 'a1',
      accounts: [
        { id: 'a1', provider: 'demo', email: 'me@simplemail.test', displayName: 'Me', createdAt: 1 }
      ],
      detail: {
        id: 1,
        accountId: 'a1',
        folderPath: 'INBOX',
        uid: 1,
        messageId: 'm1',
        subject: 'Hello',
        from: [{ name: 'Sender', address: 'sender@test.test' }],
        to: [{ address: 'me@simplemail.test' }, { address: 'other@test.test' }],
        date: 1,
        size: 1,
        flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
        snippet: 'hi',
        hasAttachments: false,
        headers: { cc: ['cc@test.test'] },
        attachments: [],
        sanitizerVersion: 3,
        html: '<p>hi</p>'
      }
    })
    useStore.getState().openCompose({ mode: 'replyAll' })
    const compose = useStore.getState().compose!
    expect(compose.to).toContain('sender@test.test')
    expect(compose.to).toContain('other@test.test')
    expect(compose.to).not.toContain('me@simplemail.test')
    expect(compose.cc).toContain('cc@test.test')
    expect(compose.subject).toBe('Re: Hello')
  })
})

describe('reply routing and assistant insertion', () => {
  const replyDetail = {
    ...message(1),
    accountId: 'a1',
    folderPath: 'INBOX',
    headers: {} as Record<string, string[]>,
    attachments: [],
    sanitizerVersion: 3,
    html: '<p>Original body</p>',
    text: 'Original body'
  }

  it('prefills reply recipient, subject, threading headers and quote', () => {
    useStore.setState({
      accountId: 'a1',
      compose: null,
      detail: replyDetail,
      accounts: [
        { id: 'a1', provider: 'demo', email: 'me@simplemail.test', displayName: 'Me', createdAt: 1 }
      ]
    })
    useStore.getState().openCompose({ mode: 'reply' })
    const compose = useStore.getState().compose!
    expect(compose).toMatchObject({
      mode: 'reply',
      to: 's1@test.test',
      subject: 'Re: Message 1',
      inReplyTo: 'm-1'
    })
    expect(compose.references).toContain('m-1')
    expect(compose.text).toContain('Original body')
  })

  it('quotes HTML-only messages instead of leaving an empty quote', () => {
    const htmlOnly = {
      ...replyDetail,
      text: undefined,
      snippet: '',
      html: '<p>Original <strong>HTML</strong> body</p>'
    }
    useStore.setState({ accountId: 'a1', compose: null, detail: htmlOnly })
    useStore.getState().openCompose({ mode: 'reply' })
    const compose = useStore.getState().compose!
    expect(compose.text).toContain('> Original HTML body')
    expect(compose.text).not.toMatch(/wrote:\n>$/)
  })

  it('routes replies through Reply-To and keeps the original sender in the quote', () => {
    const withReplyTo = {
      ...replyDetail,
      headers: { 'reply-to': ['Support <support@example.test>'] }
    }
    useStore.setState({ accountId: 'a1', compose: null, detail: withReplyTo })
    useStore.getState().openCompose({ mode: 'reply' })
    const compose = useStore.getState().compose!
    expect(compose.to).toBe('support@example.test')
    expect(compose.subject).toBe('Re: Message 1')
    expect(compose.text).toContain('s1@test.test')
  })

  it('replies to the original recipients when replying to your own Sent copy', () => {
    const ownSent = {
      ...replyDetail,
      folderPath: 'Sent',
      from: [{ address: 'me@simplemail.test' }],
      to: [{ address: 'alice@friend.test' }]
    }
    useStore.setState({
      accountId: 'a1',
      compose: null,
      detail: ownSent,
      accounts: [
        { id: 'a1', provider: 'demo', email: 'me@simplemail.test', displayName: 'Me', createdAt: 1 }
      ]
    })
    useStore.getState().openCompose({ mode: 'reply' })
    const compose = useStore.getState().compose!
    expect(compose.to).toBe('alice@friend.test')
    expect(compose.to).not.toContain('me@simplemail.test')
  })

  it('replies from the account that owns a cross-account search result', () => {
    const crossAccount = { ...replyDetail, accountId: 'a1' }
    useStore.setState({
      accountId: 'a2',
      compose: null,
      detail: crossAccount,
      accounts: [
        { id: 'a1', provider: 'demo', email: 'one@simplemail.test', displayName: 'One', createdAt: 1 },
        { id: 'a2', provider: 'demo', email: 'two@simplemail.test', displayName: 'Two', createdAt: 2 }
      ],
      target: { kind: 'mail', accountId: 'a2', folderPath: 'INBOX', name: 'Inbox' }
    })
    useStore.getState().openCompose({ mode: 'reply' })
    const compose = useStore.getState().compose!
    expect(compose.accountId).toBe('a1')
    expect(compose.to).toBe('s1@test.test')
  })

  it('uses Reply-To for reply-all while excluding the account address', () => {
    const withReplyTo = {
      ...replyDetail,
      to: [{ address: 'me@simplemail.test' }, { address: 'other@test.test' }],
      headers: {
        'reply-to': ['Support <support@example.test>'],
        cc: ['cc@test.test']
      }
    }
    useStore.setState({
      accountId: 'a1',
      compose: null,
      detail: withReplyTo,
      accounts: [
        { id: 'a1', provider: 'demo', email: 'me@simplemail.test', displayName: 'Me', createdAt: 1 }
      ]
    })
    useStore.getState().openCompose({ mode: 'replyAll' })
    const compose = useStore.getState().compose!
    expect(compose.to).toContain('support@example.test')
    expect(compose.to).toContain('other@test.test')
    expect(compose.to).not.toContain('s1@test.test')
    expect(compose.to).not.toContain('me@simplemail.test')
    expect(compose.cc).toContain('cc@test.test')
  })

  it('runs assistant actions against the message owner after a cross-account search', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'llm:run') return { kind: 'suggestReply', text: 'Thanks, I will take a look.' }
      return {}
    })
    useStore.setState({
      accountId: 'a2',
      target: { kind: 'mail', accountId: 'a2', folderPath: 'INBOX', name: 'Inbox' },
      detail: { ...replyDetail, accountId: 'a1' },
      llmKind: null,
      llmOutput: ''
    })
    await useStore.getState().runLlm('suggestReply')
    expect(invoke).toHaveBeenCalledWith(
      'llm:run',
      expect.objectContaining({ accountId: 'a1', folderPath: 'INBOX', uid: 1 })
    )
  })

  it('opens a real reply when inserting an assistant-suggested reply', () => {
    useStore.setState({
      accountId: 'a1',
      compose: null,
      detail: replyDetail,
      llmKind: 'suggestReply',
      llmOutput: 'Thanks, I will take a look.'
    })
    useStore.getState().insertLlmReply()
    const compose = useStore.getState().compose!
    expect(compose).toMatchObject({
      mode: 'reply',
      to: 's1@test.test',
      subject: 'Re: Message 1',
      inReplyTo: 'm-1'
    })
    expect(compose.text.startsWith('Thanks, I will take a look.')).toBe(true)
    expect(compose.text).toContain('Original body')
    expect(compose.references).toContain('m-1')
  })

  it('inserts a suggested reply above the quote in an open reply', () => {
    useStore.setState({
      accountId: 'a1',
      detail: replyDetail,
      llmKind: 'suggestReply',
      llmOutput: 'Thanks, I will take a look.',
      compose: {
        accountId: 'a1',
        mode: 'reply',
        to: 's1@test.test',
        cc: '',
        subject: 'Re: Message 1',
        text: '\n\n---\nOn Monday, s1@test.test wrote:\n> Original body',
        attachments: [],
        remoteAttachments: []
      }
    })
    useStore.getState().insertLlmReply()
    const text = useStore.getState().compose!.text
    expect(text.startsWith('Thanks, I will take a look.')).toBe(true)
    expect(text).toContain('---\nOn Monday')
  })

  it('restores reply threading when editing a server draft', () => {
    const draft = {
      ...replyDetail,
      folderPath: 'Drafts',
      headers: {
        'in-reply-to': ['<m-1>'],
        references: ['<root@test> <m-1>']
      }
    }
    useStore.setState({ accountId: 'a1', compose: null, detail: draft })
    useStore.getState().editDraft(draft)
    expect(useStore.getState().compose).toMatchObject({
      mode: 'reply',
      inReplyTo: 'm-1',
      references: ['root@test', 'm-1']
    })
  })
})

describe('star toggle', () => {
  it('stars and unstars a message from the reading pane and batch panel', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const summary = message(1)
    useStore.setState({
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: [summary],
      selectedUids: [1],
      bulkSelecting: false,
      detail: { ...summary, headers: {}, attachments: [], sanitizerVersion: 3, html: '<p>x</p>' }
    })
    render(<ReadingPane dark={false} />)
    expect(screen.getByRole('button', { name: 'Star message' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Star message' }))
    await new Promise((r) => setTimeout(r, 30))
    expect(invoke).toHaveBeenCalledWith(
      'mail:action',
      expect.objectContaining({ action: 'star', uids: [1] })
    )
  })

  it('stars or unstars a whole batch', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const msgs = [message(1), message(2)].map((m) => ({ ...m, flags: { ...m.flags, flagged: false } }))
    useStore.setState({
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: msgs,
      selectedUids: [1, 2],
      bulkSelecting: true
    })
    render(<BulkActions count={2} />)
    fireEvent.click(screen.getByRole('button', { name: 'Star selected messages' }))
    await new Promise((r) => setTimeout(r, 30))
    expect(invoke).toHaveBeenCalledWith(
      'mail:action',
      expect.objectContaining({ action: 'star', uids: [1, 2] })
    )
  })
})

describe('MovePicker recent folders', () => {
  it('moves into a recently used folder', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:move') return { moveId: 1, count: 1, queued: false }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      folders: [
        { accountId: 'a1', path: 'Work', name: 'Work', delimiter: '/', specialUse: 'none', attributes: [] }
      ],
      mruFolders: ['Work'],
      move: { from: 'INBOX', uids: [1], suggestions: [] }
    })
    render(<MovePicker />)
    fireEvent.click(screen.getByRole('button', { name: 'Move to recent folder Work' }))
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith(
      'mail:move',
      expect.objectContaining({ to: 'Work', uids: [1] })
    )
  })
})

describe('MovePicker new folder', () => {
  it('creates a folder and moves the batch into it', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'folders:create') return { path: 'Batch Target' }
      if (channel === 'mail:move') return { moveId: 1, count: 2, queued: false }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      move: { from: 'INBOX', uids: [1, 2], suggestions: [] }
    })
    render(<MovePicker />)
    fireEvent.click(screen.getByRole('button', { name: 'Create a new folder for this move' }))
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'Batch Target' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create and move' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(invoke).toHaveBeenCalledWith('folders:create', {
      accountId: 'a1',
      parentPath: undefined,
      name: 'Batch Target'
    })
    expect(invoke).toHaveBeenCalledWith('mail:move', {
      accountId: 'a1',
      from: 'INBOX',
      to: 'Batch Target',
      uids: [1, 2],
      confirm: false
    })
    expect(useStore.getState().move).toBeNull()
  })
})

describe('ReadingPane bulk selection', () => {
  it('shows a bulk action panel only once two messages are selected', () => {
    useStore.setState({ selectedUids: [1, 2], bulkSelecting: true, detail: null })
    render(<ReadingPane dark={false} />)
    expect(screen.getByText('2 messages selected')).toBeInTheDocument()
    const group = screen.getByRole('group', { name: 'Bulk actions for selection' })
    expect(group).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move selected messages' })).toBeInTheDocument()
  })

  it('asks for a second selection before showing batch actions', () => {
    useStore.setState({ selectedUids: [1], bulkSelecting: true, detail: null })
    render(<ReadingPane dark={false} />)
    expect(screen.getByText('1 message selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open message' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Bulk actions for selection' })).toBeNull()
  })
})

describe('MessageList', () => {
  it('virtualizes a 10,000-message list', () => {
    const messages = Array.from({ length: 10_000 }, (_, i) => message(i))
    useStore.setState({ messages, total: messages.length })
    const { container } = render(<MessageList />)
    const rendered = container.querySelectorAll('[role="option"]').length
    expect(rendered).toBeGreaterThan(0)
    expect(rendered).toBeLessThan(40)
    expect(screen.getByText('10000 messages')).toBeInTheDocument()
  })

  it('shows an empty state for an empty folder', () => {
    useStore.setState({ messages: [], total: 0 })
    render(<MessageList />)
    expect(screen.getByText('This folder is empty.')).toBeInTheDocument()
  })
})

describe('archive import completion', () => {
  it('refreshes the archive list and expands the new archive without a restart', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const original = invoke.getMockImplementation()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'archives:list') {
        return [
          {
            id: 'arc-1',
            name: 'archive.pst',
            sourcePath: 'C:/mail/archive.pst',
            mode: 'import',
            pstFormat: 'unicode',
            totalMessages: 10,
            mailMessages: 9,
            skipped: {},
            createdAt: 1,
            complete: true,
            available: true
          }
        ]
      }
      return {}
    })
    useStore.setState({ archives: [], expandedArchiveId: null })
    useStore.getState().handleEvent('pst:done', { archiveId: 'arc-1', progress: {} })
    await new Promise((r) => setTimeout(r, 30))
    expect(useStore.getState().archives.map((a) => a.id)).toEqual(['arc-1'])
    expect(useStore.getState().expandedArchiveId).toBe('arc-1')
    invoke.mockImplementation(original as never)
  })
})

describe('FolderEditorModal', () => {
  it('creates a folder and selects it', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'folders:create') {
        return {
          folders: [
            {
              accountId: 'a1',
              path: 'Projects',
              name: 'Projects',
              delimiter: '/',
              specialUse: 'none',
              attributes: []
            }
          ],
          path: 'Projects'
        }
      }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      folderDialog: { mode: 'create', initialName: '' }
    })
    render(<FolderEditorModal />)
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'Projects' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }))
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith('folders:create', {
      accountId: 'a1',
      parentPath: undefined,
      name: 'Projects'
    })
    expect(useStore.getState().folderDialog).toBeNull()
    expect(useStore.getState().target).toMatchObject({ kind: 'mail', folderPath: 'Projects' })
  })

  it('renames a folder and updates the current target', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'folders:rename') {
        return {
          folders: [
            {
              accountId: 'a1',
              path: 'Work',
              name: 'Work',
              delimiter: '/',
              specialUse: 'none',
              attributes: []
            }
          ],
          path: 'Work'
        }
      }
      if (channel === 'mail:list') return { messages: [], total: 0 }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      folders: [
        {
          accountId: 'a1',
          path: 'Projects',
          name: 'Projects',
          delimiter: '/',
          specialUse: 'none',
          attributes: []
        }
      ],
      target: { kind: 'mail', accountId: 'a1', folderPath: 'Projects', name: 'Projects' },
      folderDialog: { mode: 'rename', path: 'Projects', initialName: 'Projects' }
    })
    render(<FolderEditorModal />)
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'Work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename folder' }))
    await new Promise((r) => setTimeout(r, 40))
    expect(invoke).toHaveBeenCalledWith('folders:rename', {
      accountId: 'a1',
      path: 'Projects',
      name: 'Work'
    })
    expect(useStore.getState().target).toMatchObject({ folderPath: 'Work', name: 'Work' })
  })
})

describe('ReadingPane attachment grouping', () => {
  const baseDetail = {
    id: 1,
    accountId: 'a1',
    folderPath: 'INBOX',
    uid: 1,
    messageId: 'm1',
    subject: 'Styled newsletter',
    from: [{ name: 'News', address: 'news@list.test' }],
    to: [{ address: 'demo@simplemail.test' }],
    date: 1_700_000_000_000,
    size: 1000,
    flags: { seen: true, flagged: false, answered: false, deleted: false, draft: false, junk: false, notJunk: false },
    snippet: 'news',
    hasAttachments: true,
    headers: {},
    attachments: [
      { id: '1-0', filename: 'report.pdf', mimeType: 'application/pdf', size: 9000, kind: 'attachment' as const },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `1-${i + 1}`,
        filename: `image00${i + 1}.png`,
        mimeType: 'image/png',
        size: 3000,
        kind: 'inline' as const
      }))
    ],
    sanitizerVersion: 3,
    html: '<p>Hello</p>'
  }

  it('shows documents first and hides inline images behind a toggle', () => {
    useStore.setState({ detail: baseDetail })
    render(<ReadingPane dark={false} />)
    expect(screen.getByText('1 attachment')).toBeInTheDocument()
    expect(screen.getByText('report.pdf')).toBeInTheDocument()
    expect(screen.queryByText('image001.png')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show 5 inline images' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show 5 inline images' }))
    expect(screen.getByText('image001.png')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(6)
  })

  it('says there are no document attachments when only styling images exist', () => {
    useStore.setState({
      detail: {
        ...baseDetail,
        hasAttachments: false,
        attachments: Array.from({ length: 3 }, (_, i) => ({
          id: `1-${i}`,
          filename: `image00${i + 1}.png`,
          mimeType: 'image/png',
          size: 2000,
          kind: 'inline' as const
        }))
      }
    })
    render(<ReadingPane dark={false} />)
    expect(screen.getByText('No document attachments')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show 3 inline images' })).toBeInTheDocument()
  })
})

describe('archive search scope', () => {
  const imported = {
    id: 'arc-1',
    name: 'archive.pst',
    sourcePath: 'C:/mail/archive.pst',
    mode: 'import' as const,
    pstFormat: 'unicode',
    totalMessages: 20,
    mailMessages: 18,
    skipped: {},
    createdAt: 1,
    complete: true,
    available: true
  }

  it('defaults to "this archive" and searches only that archive', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({
      archives: [imported],
      target: { kind: 'archive', archiveId: 'arc-1', folderPath: 'Inbox', name: 'Inbox' },
      searchScope: 'this-archive'
    })
    render(<MessageList />)
    const scope = screen.getByLabelText('Search scope') as HTMLSelectElement
    expect(scope.value).toBe('this-archive')
    expect(screen.getByLabelText('Search mail')).toHaveAttribute(
      'placeholder',
      'Search this archive: invoice from:bob'
    )

    fireEvent.change(screen.getByLabelText('Search mail'), { target: { value: 'legacy' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await new Promise((r) => setTimeout(r, 30))
    let call = invoke.mock.calls.filter((c) => c[0] === 'mail:search').at(-1)
    expect(call?.[1]).toMatchObject({ scope: 'this-archive', archiveId: 'arc-1', query: 'legacy' })
    expect(call?.[1].accountId).toBeUndefined()

    fireEvent.change(scope, { target: { value: 'all-archives' } })
    await new Promise((r) => setTimeout(r, 30))
    call = invoke.mock.calls.filter((c) => c[0] === 'mail:search').at(-1)
    expect(call?.[1]).toMatchObject({ scope: 'all-archives', query: 'legacy' })
    expect(call?.[1].archiveId).toBeUndefined()
  })

  it('uses "everything" for linked archives and disables this-archive scope', () => {
    useStore.setState({
      archives: [{ ...imported, mode: 'attach' }],
      target: { kind: 'archive', archiveId: 'arc-1', folderPath: 'Inbox', name: 'Inbox' },
      searchScope: 'everything'
    })
    render(<MessageList />)
    const scope = screen.getByLabelText('Search scope') as HTMLSelectElement
    expect(scope.value).toBe('everything')
    const option = screen.getByRole('option', { name: /linked, not indexed/ }) as HTMLOptionElement
    expect(option.disabled).toBe(true)
  })

  it('selectTarget sets this-archive for imports and everything for linked PSTs', async () => {
    useStore.setState({ archives: [imported, { ...imported, id: 'arc-2', mode: 'attach' }] })
    await useStore.getState().selectTarget({
      kind: 'archive',
      archiveId: 'arc-1',
      folderPath: 'Inbox',
      name: 'Inbox'
    })
    expect(useStore.getState().searchScope).toBe('this-archive')

    await useStore.getState().selectTarget({
      kind: 'archive',
      archiveId: 'arc-2',
      folderPath: 'Inbox',
      name: 'Inbox'
    })
    expect(useStore.getState().searchScope).toBe('everything')
  })
})

describe('RemoveArchiveModal', () => {
  const imported = {
    id: 'arc-1',
    name: 'archive.pst',
    sourcePath: 'C:/mail/archive.pst',
    mode: 'import' as const,
    pstFormat: 'unicode',
    totalMessages: 120,
    mailMessages: 105,
    skipped: {},
    createdAt: 1,
    complete: true,
    available: true
  }

  it('requires explicit confirmation and removes the imported archive', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    useStore.setState({
      archives: [imported],
      archiveToRemove: imported,
      expandedArchiveId: imported.id,
      target: { kind: 'archive', archiveId: imported.id, folderPath: 'Inbox', name: 'Inbox' }
    })
    render(<RemoveArchiveModal />)
    expect(screen.getByRole('dialog', { name: 'Remove archive' })).toBeInTheDocument()
    expect(screen.getByText(/105 imported messages/)).toBeInTheDocument()
    expect(screen.getByText(/cannot be undone/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove archive' }))
    await new Promise((r) => setTimeout(r, 30))
    expect(invoke).toHaveBeenCalledWith('pst:remove', { archiveId: 'arc-1', confirm: true })
    expect(useStore.getState().archives).toEqual([])
    expect(useStore.getState().target).toBeNull()
    expect(useStore.getState().archiveToRemove).toBeNull()
    expect(useStore.getState().expandedArchiveId).toBeNull()
  })

  it('uses detach wording for a linked PST and can be cancelled', () => {
    const attached = { ...imported, id: 'arc-2', mode: 'attach' as const }
    useStore.setState({ archives: [attached], archiveToRemove: attached })
    render(<RemoveArchiveModal />)
    expect(screen.getByRole('dialog', { name: 'Detach archive' })).toBeInTheDocument()
    expect(screen.getByText(/not modified or deleted/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useStore.getState().archiveToRemove).toBeNull()
    expect(useStore.getState().archives).toHaveLength(1)
  })

  it('warns that the original file is untouched', () => {
    useStore.setState({ archiveToRemove: imported })
    render(<RemoveArchiveModal />)
    expect(screen.getByText(/original PST file is/)).toBeInTheDocument()
  })
})

describe('ComposeModal', () => {
  it('autosaves the draft locally and sends exactly once', async () => {
    useStore.setState({
      compose: {
        accountId: 'a1',
        mode: 'new',
        to: '',
        cc: '',
        subject: '',
        text: '',
        attachments: [],
        remoteAttachments: []
      },
      accountId: 'a1'
    })
    render(<ComposeModal />)
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'alice@friend.test' } })
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Hello' } })
    fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Draft body' } })
    expect(localStorage.getItem('simplemail:draft:a1')).toContain('Draft body')

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await new Promise((r) => setTimeout(r, 20))
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const sendCalls = invoke.mock.calls.filter((call) => call[0] === 'mail:send')
    expect(sendCalls).toHaveLength(1)
    expect(localStorage.getItem('simplemail:draft:a1')).toBeNull()
  })

  it('sends from the compose owner even if selection changed', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:send') return { messageId: 'sent' }
      return {}
    })
    useStore.setState({
      accountId: 'a2',
      compose: {
        accountId: 'a1',
        mode: 'new',
        to: 'alice@friend.test',
        cc: '',
        subject: 'Owner',
        text: 'Body',
        attachments: [],
        remoteAttachments: []
      }
    })
    await useStore.getState().sendCompose()
    const send = invoke.mock.calls.find((call) => call[0] === 'mail:send')
    expect(send?.[1]).toMatchObject({ accountId: 'a1' })
  })

  it('passes the read and delivery receipt choices to the send call', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:send') return { messageId: 'sent' }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      compose: {
        accountId: 'a1',
        mode: 'new',
        to: 'alice@friend.test',
        cc: '',
        subject: 'Receipts',
        text: 'Body',
        attachments: [],
        remoteAttachments: [],
        requestReadReceipt: true,
        requestDeliveryReceipt: true
      }
    })
    render(<ComposeModal />)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await new Promise((resolve) => setTimeout(resolve, 20))

    const send = invoke.mock.calls.find((call) => call[0] === 'mail:send')
    expect(send?.[1]).toMatchObject({
      requestReadReceipt: true,
      requestDeliveryReceipt: true
    })
  })

  it('sends and drafts blind recipients through Bcc', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'mail:send') return { messageId: 'sent' }
      if (channel === 'mail:saveDraft') return { uid: 9, folderPath: 'Drafts' }
      return {}
    })
    useStore.setState({
      accountId: 'a1',
      compose: {
        accountId: 'a1',
        mode: 'new',
        to: 'alice@friend.test',
        cc: '',
        bcc: '',
        subject: 'Blind copy',
        text: 'Body',
        attachments: [],
        remoteAttachments: []
      }
    })
    render(<ComposeModal />)
    fireEvent.change(screen.getByLabelText('Bcc'), {
      target: { value: 'hidden@example.test, audit@example.test' }
    })
    expect(useStore.getState().compose?.bcc).toBe('hidden@example.test, audit@example.test')
    await useStore.getState().saveDraftToServer(true)
    const draft = invoke.mock.calls.filter((call) => call[0] === 'mail:saveDraft').at(-1)
    expect(draft?.[1]).toMatchObject({
      bcc: ['hidden@example.test', 'audit@example.test']
    })
    await useStore.getState().sendCompose()
    const send = invoke.mock.calls.filter((call) => call[0] === 'mail:send').at(-1)
    expect(send?.[1]).toMatchObject({
      to: ['alice@friend.test'],
      bcc: ['hidden@example.test', 'audit@example.test']
    })
    expect(send?.[1].cc).toBeUndefined()
  })

  it('autosyncs server drafts after a debounce and replaces the same draft', async () => {
    vi.useFakeTimers()
    try {
      const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
      invoke.mockImplementation(async (channel: string) => {
        if (channel === 'mail:saveDraft') return { uid: 5, folderPath: 'Drafts' }
        return {}
      })
      useStore.setState({
        accountId: 'a1',
        compose: {
          accountId: 'a1',
          sessionId: 'draft-session',
          dirty: false,
          mode: 'new',
          to: 'alice@friend.test',
          cc: '',
          subject: 'Hello',
          text: '',
          attachments: [],
          remoteAttachments: []
        }
      })
      useStore.getState().updateCompose({ text: 'H' })
      useStore.getState().updateCompose({ text: 'Hello there' })
      expect(invoke.mock.calls.filter((call) => call[0] === 'mail:saveDraft')).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(1600)
      const saves = invoke.mock.calls.filter((call) => call[0] === 'mail:saveDraft')
      expect(saves).toHaveLength(1)
      expect(saves[0][1]).toMatchObject({ accountId: 'a1', text: 'Hello there' })
      expect(useStore.getState().compose).toMatchObject({ draftUid: 5, dirty: false })

      useStore.getState().updateCompose({ text: 'Hello again' })
      await vi.advanceTimersByTimeAsync(1600)
      const nextSaves = invoke.mock.calls.filter((call) => call[0] === 'mail:saveDraft')
      expect(nextSaves).toHaveLength(2)
      expect(nextSaves[1][1]).toMatchObject({ draftUid: 5, text: 'Hello again' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores a saved local draft when opening a new message', () => {
    localStorage.setItem(
      'simplemail:draft:a1',
      JSON.stringify({
        accountId: 'a1',
        mode: 'new',
        to: '',
        cc: '',
        subject: 'Saved',
        text: 'Restored body',
        attachments: [],
        remoteAttachments: []
      })
    )
    useStore.setState({ compose: null, accountId: 'a1' })
    useStore.getState().openCompose()
    expect(useStore.getState().compose?.text).toBe('Restored body')
  })

  it('restores a local draft that only has recipients and a subject', () => {
    localStorage.setItem(
      'simplemail:draft:a1',
      JSON.stringify({
        accountId: 'a1',
        mode: 'new',
        to: 'alice@friend.test',
        cc: '',
        subject: 'Subject only',
        text: '',
        attachments: [],
        remoteAttachments: []
      })
    )
    useStore.setState({
      compose: null,
      accountId: 'a1',
      settings: {
        ...useStore.getState().settings,
        signatureTemplates: [],
        defaultSignature: ''
      }
    })
    useStore.getState().openCompose()
    expect(useStore.getState().compose).toMatchObject({
      mode: 'new',
      to: 'alice@friend.test',
      subject: 'Subject only',
      text: ''
    })
  })

  it('applies the default signature and switches templates without duplicating it', () => {
    useStore.setState({
      accountId: 'a1',
      compose: null,
      settings: {
        ...useStore.getState().settings,
        signatureTemplates: [
          { name: 'Work', text: 'Regards,\nAlex' },
          { name: 'Personal', text: 'Best,\nAlex' }
        ],
        defaultSignature: 'Work'
      }
    })
    useStore.getState().openCompose()
    expect(useStore.getState().compose?.text).toContain('-- \nRegards,\nAlex')
    expect(useStore.getState().compose?.signatureName).toBe('Work')

    useStore.getState().applySignature('Personal')
    const switched = useStore.getState().compose!
    expect(switched.text).not.toContain('Regards')
    expect(switched.text).toContain('Best,\nAlex')
    expect(switched.signatureName).toBe('Personal')

    useStore.getState().applySignature('')
    expect(useStore.getState().compose?.text).not.toContain('\n\n-- \n')
    expect(useStore.getState().compose?.signatureName).toBeUndefined()
  })
})

describe('condition toasts', () => {
  it('replaces a keyed toast instead of stacking duplicates', () => {
    const store = useStore.getState()
    store.toast('error', 'Could not sync mail', undefined, undefined, { key: 'sync-error:a1' })
    store.toast('error', 'Could not sync mail', undefined, undefined, { key: 'sync-error:a1' })
    const toasts = useStore.getState().toasts.filter((toast) => toast.key === 'sync-error:a1')
    expect(toasts).toHaveLength(1)
  })

  it('resolves the sign-in toast when authentication recovers', () => {
    const store = useStore.getState()
    store.handleEvent('auth:needs-reauth', { accountId: 'a1', message: 'Sign in again' })
    expect(useStore.getState().toasts.some((toast) => toast.key === 'auth:a1')).toBe(true)
    expect(useStore.getState().needsReauth.a1).toBe(true)
    store.handleEvent('auth:resolved', { accountId: 'a1' })
    expect(useStore.getState().toasts.some((toast) => toast.key === 'auth:a1')).toBe(false)
    expect(useStore.getState().needsReauth.a1).toBe(false)
  })

  it('clears a sync failure toast when sync progress resumes', () => {
    const store = useStore.getState()
    store.handleEvent('mail:sync-error', { accountId: 'a1', message: 'Sync failed' })
    expect(useStore.getState().toasts.some((toast) => toast.key === 'sync-error:a1')).toBe(true)
    store.handleEvent('mail:sync-progress', { accountId: 'a1', folder: 'INBOX', done: 1, total: 4 })
    expect(useStore.getState().toasts.some((toast) => toast.key === 'sync-error:a1')).toBe(false)
  })
})

describe('toast lifetimes', () => {
  it('auto-dismisses non-critical toasts and keeps sticky conditions', () => {
    vi.useFakeTimers()
    try {
      const store = useStore.getState()
      store.toast('success', 'Draft saved')
      store.toast('info', 'Queued for later')
      store.toast('error', 'Sign in again', undefined, undefined, { key: 'auth:a1', sticky: true })
      expect(useStore.getState().toasts).toHaveLength(3)

      vi.advanceTimersByTime(5_100)
      expect(useStore.getState().toasts.map((toast) => toast.message)).toEqual(['Sign in again'])

      vi.advanceTimersByTime(60_000)
      expect(useStore.getState().toasts.map((toast) => toast.message)).toEqual(['Sign in again'])
      store.resolveToast('auth:a1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives action toasts a longer window but still clears them', () => {
    vi.useFakeTimers()
    try {
      const store = useStore.getState()
      const action = vi.fn()
      store.toast('info', 'Create a rule?', 'Create rule', action)
      expect(useStore.getState().toasts[0]?.durationMs).toBe(12_000)

      vi.advanceTimersByTime(11_000)
      expect(useStore.getState().toasts).toHaveLength(1)

      vi.advanceTimersByTime(1_500)
      expect(useStore.getState().toasts).toHaveLength(0)
      expect(action).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('honours an explicit duration', () => {
    vi.useFakeTimers()
    try {
      const store = useStore.getState()
      store.toast('info', 'Short lived', undefined, undefined, { durationMs: 1_000 })
      vi.advanceTimersByTime(1_100)
      expect(useStore.getState().toasts).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('automatic rule offers', () => {
  it('offers to create a rule and remembers a dismissal', () => {
    const store = useStore.getState()
    const offer = {
      accountId: 'a1',
      matchType: 'sender',
      matchValue: 'deals@shop.test',
      targetFolder: 'Shopping',
      count: 3
    }
    store.handleEvent('sort:rule-offer', offer)
    const toast = useStore.getState().toasts.find((row) => row.key?.startsWith('rule-offer:'))
    expect(toast?.message).toMatch(/filed 3 messages from deals@shop\.test into Shopping/)
    expect(toast?.actionLabel).toBe('Create rule')

    store.dismissToast(toast!.id)
    store.handleEvent('sort:rule-offer', offer)
    expect(
      useStore.getState().toasts.some((row) => row.key?.startsWith('rule-offer:'))
    ).toBe(false)
  })

  it('creates the sender rule when the offer action is used', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'rules:create') return { id: 7 }
      return {}
    })
    const store = useStore.getState()
    store.handleEvent('sort:rule-offer', {
      accountId: 'a1',
      matchType: 'sender',
      matchValue: 'news@letters.test',
      targetFolder: 'Reading',
      count: 4
    })
    const toast = useStore.getState().toasts.find((row) => row.key?.startsWith('rule-offer:'))
    expect(toast?.key?.startsWith('rule-offer:')).toBe(true)
    toast!.action?.()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(invoke).toHaveBeenCalledWith('rules:create', {
      accountId: 'a1',
      matchType: 'sender',
      matchValue: 'news@letters.test',
      targetFolder: 'Reading'
    })
    expect(useStore.getState().toasts.some((row) => /Rule created/.test(row.message))).toBe(true)
  })
})

describe('tags, headers and read receipts', () => {
  it('adds and removes a local tag from the reading pane', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const summary = message(1)
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: [summary],
      tags: [{ tag: 'existing', count: 1 }],
      detail: {
        ...summary,
        headers: {},
        attachments: [],
        sanitizerVersion: 3,
        tags: ['existing']
      }
    })
    render(<ReadingPane dark={false} />)
    const input = screen.getByLabelText('Add a tag')
    fireEvent.change(input, { target: { value: 'Needs reply' } })
    fireEvent.submit(input.closest('form')!)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(invoke).toHaveBeenCalledWith(
      'tags:add',
      expect.objectContaining({ folderPath: 'INBOX', uid: 1, tags: ['Needs reply'] })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag existing' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(invoke).toHaveBeenCalledWith(
      'tags:remove',
      expect.objectContaining({ folderPath: 'INBOX', uid: 1, tag: 'existing' })
    )
  })

  it('toggles the full internet header list', () => {
    const summary = message(1)
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: [summary],
      detail: {
        ...summary,
        headers: { 'x-test-header': ['visible-value'], subject: ['Message 1'] },
        attachments: [],
        sanitizerVersion: 3
      }
    })
    render(<ReadingPane dark={false} />)
    expect(screen.queryByText('visible-value')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show message headers' }))
    expect(screen.getByText('visible-value')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide message headers' }))
    expect(screen.queryByText('visible-value')).toBeNull()
  })

  it('sends a read receipt only after confirmation', async () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const summary = message(1)
    useStore.setState({
      accountId: 'a1',
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: [summary],
      detail: {
        ...summary,
        headers: { 'disposition-notification-to': ['Sender 1 <s1@test.test>'] },
        attachments: [],
        sanitizerVersion: 3,
        readReceipt: { requested: true, to: 's1@test.test', sent: false }
      }
    })
    render(<ReadingPane dark={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Send receipt' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(invoke).toHaveBeenCalledWith(
      'mail:sendReceipt',
      expect.objectContaining({ folderPath: 'INBOX', uid: 1, confirm: true })
    )
    expect(useStore.getState().detail?.readReceipt?.sent).toBe(true)
    confirm.mockRestore()
  })
})

describe('new mail alert settings', () => {
  it('shows the background badge and opt-in chime controls', () => {
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    invoke.mockImplementation(async (channel: string, payload: any) => {
      if (channel === 'settings:update') {
        return {
          settings: { ...useStore.getState().settings, ...payload.patch },
          llmKeySet: false,
          oauthSecretsSet: { google: false, microsoft: false },
          authProgress: null,
          vaultAvailable: false
        }
      }
      return {}
    })
    useStore.setState({
      settings: { ...useStore.getState().settings, newMailBadge: true, newMailSound: false }
    })
    render(<SettingsModal />)
    const badge = screen.getByLabelText(/Show a new-message counter/i)
    const sound = screen.getByLabelText(/Play a chime for new mail/i)
    expect(badge).toBeChecked()
    expect(sound).not.toBeChecked()

    fireEvent.click(badge)
    expect(invoke).toHaveBeenCalledWith('settings:update', { patch: { newMailBadge: false } })
    fireEvent.click(sound)
    expect(invoke).toHaveBeenCalledWith('settings:update', { patch: { newMailSound: true } })
    expect(screen.getByRole('button', { name: 'Test sound' })).toBeInTheDocument()
  })
})


describe('message headers', () => {
  it('shows real header names and copies them with Copy all', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })
    const detail = {
      ...message(1),
      headers: {
        received: ['from mail.example.test by mx.example.test'],
        'authentication-results': ['mx.example.test; spf=pass; dkim=pass']
      },
      attachments: [],
      sanitizerVersion: 3
    }
    useStore.setState({
      detail,
      target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
      messages: [message(1)],
      folders: []
    })
    render(<ReadingPane dark={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show message headers' }))
    expect(screen.getByText('authentication-results')).toBeInTheDocument()
    expect(screen.getByText('received')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Copy all' }))
    expect(writeText).toHaveBeenCalledWith(
      'authentication-results: mx.example.test; spf=pass; dkim=pass\nreceived: from mail.example.test by mx.example.test'
    )
  })
})
