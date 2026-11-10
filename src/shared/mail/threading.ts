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
