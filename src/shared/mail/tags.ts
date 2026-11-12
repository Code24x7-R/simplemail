/**
 * Tag naming rules shared by the IPC schema, repository and renderer.
 * Tags are local metadata: they never change IMAP keywords or Gmail labels.
 */

export const MAX_TAG_LENGTH = 40
export const MAX_TAGS_PER_MESSAGE = 20

/** Collapses whitespace and rejects control characters; returns null if unusable. */
export function normalizeTag(input: string): string | null {
  const collapsed = String(input)
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return null
  if (collapsed.length > MAX_TAG_LENGTH) return collapsed.slice(0, MAX_TAG_LENGTH).trim()
  return collapsed
}

/** Normalizes, removes case-insensitive duplicates and caps the list size. */
export function normalizeTags(input: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of input) {
    const tag = normalizeTag(raw)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length >= MAX_TAGS_PER_MESSAGE) break
  }
  return out
}
