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

/** Special-use mapping with a documented by-name fallback (MAIL-02). */
export function mapSpecialUse(path: string, name: string, attributes: string[]): SpecialUse {
  for (const attr of attributes) {
    const hit = ATTRIBUTE_MAP[attr.toLowerCase()]
    if (hit) return hit
  }
  const leaf = name || path.split(/[/.]/).pop() || path
  for (const [re, use] of NAME_FALLBACKS) {
    if (re.test(leaf.trim())) return use
  }
  return 'none'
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
    specialUse: mapSpecialUse(path, name, attributes)
  }
}

export function findSpecialUse(folders: RemoteFolder[], use: SpecialUse): RemoteFolder | undefined {
  return folders.find((f) => f.specialUse === use)
}

/** Conventional archive folder name when the server exposes none. */
export function archiveFolderName(folders: RemoteFolder[]): string | null {
  const hit = folders.find((f) => f.specialUse === 'archive')
  return hit ? hit.path : null
}

export function junkFolderName(folders: RemoteFolder[]): string | null {
  const hit = folders.find((f) => f.specialUse === 'junk')
  if (hit) return hit.path
  const byName = folders.find((f) => NAME_FALLBACKS[5][0].test(f.name))
  return byName ? byName.path : null
}
