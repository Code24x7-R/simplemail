import { describe, expect, it } from 'vitest'
import {
  findCaseInsensitive,
  folderLeaf,
  folderParent,
  folderPath,
  isPathInside,
  isProtectedFolder,
  validateFolderName
} from '@shared/mail/folders'

describe('folder name validation', () => {
  it('accepts ordinary names and trims them', () => {
    expect(validateFolderName('  Projects  ', '/')).toEqual({ ok: true, name: 'Projects' })
    expect(validateFolderName('Receipts 2025', '/')).toEqual({ ok: true, name: 'Receipts 2025' })
  })

  it('rejects empty, control characters, separators and dot names', () => {
    expect(validateFolderName('   ', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('a\u0000b', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('a/b', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('.', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('..', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('.hidden', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('trailing.', '/')).toMatchObject({ ok: false })
    expect(validateFolderName('x'.repeat(121), '/')).toMatchObject({ ok: false })
  })

  it('builds paths and identifies parents/leaves', () => {
    expect(folderPath(undefined, 'Projects', '/')).toBe('Projects')
    expect(folderPath('Projects', '2025', '/')).toBe('Projects/2025')
    expect(folderParent('Projects/2025', '/')).toBe('Projects')
    expect(folderLeaf('Projects/2025', '/')).toBe('2025')
    expect(isPathInside('Projects/2025', 'Projects', '/')).toBe(true)
    expect(isPathInside('Projects2/2025', 'Projects', '/')).toBe(false)
    expect(findCaseInsensitive(['Inbox', 'Projects'], 'projects')).toBe('Projects')
  })

  it('protects system folders from rename/delete', () => {
    expect(isProtectedFolder({ specialUse: 'inbox' })).toBe(true)
    expect(isProtectedFolder({ specialUse: 'trash' })).toBe(true)
    expect(isProtectedFolder({ specialUse: 'none' })).toBe(false)
  })
})
