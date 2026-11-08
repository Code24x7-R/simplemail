// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SafeMessageHtml } from '@renderer/components/SafeMessageHtml'
import { MessageList } from '@renderer/components/MessageList'
import { ComposeModal } from '@renderer/components/ComposeModal'
import { RemoveArchiveModal } from '@renderer/components/RemoveArchiveModal'
import { useStore } from '@renderer/store'
import type { MessageSummary } from '@shared/types'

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
    detail: null,
    search: '',
    compose: null,
    target: { kind: 'mail', accountId: 'a1', folderPath: 'INBOX', name: 'Inbox' },
    folders: [],
    toasts: []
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
      compose: { mode: 'new', to: '', cc: '', subject: '', text: '', attachments: [] },
      accountId: 'a1'
    })
    render(<ComposeModal />)
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'alice@friend.test' } })
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Hello' } })
    fireEvent.change(screen.getByLabelText('Message body'), { target: { value: 'Draft body' } })
    expect(localStorage.getItem('simplemail:draft')).toContain('Draft body')

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await new Promise((r) => setTimeout(r, 20))
    const invoke = window.simplemail.invoke as unknown as ReturnType<typeof vi.fn>
    const sendCalls = invoke.mock.calls.filter((call) => call[0] === 'mail:send')
    expect(sendCalls).toHaveLength(1)
    expect(localStorage.getItem('simplemail:draft')).toBeNull()
  })

  it('restores a saved local draft when opening a new message', () => {
    localStorage.setItem(
      'simplemail:draft',
      JSON.stringify({ mode: 'new', to: '', cc: '', subject: 'Saved', text: 'Restored body', attachments: [] })
    )
    useStore.setState({ compose: null })
    useStore.getState().openCompose()
    expect(useStore.getState().compose?.text).toBe('Restored body')
  })
})
