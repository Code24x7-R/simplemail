import type { Folder } from '../types'
import { folderSortOrder } from './folder-map'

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

export interface FolderTreeRow {
  folder: Folder
  depth: number
  hasChildren: boolean
}

function compareFolders(a: Folder, b: Folder): number {
  const order = folderSortOrder(a.specialUse) - folderSortOrder(b.specialUse)
  if (order !== 0) return order
  return a.name.localeCompare(b.name) || a.path.localeCompare(b.path)
}

/**
 * Converts the flat IMAP folder list into stable parent→child order. Duplicate
 * leaf names under different parents stay distinct because `depth` is rendered
 * as indentation. Cyclic/orphaned paths are still emitted once at depth 0.
 */
export function folderTreeRows(
  folders: readonly Folder[],
  collapsed: ReadonlySet<string> = new Set()
): FolderTreeRow[] {
  const byPath = new Map(folders.map((folder) => [folder.path, folder]))
  const roots: Folder[] = []
  const children = new Map<string, Folder[]>()
  for (const folder of folders) {
    const parent = folderParent(folder.path, folder.delimiter)
    if (parent && byPath.has(parent) && parent !== folder.path) {
      const list = children.get(parent) ?? []
      list.push(folder)
      children.set(parent, list)
    } else {
      roots.push(folder)
    }
  }
  roots.sort(compareFolders)
  for (const list of children.values()) list.sort(compareFolders)

  const rows: FolderTreeRow[] = []
  const seen = new Set<string>()
  const hideSubtree = (folder: Folder): void => {
    for (const child of children.get(folder.path) ?? []) {
      if (seen.has(child.path)) continue
      seen.add(child.path)
      hideSubtree(child)
    }
  }
  const visit = (folder: Folder, depth: number): void => {
    if (seen.has(folder.path)) return
    seen.add(folder.path)
    const kids = children.get(folder.path) ?? []
    rows.push({ folder, depth, hasChildren: kids.length > 0 })
    if (collapsed.has(folder.path)) {
      hideSubtree(folder)
      return
    }
    for (const child of kids) visit(child, depth + 1)
  }
  for (const root of roots) visit(root, 0)
  for (const folder of [...folders].sort(compareFolders)) {
    if (!seen.has(folder.path)) visit(folder, 0)
  }
  return rows
}
