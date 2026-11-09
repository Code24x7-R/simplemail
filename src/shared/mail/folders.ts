import type { Folder } from '../types'

/** Pure validation/naming helpers for folder (label) CRUD. */
export interface FolderNameCheck {
  ok: boolean
  name?: string
  error?: string
}

export function validateFolderName(raw: string, delimiter: string): FolderNameCheck {
  const name = (raw ?? '').trim()
  if (!name) return { ok: false, error: 'Enter a folder name.' }
  if (name.length > 120) return { ok: false, error: 'Folder names are limited to 120 characters.' }
  if (name === '.' || name === '..') return { ok: false, error: 'That name is not allowed.' }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    return { ok: false, error: 'Folder names cannot contain control characters.' }
  }
  if (name.includes(delimiter)) {
    return { ok: false, error: 'Use “New subfolder” to nest folders; a name cannot contain the hierarchy separator.' }
  }
  if (name.startsWith('.') || name.endsWith('.')) {
    return { ok: false, error: 'Folder names cannot start or end with a dot.' }
  }
  return { ok: true, name }
}

export function folderPath(parentPath: string | undefined, name: string, delimiter: string): string {
  const parent = (parentPath ?? '').trim()
  return parent ? `${parent}${delimiter}${name}` : name
}

export function folderParent(path: string, delimiter: string): string {
  const index = path.lastIndexOf(delimiter)
  return index >= 0 ? path.slice(0, index) : ''
}

export function folderLeaf(path: string, delimiter: string): string {
  const index = path.lastIndexOf(delimiter)
  return index >= 0 ? path.slice(index + 1) : path
}

export function isProtectedFolder(folder: Pick<Folder, 'specialUse'>): boolean {
  return folder.specialUse !== 'none'
}

export function isPathInside(path: string, parent: string, delimiter: string): boolean {
  return path === parent || path.startsWith(`${parent}${delimiter}`)
}

export function findCaseInsensitive(paths: string[], path: string): string | undefined {
  const lower = path.toLowerCase()
  return paths.find((candidate) => candidate.toLowerCase() === lower)
}
