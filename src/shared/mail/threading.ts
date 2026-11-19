/** Stable conversation key: first References root, else In-Reply-To, else Message-ID. */
export function threadKeyFor(input: {
  messageId?: string
  inReplyTo?: string
  references?: string[]
}): string {
  const clean = (value: string | undefined): string =>
    (value ?? '').trim().replace(/^<|>$/g, '').toLowerCase()
  const root = (input.references ?? []).map(clean).find(Boolean)
  return root || clean(input.inReplyTo) || clean(input.messageId)
}

export interface ThreadGroup<T> {
  key: string
  /** Oldest first so an expanded conversation reads like a conversation. */
  messages: T[]
  latest: T
}

export interface ThreadableMessage {
  uid: number
  messageId: string
  date: number
  folderPath: string
  threadKey?: string
}

/** Group summaries into conversations, newest conversation first. */
export function groupThreads<T extends ThreadableMessage>(messages: T[]): Array<ThreadGroup<T>> {
  const groups = new Map<string, T[]>()
  for (const message of messages) {
    const key = message.threadKey || threadKeyFor({ messageId: message.messageId })
    const list = groups.get(key)
    if (list) list.push(message)
    else groups.set(key, [message])
  }
  const result: Array<ThreadGroup<T>> = []
  for (const [key, list] of groups) {
    list.sort((a, b) => a.date - b.date || a.uid - b.uid)
    result.push({ key, messages: list, latest: list[list.length - 1] })
  }
  result.sort((a, b) => b.latest.date - a.latest.date || b.latest.uid - a.latest.uid)
  return result
}

/**
 * A conversation row is a single item that selects every message in the
 * thread, including cross-folder members. Selecting a collapsed thread is
 * therefore one checkbox and one batch action, not one action per message.
 */
export function threadSelection<T extends ThreadableMessage>(group: ThreadGroup<T>): T[] {
  return group.messages
}
