import { ImapFlow } from 'imapflow'
import type {
  Capabilities,
  MailAuth,
  MailProvider,
  MailboxState,
  MessageFlags,
  RemoteFolder,
  RemoteHeader,
  RemoteMessage
} from '@shared/types'
import { normalizeRemoteFolders, toRemoteFolder } from '@shared/mail/folder-map'
import { buildUidSet } from '@shared/mail/imap-command'
import { addressesToText } from '@shared/mail/addresses'
import { headerValue, type HeaderMap } from '@shared/mail/headers'
import { parseHeaderBlock, parseRawMessage, snippetOf, structureHasAttachments, type BodyNode } from './mime'
import type { Endpoint } from './endpoints'

export class MailAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MailAuthError'
  }
}

function flagsFromSet(flags: Set<string> | undefined): MessageFlags {
  const set = flags ?? new Set<string>()
  return {
    seen: set.has('\\Seen'),
    flagged: set.has('\\Flagged'),
    answered: set.has('\\Answered'),
    deleted: set.has('\\Deleted'),
    draft: set.has('\\Draft'),
    junk: set.has('$Junk') || set.has('Junk'),
    notJunk: set.has('$NotJunk') || set.has('NotJunk')
  }
}

function addresses(list: Array<{ name?: string; address?: string }> | undefined): Array<{ name?: string; address: string }> {
  if (!list) return []
  return list
    .filter((a) => a.address)
    .map((a) => (a.name ? { name: a.name, address: a.address as string } : { address: a.address as string }))
}

function dateValue(value: Date | string | undefined): number {
  if (!value) return 0
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.getTime() : 0
}

/**
 * imapflow adapter (MAIL-01..05). Uses XOAUTH2/OAUTHBEARER for OAuth accounts
 * and LOGIN/PLAIN for password accounts; non-secure ports require STARTTLS.
 */
export class ImapProvider implements MailProvider {
  private client: ImapFlow | null = null
  private selected: string | null = null
  private closing = false
  private connectionLost?: () => void
  private caps: Capabilities = {
    move: false,
    uidplus: false,
    condstore: false,
    idle: false,
    keywords: false,
    authMechanisms: []
  }

  constructor(
    private readonly endpoint: Endpoint,
    private readonly logger?: { info(msg: string, meta?: Record<string, unknown>): void; warn(msg: string, meta?: Record<string, unknown>): void }
  ) {}

  getCapabilities(): Capabilities {
    return { ...this.caps }
  }

  onConnectionLost(handler: () => void): void {
    this.connectionLost = handler
  }

  async connect(auth: MailAuth): Promise<Capabilities> {
    this.closing = false
    const client = new ImapFlow({
      host: this.endpoint.host,
      port: this.endpoint.port,
      secure: this.endpoint.secure,
      auth:
        auth.authType === 'password'
          ? { user: auth.username || auth.email, pass: auth.accessToken }
          : { user: auth.email, accessToken: auth.accessToken },
      logger: false,
      clientInfo: { name: 'SimpleMail', version: '0.1.0' },
      tls: { rejectUnauthorized: process.env.SIMPLEMAIL_ALLOW_INSECURE_TLS !== '1' },
      doSTARTTLS: this.endpoint.requireTls === true,
      disableAutoIdle: false,
      socketTimeout: 120_000
    })
    client.on('error', (err) => this.logger?.warn('IMAP connection error', { reason: String(err) }))
    client.on('close', () => {
      if (!this.closing && this.client === client) this.connectionLost?.()
    })
    try {
      await client.connect()
    } catch (err) {
      const anyErr = err as { authenticationFailed?: boolean; responseText?: string; message?: string }
      if (anyErr.authenticationFailed) {
        throw new MailAuthError(
          `IMAP authentication failed${anyErr.responseText ? `: ${anyErr.responseText}` : ''}`
        )
      }
      throw err
    }
    this.client = client
    this.selected = null
    const caps = client.capabilities ?? new Map<string, boolean | number>()
    this.caps = {
      move: caps.has('MOVE'),
      uidplus: caps.has('UIDPLUS'),
      condstore: caps.has('CONDSTORE'),
      idle: caps.has('IDLE'),
      keywords: true,
      authMechanisms: [...caps.keys()].filter((k) => k.startsWith('AUTH='))
    }
    return { ...this.caps }
  }

  private require(): ImapFlow {
    if (!this.client) throw new Error('IMAP client is not connected')
    return this.client
  }

  private async select(path: string): Promise<void> {
    const client = this.require()
    if (this.selected === path) return
    await client.mailboxOpen(path)
    this.selected = path
  }

  async listFolders(): Promise<RemoteFolder[]> {
    const client = this.require()
    const list = await client.list()
    return normalizeRemoteFolders(
      list.map((entry) => {
        const attributes = [...(entry.flags ?? [])]
        if (entry.specialUse) attributes.push(entry.specialUse)
        return toRemoteFolder(entry.path, entry.delimiter ?? '/', attributes)
      })
    )
  }

  async createFolder(path: string): Promise<void> {
    await this.require().mailboxCreate(path)
  }

  async renameFolder(path: string, newPath: string): Promise<void> {
    await this.require().mailboxRename(path, newPath)
  }

  async deleteFolder(path: string): Promise<void> {
    await this.require().mailboxDelete(path)
  }

  async mailboxState(path: string): Promise<MailboxState> {
    const client = this.require()
    const status = await client.status(path, {
      messages: true,
      uidNext: true,
      uidValidity: true,
      highestModseq: true,
      unseen: true
    })
    if (!status) throw new Error(`Could not read mailbox state for ${path}`)
    return {
      path,
      uidValidity: Number(status.uidValidity ?? 0),
      uidNext: Number(status.uidNext ?? 1),
      highestModSeq: status.highestModseq == null ? undefined : Number(status.highestModseq),
      exists: Number(status.messages ?? 0)
    }
  }

  async fetchHeaders(path: string, fromUid: number, toUid: number): Promise<RemoteHeader[]> {
    return this.fetchHeaderSet(path, `${fromUid}:${toUid}`)
  }

  async fetchHeadersByUids(path: string, uids: number[]): Promise<RemoteHeader[]> {
    const set = buildUidSet(uids)
    if (!set) return []
    return this.fetchHeaderSet(path, set)
  }

  async listUids(path: string): Promise<number[]> {
    await this.select(path)
    const messages = await this.require().fetchAll('1:*', { uid: true }, { uid: true })
    return messages.map((message) => message.uid)
  }

  private async fetchHeaderSet(path: string, set: string): Promise<RemoteHeader[]> {
    await this.select(path)
    const client = this.require()
    const messages = await client.fetchAll(
      set,
      {
        uid: true,
        envelope: true,
        flags: true,
        size: true,
        internalDate: true,
        bodyStructure: true,
        headers: [
          'message-id',
          'in-reply-to',
          'references',
          'list-id',
          'list-unsubscribe',
          'list-unsubscribe-post',
          'authentication-results',
          'reply-to',
          'from',
          'to',
          'cc',
          'subject',
          'date',
          'x-spam-flag',
          'x-spam-status',
          'precedence',
          'auto-submitted',
          'x-mailer'
        ]
      },
      { uid: true }
    )
    return messages.map((message) => {
      const envelope = message.envelope ?? {}
      const headers: HeaderMap = message.headers ? parseHeaderBlock(message.headers) : {}
      const referencesRaw = headerValue(headers, 'references') ?? ''
      const references = referencesRaw.split(/\s+/).filter(Boolean)
      const bodyStructure = message.bodyStructure as BodyNode | undefined
      const from = addresses(envelope.from)
      const to = addresses(envelope.to)
      const cc = addresses(envelope.cc)
      return {
        uid: message.uid,
        messageId: (envelope.messageId ?? headerValue(headers, 'message-id') ?? '').replace(/^<|>$/g, ''),
        subject: envelope.subject ?? headerValue(headers, 'subject') ?? '',
        from,
        to,
        cc,
        date: dateValue(envelope.date ?? message.internalDate),
        size: message.size ?? 0,
        flags: flagsFromSet(message.flags),
        hasAttachments: structureHasAttachments(bodyStructure),
        snippet: snippetOf(undefined, undefined),
        inReplyTo: (envelope.inReplyTo ?? headerValue(headers, 'in-reply-to'))?.replace(/^<|>$/g, ''),
        references,
        headers
      }
    })
  }

  async fetchMessage(path: string, uid: number): Promise<RemoteMessage> {
    await this.select(path)
    const client = this.require()
    const message = await client.fetchOne(uid, { uid: true, source: true, flags: true, internalDate: true }, { uid: true })
    if (!message || !message.source) throw new Error(`Message ${uid} not found in ${path}`)
    const parsed = await parseRawMessage(message.source, {
      uid,
      flags: flagsFromSet(message.flags),
      folderPath: path
    })
    return parsed
  }

  async setFlags(path: string, uids: number[], flags: Partial<MessageFlags>): Promise<void> {
    await this.select(path)
    const client = this.require()
    const range = buildUidSet(uids)
    if (!range) return
    const add: string[] = []
    const remove: string[] = []
    const map: Array<[keyof MessageFlags, string]> = [
      ['seen', '\\Seen'],
      ['flagged', '\\Flagged'],
      ['answered', '\\Answered'],
      ['deleted', '\\Deleted'],
      ['draft', '\\Draft'],
      ['junk', '$Junk'],
      ['notJunk', '$NotJunk']
    ]
    for (const [key, imapFlag] of map) {
      const value = flags[key]
      if (value === true) add.push(imapFlag)
      else if (value === false) remove.push(imapFlag)
    }
    if (add.length) await client.messageFlagsAdd(range, add, { uid: true })
    if (remove.length) await client.messageFlagsRemove(range, remove, { uid: true })
  }

  async addKeywords(path: string, uids: number[], keywords: string[]): Promise<void> {
    await this.select(path)
    const range = buildUidSet(uids)
    if (range && keywords.length) await this.require().messageFlagsAdd(range, keywords, { uid: true })
  }

  async removeKeywords(path: string, uids: number[], keywords: string[]): Promise<void> {
    await this.select(path)
    const range = buildUidSet(uids)
    if (range && keywords.length) await this.require().messageFlagsRemove(range, keywords, { uid: true })
  }

  async move(path: string, uids: number[], target: string): Promise<{ copyUidMap?: Array<[number, number]> }> {
    await this.select(path)
    const range = buildUidSet(uids)
    const result = await this.require().messageMove(range, target, { uid: true })
    return { copyUidMap: result && result.uidMap ? [...result.uidMap.entries()] : undefined }
  }

  async copy(path: string, uids: number[], target: string): Promise<{ copyUidMap?: Array<[number, number]> }> {
    await this.select(path)
    const range = buildUidSet(uids)
    const result = await this.require().messageCopy(range, target, { uid: true })
    return { copyUidMap: result && result.uidMap ? [...result.uidMap.entries()] : undefined }
  }

  async expungeUids(path: string, uids: number[]): Promise<void> {
    await this.select(path)
    const range = buildUidSet(uids)
    if (!range) return
    await this.require().messageDelete(range, { uid: true })
  }

  async markAllSeen(path: string): Promise<void> {
    const state = await this.mailboxState(path)
    if (state.exists === 0) return
    await this.select(path)
    await this.require().messageFlagsAdd('1:*', ['\\Seen'])
  }

  async emptyMailbox(path: string): Promise<number> {
    const state = await this.mailboxState(path)
    if (state.exists === 0) return 0
    await this.select(path)
    await this.require().messageDelete('1:*')
    this.selected = null
    return state.exists
  }

  async append(path: string, raw: Uint8Array, flags?: string[]): Promise<{ uid?: number }> {
    const client = this.require()
    const result = await client.append(path, Buffer.from(raw), flags)
    return { uid: result && typeof result === 'object' && 'uid' in result ? result.uid : undefined }
  }

  async idle(path: string, onEvent: () => void): Promise<{ stop(): Promise<void> }> {
    await this.select(path)
    const client = this.require()
    const handler = (): void => onEvent()
    client.on('exists', handler)
    // imapflow keeps the connection in IDLE automatically between commands.
    return {
      stop: async () => {
        client.off('exists', handler)
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true
    const client = this.client
    this.client = null
    this.selected = null
    if (!client) return
    try {
      await client.logout()
    } catch {
      try {
        client.close()
      } catch {
        /* ignore */
      }
    }
  }
}

export { addressesToText, flagsFromSet }
