import { describe, expect, it } from 'vitest'
import { collectPstFolders, readFolderItems, type FolderRecord } from '@main/pst/extractor-reader'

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
    moveChildCursorTo: () => {
      index = 0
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

  it('does not throw when the root or folder list is malformed', () => {
    expect(collectPstFolders(null).warnings).toEqual(['The PST root folder could not be read.'])
    const bad = { displayName: 'Bad', getSubFolders: () => 'not-an-array' }
    const result = collectPstFolders(bad)
    expect(result.folders.map((f) => f.path)).toEqual(['Bad'])
    expect(result.warnings[0]).toContain('folder list could not be read')
  })
})
