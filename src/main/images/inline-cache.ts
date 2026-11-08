interface Entry {
  contentType: string
  bytes: Uint8Array
  size: number
}

/**
 * Bounded in-memory cache for inline (cid:) images resolved by the
 * simplemail-img protocol. Cleared on account removal / cache clear.
 */
export class InlineImageCache {
  private readonly map = new Map<string, Entry>()
  private total = 0

  constructor(
    private readonly maxEntries = 300,
    private readonly maxBytes = 50 * 1024 * 1024
  ) {}

  put(key: string, contentType: string, bytes: Uint8Array): void {
    const existing = this.map.get(key)
    if (existing) this.total -= existing.size
    this.map.delete(key)
    const entry = { contentType, bytes, size: bytes.length }
    this.map.set(key, entry)
    this.total += entry.size
    while (this.map.size > this.maxEntries || this.total > this.maxBytes) {
      const oldest = this.map.keys().next().value as string | undefined
      if (oldest === undefined) break
      const removed = this.map.get(oldest)
      if (removed) this.total -= removed.size
      this.map.delete(oldest)
    }
  }

  get(key: string): Entry | null {
    const entry = this.map.get(key)
    if (!entry) return null
    this.map.delete(key)
    this.map.set(key, entry)
    return entry
  }

  clear(): void {
    this.map.clear()
    this.total = 0
  }

  get size(): number {
    return this.map.size
  }
}
