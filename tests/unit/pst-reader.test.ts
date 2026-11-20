import { describe, expect, it, vi } from 'vitest'
import {
  ExtractorPstReader,
  collectPstFolders,
  isNonMailOrInternalFolder,
  pstFormatForFileType,
  readFolderItems,
  type FolderRecord
} from '@main/pst/extractor-reader'
import { isDefaultExcludedPstFolder, isMailFolderContainerClass } from '@shared/pst/folders'
import {
  PST_WORKER_MEMORY_LIMIT_BYTES,
  pstWorkerMemoryBytes,
  pstWorkerMemoryLimitMessage,
  pstWorkerTimeoutMessage,
  pstWorkerUnresponsiveMessage
} from '@main/pst/worker-policy'

const BTREE_ERROR = 'PSTFile :: findBtreeItem Unable to find 8750 is desc: true'

function node(name: string, options: {
  children?: unknown[]
  childrenError?: Error
  messages?: unknown[]
  messagesError?: Error
} = {}): unknown {
  let index = 0
  return {
    displayName: name,
    getSubFolders: () => {
      if (options.childrenError) throw options.childrenError
      return options.children ?? []
    },
    moveChildCursorTo: (newIndex = 0) => {
      index = newIndex
    },
    getNextChild: () => {
      if (options.messagesError) {
        if (index >= (options.messages?.length ?? 0)) throw options.messagesError
        return options.messages?.[index++]
      }
      return options.messages?.[index++] ?? null
    }
  }
}

describe('PST folder traversal resilience (PST-12)', () => {
  it('keeps sibling folders when one branch has a broken B-tree node', () => {
    const goodChild = node('Good child')
    const broken = node('Broken', { childrenError: new Error(BTREE_ERROR) })
    const root = node('Root', { children: [node('Good', { children: [goodChild] }), broken, node('After')] })
    const result = collectPstFolders(root)
    expect(result.folders.map((f) => f.path)).toEqual([
      'Root',
      'Root/Good',
      'Root/Good/Good child',
      'Root/Broken',
      'Root/After'
    ])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('Root/Broken: subfolders could not be read')
    expect(result.warnings[0]).toContain('findBtreeItem')
  })

  it('keeps items read before an inconsistent index node and records a warning', () => {
    const folder = node('Inbox', { messages: [{ descriptorNodeId: 1 }, { descriptorNodeId: 2 }], messagesError: new Error(BTREE_ERROR) })
    const record: FolderRecord = { path: 'Inbox', name: 'Inbox', depth: 0, folder }
    const result = readFolderItems(record)
    expect(result.items.map((i) => i.uid)).toEqual([1, 2])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('Inbox: reading stopped after 2 item(s)')
    expect(result.warnings[0]).toContain('findBtreeItem')
    // A second read is cached and cannot duplicate warnings.
    expect(readFolderItems(record).warnings).toEqual([])
  })

  it('reads bounded message pages instead of the whole folder', () => {
    const messages = Array.from({ length: 100 }, (_, i) => ({ descriptorNodeId: i + 1 }))
    const record: FolderRecord = {
      path: 'Inbox',
      name: 'Inbox',
      depth: 0,
      folder: node('Inbox', { messages })
    }
    const reader = new ExtractorPstReader() as unknown as {
      readPage: (record: FolderRecord, offset: number, limit: number) => Array<{ uid: number }>
    }
    expect(reader.readPage(record, 40, 10).map((item) => item.uid)).toEqual([
      41, 42, 43, 44, 45, 46, 47, 48, 49, 50
    ])
    expect(reader.readPage(record, 95, 10).map((item) => item.uid)).toEqual([96, 97, 98, 99, 100])
  })

  it('reads children when the stored content count is stale and skips placeholder rows', () => {
    let cursor = 0
    const children: Array<{ descriptorNodeId: number } | null> = [
      { descriptorNodeId: 101 },
      null,
      { descriptorNodeId: 103 }
    ]
    const folder = {
      displayName: 'Inbox',
      contentCount: 0,
      emailsTable: { rowCount: 3 },
      initEmailsTable: () => undefined,
      moveChildCursorTo: (next: number) => {
        cursor = next
      },
      getNextChild: () => {
        const child = children[cursor]
        if (!child) return null
        cursor += 1
        return child
      },
      get currentEmailIndex() {
        return cursor
      }
    }
    const record: FolderRecord = { path: 'Inbox', name: 'Inbox', depth: 0, folder }
    expect(readFolderItems(record).items.map((item) => item.uid)).toEqual([101, 103])

    const paged = new ExtractorPstReader() as unknown as {
      readPage: (record: FolderRecord, offset: number, limit: number) => Array<{ uid: number }>
    }
    const pagedRecord: FolderRecord = { ...record, items: undefined, rows: [0, 2] }
    pagedRecord.folder = {
      ...folder,
      moveChildCursorTo: (next: number) => {
        cursor = next
      }
    }
    cursor = 0
    expect(paged.readPage(pagedRecord, 1, 1).map((item) => item.uid)).toEqual([103])
  })

  it('does not read attachment content for list summaries', async () => {
    const readCompletely = vi.fn()
    const messageNode = {
      descriptorNodeId: 1,
      messageClass: 'IPM.Note',
      subject: 'Summary only',
      senderName: 'Alice',
      senderEmailAddress: 'alice@test.test',
      numberOfRecipients: 0,
      numberOfAttachments: 1,
      getAttachment: () => ({
        longFilename: 'video.mp4',
        mimeTag: 'video/mp4',
        filesize: 1234,
        fileInputStream: { readCompletely }
      })
    }
    let emitted = false
    const folder = {
      displayName: 'Inbox',
      moveChildCursorTo: () => undefined,
      getNextChild: () => {
        if (emitted) return null
        emitted = true
        return messageNode
      }
    }
    const record: FolderRecord = { path: 'Inbox', name: 'Inbox', depth: 0, folder }
    const reader = new ExtractorPstReader() as unknown as {
      folderRecords: FolderRecord[]
      listMessages: (path: string, offset: number, limit: number) => Promise<Array<{ hasAttachments: boolean }>>
      toRaw: (node: unknown, uid: number, path: string, content: boolean) => { attachments: Array<{ filename: string; size: number }> }
    }
    reader.folderRecords = [record]
    const page = await reader.listMessages('Inbox', 0, 1)
    expect(page[0].hasAttachments).toBe(true)
    expect(readCompletely).not.toHaveBeenCalled()

    const raw = reader.toRaw(messageNode, 1, 'Inbox', true)
    expect(raw.attachments[0]).toMatchObject({ filename: 'video.mp4', size: 1234 })
    expect(readCompletely).toHaveBeenCalledTimes(1)
  })

  it('classifies mail folders and default-excluded folders', () => {
    expect(isMailFolderContainerClass('IPF.Note')).toBe(true)
    expect(isMailFolderContainerClass('IPF.Imap')).toBe(true)
    expect(isMailFolderContainerClass('')).toBe(true)
    expect(isMailFolderContainerClass('IPF.Appointment')).toBe(false)
    expect(isMailFolderContainerClass('IPF.Contact')).toBe(false)
    expect(isMailFolderContainerClass('IPF.Note.OutlookHomepage')).toBe(false)
    expect(isDefaultExcludedPstFolder('Deleted Items')).toBe(true)
    expect(isDefaultExcludedPstFolder('Trash')).toBe(true)
    expect(isDefaultExcludedPstFolder('Sync Issues (This computer only)')).toBe(true)
    expect(isDefaultExcludedPstFolder('Conflicts')).toBe(true)
    expect(isDefaultExcludedPstFolder('Inbox')).toBe(false)
    expect(isDefaultExcludedPstFolder('Sent Items')).toBe(false)
  })

  it('does not throw when the root or folder list is malformed', () => {
    expect(collectPstFolders(null).warnings).toEqual(['The PST root folder could not be read.'])
    const bad = { displayName: 'Bad', getSubFolders: () => 'not-an-array' }
    const result = collectPstFolders(bad)
    expect(result.folders.map((f) => f.path)).toEqual(['Bad'])
    expect(result.warnings[0]).toContain('folder list could not be read')
  })

  it('does not warn about unreadable Outlook search/config folders', () => {
    const searchFolder = {
      displayName: 'SPAM Search Folder 2',
      containerClass: '',
      getSubFolders: () => {
        throw new Error(BTREE_ERROR)
      }
    }
    const processor = {
      displayName: 'ItemProcSearch',
      containerClass: 'Outlook.ItemProcessor',
      getSubFolders: () => {
        throw new Error(BTREE_ERROR)
      }
    }
    const root = node('Root', { children: [searchFolder, processor, node('Inbox')] })
    const result = collectPstFolders(root)
    expect(result.warnings).toEqual([])
    expect(result.skippedFolders).toHaveLength(2)
    expect(result.skippedFolders[0]).toContain('SPAM Search Folder 2')
    expect(result.skippedFolders[1]).toContain('ItemProcSearch')
    expect(result.folders.map((f) => f.path)).toEqual([
      'Root',
      'Root/SPAM Search Folder 2',
      'Root/ItemProcSearch',
      'Root/Inbox'
    ])
  })

  it('enforces PST worker memory and timeout policy', () => {
    const metrics = [
      { pid: 10, memory: { workingSetSize: 1024 } },
      { pid: 20, memory: { workingSetSize: 900_000 } }
    ]
    expect(pstWorkerMemoryBytes(metrics, 10)).toBe(1024 * 1024)
    expect(pstWorkerMemoryBytes(metrics, 20)).toBe(900_000 * 1024)
    expect(pstWorkerMemoryBytes(metrics, 30)).toBeNull()
    expect(pstWorkerMemoryLimitMessage(PST_WORKER_MEMORY_LIMIT_BYTES)).toContain('768 MB')
    expect(pstWorkerTimeoutMessage('reading a folder page', 30_000)).toContain('30 s')
    expect(pstWorkerUnresponsiveMessage()).toContain('heartbeat timeout')
  })

  it('recognises non-mail containers and maps PST formats', () => {
    expect(isNonMailOrInternalFolder({ containerClass: 'IPF.Appointment' }, 'Calendar')).toBe(true)
    expect(isNonMailOrInternalFolder({ containerClass: 'IPF.Contact' }, 'Contacts')).toBe(true)
    expect(isNonMailOrInternalFolder({ containerClass: 'IPF.Imap' }, 'Inbox')).toBe(false)
    expect(isNonMailOrInternalFolder({ containerClass: '' }, 'Top of Outlook data file')).toBe(false)
    expect(pstFormatForFileType(14)).toBe('ansi')
    expect(pstFormatForFileType(15)).toBe('ansi')
    expect(pstFormatForFileType(23)).toBe('unicode')
    expect(pstFormatForFileType(36)).toBe('unicode')
    expect(pstFormatForFileType(0)).toBe('unknown')
  })
})
