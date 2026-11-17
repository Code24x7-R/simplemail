import type { RemoteFolder, SpecialUse } from '../types'

const ATTRIBUTE_MAP: Record<string, SpecialUse> = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\trash': 'trash',
  '\\archive': 'archive',
  '\\all': 'archive',
  '\\junk': 'junk'
}

const NAME_FALLBACKS: Array<[RegExp, SpecialUse]> = [
  [/^inbox$/i, 'inbox'],
  [/^(sent|sent items|sent mail|sent messages)$/i, 'sent'],
  [/^(drafts|draft)$/i, 'drafts'],
  [/^(trash|deleted items|deleted messages|bin)$/i, 'trash'],
  [/^(archive|archives|all mail)$/i, 'archive'],
  [/^(junk|junk e-?mail|spam|bulk mail)$/i, 'junk']
]

const SPECIAL_ORDER: SpecialUse[] = ['inbox', 'sent', 'drafts', 'archive', 'junk', 'trash', 'none']

/** Special use carried by an explicit IMAP attribute (MAIL-02). */
export function specialUseFromAttributes(attributes: readonly string[]): SpecialUse | null {
  for (const attr of attributes) {
    const hit = ATTRIBUTE_MAP[attr.toLowerCase()]
    if (hit) return hit
  }
  return null
}

/** Documented by-name fallback for servers without SPECIAL-USE attributes. */
export function specialUseFromName(name: string): SpecialUse | null {
  const leaf = name.trim()
  for (const [re, use] of NAME_FALLBACKS) {
    if (re.test(leaf)) return use
  }
  return null
}

/**
 * Single-folder special-use mapping. Header LIST results should go through
 * normalizeRemoteFolders so a user label named "Archive" cannot claim the
 * system Archive slot alongside the real folder.
 */
export function mapSpecialUse(path: string, name: string, attributes: string[]): SpecialUse {
  const explicit = specialUseFromAttributes(attributes)
  if (explicit) return explicit
  const leaf = name || path.split(/[/.]/).pop() || path
  return specialUseFromName(leaf) ?? 'none'
}

export function toRemoteFolder(
  path: string,
  delimiter: string,
  attributes: string[] = []
): RemoteFolder {
  const name = path.split(delimiter).pop() || path
  return {
    path,
    name,
    delimiter,
    attributes,
    specialUse: specialUseFromAttributes(attributes) ?? 'none'
  }
}

function folderDepth(folder: RemoteFolder): number {
  return folder.path.split(folder.delimiter).length
}

function isNoselect(folder: RemoteFolder): boolean {
  return folder.attributes.some((attribute) => attribute.toLowerCase() === '\noselect')
}

/**
 * Canonicalizes a LIST response:
 *  - root INBOX is case-insensitive and always stored as `INBOX`;
 *  - duplicate paths are merged;
 *  - SPECIAL-USE attributes win, and at most one folder gets each special use;
 *  - the name fallback only fills a still-missing use, preferring a shallow,
 *    selectable folder.
 * This prevents duplicate system labels (for example a user label named
 * "Archive" next to Gmail's `[Gmail]/All Mail`) and duplicate INBOX rows.
 */
export function normalizeRemoteFolders(folders: readonly RemoteFolder[]): RemoteFolder[] {
  const byPath = new Map<string, RemoteFolder>()
  for (const raw of folders) {
    const path = /^inbox$/i.test(raw.path) ? 'INBOX' : raw.path
    const name = path.split(raw.delimiter).pop() || path
    const existing = byPath.get(path)
    if (!existing) {
      byPath.set(path, { ...raw, path, name, specialUse: 'none' })
    } else {
      existing.attributes = [...new Set([...existing.attributes, ...raw.attributes])]
      existing.specialUse = specialUseFromAttributes(existing.attributes) ?? 'none'
    }
  }

  const normalized = [...byPath.values()]
  const assigned = new Set<SpecialUse>()
  const explicit = new Set<string>()
  const explicitCandidates = normalized
    .filter((folder) => specialUseFromAttributes(folder.attributes))
    .sort((a, b) => folderDepth(a) - folderDepth(b) || a.path.localeCompare(b.path))
  for (const folder of explicitCandidates) {
    explicit.add(folder.path)
    const use = specialUseFromAttributes(folder.attributes)
    if (use && !assigned.has(use)) {
      folder.specialUse = use
      assigned.add(use)
    } else {
      // A second folder claiming the same system slot stays a normal folder.
      folder.specialUse = 'none'
    }
  }

  const fallbackCandidates = normalized
    .filter((folder) => !explicit.has(folder.path) && !isNoselect(folder))
    .sort((a, b) => folderDepth(a) - folderDepth(b) || a.path.localeCompare(b.path))
  for (const folder of fallbackCandidates) {
    const use = specialUseFromName(folder.name)
    if (!use || assigned.has(use)) continue
    folder.specialUse = use
    assigned.add(use)
  }
  return normalized
}

export function findSpecialUse(folders: RemoteFolder[], use: SpecialUse): RemoteFolder | undefined {
  return folders.find((f) => f.specialUse === use)
}

/** Conventional archive folder name when the server exposes none. */
export function archiveFolderName(folders: RemoteFolder[]): string | null {
  const hit = findSpecialUse(folders, 'archive')
  if (hit) return hit.path
  const byName = folders.find((f) => specialUseFromName(f.name) === 'archive')
  return byName ? byName.path : null
}

export function junkFolderName(folders: RemoteFolder[]): string | null {
  const hit = findSpecialUse(folders, 'junk')
  if (hit) return hit.path
  const byName = folders.find((f) => specialUseFromName(f.name) === 'junk')
  return byName ? byName.path : null
}

export function folderSortOrder(use: SpecialUse): number {
  const index = SPECIAL_ORDER.indexOf(use)
  return index >= 0 ? index : SPECIAL_ORDER.length
}
