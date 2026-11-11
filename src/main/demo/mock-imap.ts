import { createServer, type Server, type Socket } from 'node:net'
import { simpleParser } from 'mailparser'
import type { AddressObject } from 'mailparser'

/**
 * Minimal protocol-level IMAP server used by integration tests and demo mode.
 * Supports the subset imapflow needs: auth (XOAUTH2/OAUTHBEARER), LIST, STATUS,
 * SELECT, FETCH (envelope, headers, body, flags, structure), STORE, SEARCH,
 * COPY/MOVE with COPYUID, EXPUNGE, IDLE, APPEND, CONDSTORE.
 */

export interface MockMessage {
  uid: number
  flags: Set<string>
  raw: Buffer
  internalDate: Date
  envelope?: string
  bodystructure?: string
  headerFields?: Map<string, string>
}

export interface MockMailbox {
  path: string
  delimiter: string
  specialUse?: string
  uidValidity: number
  messages: MockMessage[]
}

export interface MockImapOptions {
  user?: string
  token?: string
  mailboxes?: MockMailbox[]
  /** 'XOAUTH2' (default) or 'OAUTHBEARER' */
  mechanism?: 'XOAUTH2' | 'OAUTHBEARER'
  /** Advertise SASL-IR. */
  saslIr?: boolean
  /** Advertise MOVE. */
  move?: boolean
  /** Advertise UIDPLUS. */
  uidplus?: boolean
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function envelopeAddress(list: AddressObject | AddressObject[] | undefined): string {
  if (!list) return 'NIL'
  const groups = Array.isArray(list) ? list : [list]
  const entries: string[] = []
  for (const group of groups) {
    for (const a of group.value ?? []) {
      if ('group' in a && a.group) continue
      const address = (a as { address?: string }).address
      if (!address) continue
      const name = (a as { name?: string }).name
      const at = address.lastIndexOf('@')
      const mailbox = at >= 0 ? address.slice(0, at) : address
      const host = at >= 0 ? address.slice(at + 1) : ''
      entries.push(`(${name ? quote(name) : 'NIL'} NIL ${quote(mailbox)} ${quote(host)})`)
    }
  }
  return entries.length ? `(${entries.join('')})` : 'NIL'
}

function buildEnvelope(parsed: Awaited<ReturnType<typeof simpleParser>>): string {
  const date = parsed.date ? parsed.date.toUTCString() : 'NIL'
  return [
    `(${date === 'NIL' ? 'NIL' : quote(date)}`,
    quote(parsed.subject ?? ''),
    envelopeAddress(parsed.from),
    envelopeAddress(parsed.from),
    envelopeAddress(parsed.replyTo ?? parsed.from),
    envelopeAddress(parsed.to),
    envelopeAddress(parsed.cc),
    envelopeAddress(parsed.bcc),
    parsed.inReplyTo ? quote(parsed.inReplyTo) : 'NIL',
    parsed.messageId ? quote(parsed.messageId) : 'NIL',
    ')'
  ].join(' ')
}

function buildBodyStructure(parsed: Awaited<ReturnType<typeof simpleParser>>): string {
  const textPart = parsed.text
    ? `("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" ${Buffer.byteLength(parsed.text)} 1)`
    : null
  const htmlPart = parsed.html
    ? `("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "7BIT" ${Buffer.byteLength(parsed.html)} 1)`
    : null
  const textParts = [textPart, htmlPart].filter(Boolean)
  const parts: string[] = []
  if (textParts.length === 1) parts.push(textParts[0] as string)
  if (textParts.length > 1) parts.push(`(${textParts.join('')} "ALTERNATIVE" ("BOUNDARY" "alt") NIL NIL)`)
  for (const attachment of parsed.attachments ?? []) {
    const filename = attachment.filename ?? 'attachment'
    const type = (attachment.contentType ?? 'application/octet-stream').split('/')
    parts.push(
      `("${type[0].toUpperCase()}" "${type[1]?.toUpperCase() ?? 'OCTET-STREAM'}" ("NAME" ${quote(filename)}) NIL NIL "BASE64" ${attachment.size ?? 0} NIL ("ATTACHMENT" ("FILENAME" ${quote(filename)})) NIL)`
    )
  }
  if (!parts.length) return `("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 0 0)`
  if (parts.length === 1) return parts[0]
  return `(${parts.join('')} "MIXED" ("BOUNDARY" "mock") NIL NIL)`
}

async function prepare(message: MockMessage): Promise<MockMessage> {
  if (message.envelope) return message
  const parsed = await simpleParser(message.raw)
  message.envelope = buildEnvelope(parsed)
  message.bodystructure = buildBodyStructure(parsed)
  const headerEnd = message.raw.indexOf('\r\n\r\n')
  const headerBlock = message.raw.subarray(0, headerEnd >= 0 ? headerEnd : 0).toString('utf8')
  const map = new Map<string, string>()
  for (const line of headerBlock.split('\r\n')) {
    const idx = line.indexOf(':')
    if (idx > 0) map.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim())
  }
  message.headerFields = map
  return message
}

function tokenizeItems(input: string): string[] {
  const items: string[] = []
  let current = ''
  let depth = 0
  let inQuote = false
  for (const ch of input) {
    if (ch === '"') inQuote = !inQuote
    if (!inQuote) {
      if (ch === '(' || ch === '[') depth += 1
      if (ch === ')' || ch === ']') depth -= 1
      if (/\s/.test(ch) && depth === 0) {
        if (current) items.push(current)
        current = ''
        continue
      }
    }
    current += ch
  }
  if (current) items.push(current)
  return items
}

interface ConnectionState {
  authenticated: boolean
  selected: MockMailbox | null
  readOnly: boolean
  idling: boolean
  pendingLiteral: { tag: string; command: string; rest: string; bytes: number } | null
  pendingAuth: { tag: string } | null
}

export class MockImapServer {
  private server: Server | null = null
  private sockets = new Set<Socket>()
  connections = 0
  readonly mailboxes = new Map<string, MockMailbox>()
  lastAuthPayload: string | null = null
  commandLog: string[] = []
  private readonly options: Required<Pick<MockImapOptions, 'user' | 'token' | 'mechanism' | 'saslIr' | 'move' | 'uidplus'>>

  constructor(options: MockImapOptions = {}) {
    this.options = {
      user: options.user ?? 'demo@simplemail.test',
      token: options.token ?? 'demo-token',
      mechanism: options.mechanism ?? 'XOAUTH2',
      saslIr: options.saslIr ?? true,
      move: options.move ?? true,
      uidplus: options.uidplus ?? true
    }
    for (const mailbox of options.mailboxes ?? []) this.mailboxes.set(mailbox.path, mailbox)
  }

  addMailbox(path: string, specialUse?: string, uidValidity = 1): MockMailbox {
    const mailbox: MockMailbox = { path, delimiter: '/', specialUse, uidValidity, messages: [] }
    this.mailboxes.set(path, mailbox)
    return mailbox
  }

  async addMessage(mailboxPath: string, raw: string | Buffer, flags: string[] = [], date?: Date): Promise<MockMessage> {
    const mailbox = this.mailboxes.get(mailboxPath)
    if (!mailbox) throw new Error(`Unknown mock mailbox ${mailboxPath}`)
    const uid = mailbox.messages.length ? Math.max(...mailbox.messages.map((m) => m.uid)) + 1 : 1
    const message: MockMessage = {
      uid,
      flags: new Set(flags),
      raw: Buffer.isBuffer(raw) ? raw : Buffer.from(raw.replace(/\r?\n/g, '\r\n'), 'utf8'),
      internalDate: date ?? new Date()
    }
    await prepare(message)
    mailbox.messages.push(message)
    return message
  }

  setToken(token: string): void {
    this.options.token = token
  }

  capabilities(): string[] {
    const caps = ['IMAP4rev1', 'ID', 'NAMESPACE', 'IDLE', 'ENABLE', 'CONDSTORE', 'LITERAL+']
    caps.push(this.options.mechanism === 'OAUTHBEARER' ? 'AUTH=OAUTHBEARER' : 'AUTH=XOAUTH2')
    if (this.options.saslIr) caps.push('SASL-IR')
    if (this.options.move) caps.push('MOVE')
    if (this.options.uidplus) caps.push('UIDPLUS')
    return caps
  }

  async start(port = 0): Promise<{ port: number }> {
    this.server = createServer((socket) => this.handleConnection(socket))
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject)
      this.server?.listen(port, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (typeof address === 'string' || !address) throw new Error('Mock IMAP failed to bind')
    return { port: address.port }
  }

  disconnectClients(): void {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve()
      this.server.close(() => resolve())
    })
    this.server = null
  }

  private handleConnection(socket: Socket): void {
    this.connections += 1
    this.sockets.add(socket)
    let buffer = Buffer.alloc(0)
    const state: ConnectionState = {
      authenticated: false,
      selected: null,
      readOnly: false,
      idling: false,
      pendingLiteral: null,
      pendingAuth: null
    }
    socket.write(`* OK [CAPABILITY ${this.capabilities().join(' ')}] SimpleMail mock IMAP ready\r\n`)

    const send = (line: string): void => {
      if (!socket.destroyed) socket.write(`${line}\r\n`)
    }
    const sendLiteral = (prefix: string, payload: Buffer, suffix = ''): void => {
      socket.write(`${prefix} {${payload.length}}\r\n`)
      socket.write(payload)
      socket.write(`${suffix}\r\n`)
    }

    const processBuffer = (): void => {
      for (;;) {
        if (state.pendingAuth) {
          const crlf = buffer.indexOf('\r\n')
          if (crlf < 0) return
          const payload = buffer.subarray(0, crlf).toString('utf8')
          buffer = buffer.subarray(crlf + 2)
          const tag = state.pendingAuth.tag
          state.pendingAuth = null
          this.finishAuth(tag, payload, state, send)
          continue
        }
        if (state.pendingLiteral) {
          const { tag, command, rest, bytes } = state.pendingLiteral
          if (buffer.length < bytes) return
          const payload = buffer.subarray(0, bytes)
          buffer = buffer.subarray(bytes)
          if (buffer.subarray(0, 2).toString() === '\r\n') buffer = buffer.subarray(2)
          state.pendingLiteral = null
          void this.handleCommand(tag, command, rest, socket, state, send, sendLiteral, payload)
          continue
        }
        const crlf = buffer.indexOf('\r\n')
        if (crlf < 0) return
        const line = buffer.subarray(0, crlf).toString('utf8')
        buffer = buffer.subarray(crlf + 2)
        if (state.idling) {
          if (/^DONE$/i.test(line.trim())) {
            state.idling = false
            send(`${this.currentIdleTag ?? 'A1'} OK IDLE terminated`)
          }
          continue
        }
        this.commandLog.push(line)
        const match = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/)
        if (!match) continue
        const [, tag, command, rest = ''] = match
        if (command.toUpperCase() === 'IDLE') {
          this.currentIdleTag = tag
          state.idling = true
          send('+ idling')
          continue
        }
        const literal = rest.match(/\{(\d+)\+?\}$/)
        if (literal) {
          state.pendingLiteral = { tag, command, rest: rest.replace(/\{\d+\+?\}$/, '').trim(), bytes: Number(literal[1]) }
          if (!rest.includes('+')) send('+ Ready for literal data')
          continue
        }
        void this.handleCommand(tag, command, rest, socket, state, send, sendLiteral, null)
      }
    }

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      try {
        processBuffer()
      } catch {
        send('* BYE internal mock error')
        socket.destroy()
      }
    })
    socket.on('close', () => this.sockets.delete(socket))
    socket.on('error', () => this.sockets.delete(socket))
  }

  private currentIdleTag: string | null = null

  private findMailbox(name: string): MockMailbox | undefined {
    const unquoted = name.replace(/^"|"$/g, '').replace(/\\"/g, '"')
    return (
      this.mailboxes.get(unquoted) ??
      [...this.mailboxes.values()].find((m) => m.path.toLowerCase() === unquoted.toLowerCase())
    )
  }

  private finishAuth(tag: string, encoded: string, state: ConnectionState, send: (line: string) => void): void {
    let payload = ''
    try {
      payload = Buffer.from(encoded.trim(), 'base64').toString('utf8')
    } catch {
      payload = ''
    }
    this.lastAuthPayload = payload
    const tokenMatch = payload.match(/auth=Bearer\s+([^\x01]+)/i)
    const token = tokenMatch?.[1]?.trim()
    if (token && token === this.options.token) {
      state.authenticated = true
      send(`${tag} OK AUTHENTICATE completed`)
    } else {
      send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`)
    }
  }

  private parseSet(set: string, mailbox: MockMailbox): MockMessage[] {
    const max = mailbox.messages.length
    const result = new Map<number, MockMessage>()
    for (const part of set.split(',')) {
      if (!part) continue
      const [startRaw, endRaw] = part.split(':')
      const start = startRaw === '*' ? max : Number(startRaw)
      const end = endRaw === undefined ? start : endRaw === '*' ? max : Number(endRaw)
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      const lo = Math.min(start, end)
      const hi = Math.max(start, end)
      for (let i = lo; i <= hi; i++) {
        const msg = mailbox.messages[i - 1]
        if (msg) result.set(i, msg)
      }
    }
    return [...result.entries()].map(([seq, msg]) => ({ ...msg, __seq: seq }) as MockMessage & { __seq: number })
  }

  private uidSet(set: string, mailbox: MockMailbox): Array<MockMessage & { __seq: number }> {
    const result: Array<MockMessage & { __seq: number }> = []
    const uids = mailbox.messages.map((m) => m.uid)
    for (const part of set.split(',')) {
      if (!part) continue
      const [startRaw, endRaw] = part.split(':')
      const start = startRaw === '*' ? uids[uids.length - 1] ?? 0 : Number(startRaw)
      const end = endRaw === undefined ? start : endRaw === '*' ? uids[uids.length - 1] ?? 0 : Number(endRaw)
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      const lo = Math.min(start, end)
      const hi = Math.max(start, end)
      mailbox.messages.forEach((msg, index) => {
        if (msg.uid >= lo && msg.uid <= hi) result.push({ ...msg, __seq: index + 1 })
      })
    }
    return result
  }

  private async handleCommand(
    tag: string,
    commandRaw: string,
    rest: string,
    socket: Socket,
    state: ConnectionState,
    send: (line: string) => void,
    sendLiteral: (prefix: string, payload: Buffer, suffix?: string) => void,
    literal: Buffer | null
  ): Promise<void> {
    const command = commandRaw.toUpperCase()
    const ok = (message = 'completed'): void => send(`${tag} OK ${command} ${message}`)
    const bad = (message: string): void => send(`${tag} BAD ${message}`)

    switch (command) {
      case 'CAPABILITY':
        send(`* CAPABILITY ${this.capabilities().join(' ')}`)
        return ok()
      case 'NOOP':
        return ok()
      case 'ID':
        send('* ID ("name" "SimpleMailMock")')
        return ok()
      case 'NAMESPACE':
        send('* NAMESPACE (("" "/")) NIL NIL')
        return ok()
      case 'ENABLE':
        send(`* ENABLED ${rest.toUpperCase()}`)
        return ok()
      case 'LOGIN': {
        const userMatch = rest.match(/^("([^"]*)"|\S+)\s+(?:"([^"]*)"|(\S+))$/)
        const user = (userMatch?.[2] ?? userMatch?.[1] ?? '').replace(/^"|"$/g, '')
        const pass = userMatch?.[3] ?? userMatch?.[4] ?? ''
        if (user === this.options.user && (pass === this.options.token || pass === 'demo-token')) {
          state.authenticated = true
          return ok()
        }
        return send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`)
      }
      case 'AUTHENTICATE': {
        const [mechanism = '', initial = ''] = rest.split(/\s+/)
        if (!this.options.saslIr && !initial) {
          state.pendingAuth = { tag }
          this.lastAuthPayloadMechanism = mechanism
          send('+ ')
          return
        }
        this.lastAuthPayloadMechanism = mechanism
        this.finishAuth(tag, initial, state, send)
        return
      }
      case 'LIST':
      case 'LSUB': {
        const pattern = rest.split(/\s+/).slice(1).join(' ').replace(/^"|"$/g, '') || '*'
        for (const mailbox of this.mailboxes.values()) {
          if (pattern !== '*' && pattern !== '' && !mailbox.path.toLowerCase().includes(pattern.toLowerCase().replace(/\*/g, ''))) {
            continue
          }
          const flags = ['\\HasNoChildren']
          if (mailbox.specialUse) flags.push(mailbox.specialUse)
          send(`* ${command} (${flags.join(' ')}) "/" ${quote(mailbox.path)}`)
        }
        return ok()
      }
      case 'STATUS': {
        const mailboxName = rest.match(/^("([^"]*)"|\S+)/)?.[2] ?? rest.match(/^("([^"]*)"|\S+)/)?.[1] ?? ''
        const mailbox = this.findMailbox(mailboxName)
        if (!mailbox) return send(`${tag} NO No such mailbox`)
        const unseen = mailbox.messages.filter((m) => !m.flags.has('\\Seen')).length
        const uidNext = mailbox.messages.length ? Math.max(...mailbox.messages.map((m) => m.uid)) + 1 : 1
        send(
          `* STATUS ${quote(mailbox.path)} (MESSAGES ${mailbox.messages.length} UIDNEXT ${uidNext} UIDVALIDITY ${mailbox.uidValidity} HIGHESTMODSEQ 1 UNSEEN ${unseen})`
        )
        return ok()
      }
      case 'SELECT':
      case 'EXAMINE': {
        const name = rest.replace(/^"|"$/g, '')
        const mailbox = this.findMailbox(name)
        if (!mailbox) return send(`${tag} NO No such mailbox`)
        state.selected = mailbox
        state.readOnly = command === 'EXAMINE'
        const unseen = mailbox.messages.filter((m) => !m.flags.has('\\Seen')).length
        const uidNext = mailbox.messages.length ? Math.max(...mailbox.messages.map((m) => m.uid)) + 1 : 1
        send(`* ${mailbox.messages.length} EXISTS`)
        send(`* ${unseen} RECENT`)
        send(`* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft $Junk $NotJunk)`)
        send(`* OK [PERMANENTFLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft $Junk $NotJunk \\*)] Flags permitted`)
        send(`* OK [UIDVALIDITY ${mailbox.uidValidity}] UIDs valid`)
        send(`* OK [UIDNEXT ${uidNext}] Predicted next UID`)
        send(`* OK [HIGHESTMODSEQ 1] Highest`)
        return send(`${tag} OK [${state.readOnly ? 'READ-ONLY' : 'READ-WRITE'}] ${command} completed`)
      }
      case 'CREATE': {
        const name = rest.replace(/^"|"$/g, '')
        if (!name) return bad('CREATE needs a mailbox name')
        if (this.findMailbox(name)) return send(`${tag} NO [ALREADYEXISTS] Mailbox already exists`)
        this.addMailbox(name)
        return ok()
      }
      case 'RENAME': {
        const match = rest.match(/^("([^"]*)"|\S+)\s+("([^"]*)"|\S+)$/)
        if (!match) return bad('RENAME needs old and new names')
        const from = (match[2] ?? match[1]).replace(/^"|"$/g, '')
        const to = (match[4] ?? match[3]).replace(/^"|"$/g, '')
        const mailbox = this.findMailbox(from)
        if (!mailbox) return send(`${tag} NO [NONEXISTENT] Mailbox does not exist`)
        if (this.findMailbox(to)) return send(`${tag} NO [ALREADYEXISTS] Target mailbox exists`)
        const oldPath = mailbox.path
        const entries = [...this.mailboxes.values()]
        this.mailboxes.clear()
        for (const entry of entries) {
          let nextPath = entry.path
          if (nextPath === oldPath) nextPath = to
          else if (nextPath.startsWith(`${oldPath}/`)) nextPath = `${to}${nextPath.slice(oldPath.length)}`
          entry.path = nextPath
          this.mailboxes.set(nextPath, entry)
        }
        return ok()
      }
      case 'DELETE': {
        const name = rest.replace(/^"|"$/g, '')
        if (!name) return bad('DELETE needs a mailbox name')
        const mailbox = this.findMailbox(name)
        if (!mailbox) return send(`${tag} NO [NONEXISTENT] Mailbox does not exist`)
        if ([...this.mailboxes.keys()].some((path) => path.startsWith(`${mailbox.path}/`))) {
          return send(`${tag} NO [HASCHILDREN] Mailbox has child folders`)
        }
        this.mailboxes.delete(mailbox.path)
        return ok()
      }
      case 'SUBSCRIBE':
      case 'UNSUBSCRIBE':
        return ok()
      case 'CLOSE':
        state.selected = null
        return ok()
      case 'SEARCH':
      case 'UID': {
        if (command === 'UID') {
          const sub = rest.split(/\s+/)[0]?.toUpperCase()
          if (sub === 'SEARCH') {
            if (!state.selected) return send(`${tag} NO No mailbox selected`)
            const uids = state.selected.messages.map((m) => m.uid)
            send(`* SEARCH ${uids.join(' ')}`)
            return ok()
          }
          if (sub === 'FETCH') return this.handleFetch(tag, rest.slice(rest.indexOf(' ') + 1), state, send, sendLiteral, true)
          if (sub === 'STORE') return this.handleStore(tag, rest.slice(rest.indexOf(' ') + 1), state, send, true, false)
          if (sub === 'COPY' || sub === 'MOVE') {
            return this.handleCopyMove(tag, sub, rest.slice(rest.indexOf(' ') + 1), state, send)
          }
          if (sub === 'EXPUNGE') {
            if (!state.selected) return send(`${tag} NO No mailbox selected`)
            const uids = rest.slice(rest.indexOf(' ') + 1).trim()
            return this.handleExpunge(tag, state, send, uids)
          }
        }
        return bad('Unsupported command')
      }
      case 'FETCH':
        return this.handleFetch(tag, rest, state, send, sendLiteral, false)
      case 'STORE':
        return this.handleStore(tag, rest, state, send, false, false)
      case 'COPY':
      case 'MOVE':
        return this.handleCopyMove(tag, command, rest, state, send)
      case 'EXPUNGE':
        return this.handleExpunge(tag, state, send)
      case 'APPEND': {
        const mailboxName = rest.match(/^("([^"]*)"|\S+)/)?.[2] ?? rest.match(/^("([^"]*)"|\S+)/)?.[1] ?? ''
        const mailbox = this.findMailbox(mailboxName)
        if (!mailbox || !literal) return send(`${tag} NO APPEND failed`)
        const flagsMatch = rest.match(/\(([^)]*)\)/)
        const flags = flagsMatch ? flagsMatch[1].split(/\s+/).filter(Boolean) : []
        const uid = mailbox.messages.length ? Math.max(...mailbox.messages.map((m) => m.uid)) + 1 : 1
        const message: MockMessage = { uid, flags: new Set(flags), raw: Buffer.from(literal), internalDate: new Date() }
        await prepare(message)
        mailbox.messages.push(message)
        if (this.options.uidplus) send(`${tag} OK [APPENDUID ${mailbox.uidValidity} ${uid}] APPEND completed`)
        else ok()
        return
      }
      case 'LOGOUT':
        send('* BYE logging out')
        socket.end(`${tag} OK LOGOUT completed\r\n`)
        return
      default:
        return bad(`Unsupported ${command}`)
    }
  }

  lastAuthPayloadMechanism: string | null = null

  private handleFetch(
    tag: string,
    rest: string,
    state: ConnectionState,
    send: (line: string) => void,
    sendLiteral: (prefix: string, payload: Buffer, suffix?: string) => void,
    byUid: boolean
  ): void {
    const mailbox = state.selected
    if (!mailbox) return send(`${tag} NO No mailbox selected`)
    const match = rest.match(/^(\S+)\s+\(?(.*)\)?$/s)
    if (!match) return send(`${tag} BAD FETCH syntax`)
    const [, set, itemsRaw] = match
    const items = tokenizeItems(itemsRaw.replace(/^\(|\)$/g, ''))
    const messages = byUid ? this.uidSet(set, mailbox) : (this.parseSet(set, mailbox) as Array<MockMessage & { __seq: number }>)
    for (const message of messages) {
      this.sendFetchMessage(send, sendLiteral, message, message.__seq, items)
    }
    send(`${tag} OK FETCH completed`)
  }

  private sendFetchMessage(
    send: (line: string) => void,
    sendLiteral: (prefix: string, payload: Buffer, suffix?: string) => void,
    message: MockMessage,
    seq: number,
    items: string[]
  ): void {
    const parts: string[] = []
    let literalItem: { item: string; payload: Buffer } | null = null
    for (const item of items) {
      const upper = item.toUpperCase()
      if (upper === 'UID') parts.push(`UID ${message.uid}`)
      else if (upper === 'FLAGS') parts.push(`FLAGS (${[...message.flags].join(' ')})`)
      else if (upper === 'ENVELOPE') parts.push(`ENVELOPE ${message.envelope}`)
      else if (upper === 'BODYSTRUCTURE' || upper === 'BODY') parts.push(`BODYSTRUCTURE ${message.bodystructure}`)
      else if (upper === 'RFC822.SIZE' || upper === 'SIZE') parts.push(`RFC822.SIZE ${message.raw.length}`)
      else if (upper === 'INTERNALDATE') parts.push(`INTERNALDATE "${formatImapDate(message.internalDate)}"`)
      else if (upper.includes('HEADER.FIELDS')) {
        const fieldsMatch = item.match(/HEADER\.FIELDS\s*\(([^)]*)\)/i)
        const fields = fieldsMatch
          ? fieldsMatch[1].split(/\s+/).map((f) => f.replace(/"/g, '').toLowerCase()).filter(Boolean)
          : []
        const lines: string[] = []
        for (const [key, value] of message.headerFields ?? []) {
          if (!fields.length || fields.includes(key)) lines.push(`${key}: ${value}`)
        }
        const payload = Buffer.from(lines.length ? `${lines.join('\r\n')}\r\n\r\n` : '\r\n', 'utf8')
        const key = item.replace(/^BODY(\.PEEK)?/i, 'BODY')
        literalItem = { item: key, payload }
        parts.push(`${key} PENDING_LITERAL`)
      } else if (upper.includes('BODY.PEEK[]') || upper.includes('BODY[]') || upper === 'RFC822') {
        const key = upper.includes('RFC822') ? 'RFC822' : item.replace(/\.PEEK/i, '')
        literalItem = { item: key, payload: message.raw }
        parts.push(`${key} PENDING_LITERAL`)
      }
    }
    if (!parts.length) parts.push(`UID ${message.uid}`, `FLAGS (${[...message.flags].join(' ')})`)
    let prefix = `* ${seq} FETCH (${parts.join(' ')}`
    if (literalItem) {
      const split = prefix.indexOf('PENDING_LITERAL')
      prefix = prefix.slice(0, split).trimEnd()
      sendLiteral(prefix, literalItem.payload, ')\r\n')
      return
    }
    send(`${prefix})`)
  }

  private handleStore(tag: string, rest: string, state: ConnectionState, send: (line: string) => void, byUid: boolean, silentDefault: boolean): void {
    const mailbox = state.selected
    if (!mailbox) return send(`${tag} NO No mailbox selected`)
    const match = rest.match(/^(\S+)\s+([+-]?)FLAGS(\.SILENT)?\s*\(([^)]*)\)/i)
    if (!match) return send(`${tag} BAD STORE syntax`)
    const [, set, mode, silentFlag, flagsRaw] = match
    const silent = Boolean(silentFlag) || silentDefault
    const flags = flagsRaw.split(/\s+/).filter(Boolean)
    const messages = byUid ? this.uidSet(set, mailbox) : (this.parseSet(set, mailbox) as Array<MockMessage & { __seq: number }>)
    for (const message of messages) {
      const original = mailbox.messages.find((m) => m.uid === message.uid)
      if (!original) continue
      if (mode === '+') for (const f of flags) original.flags.add(f)
      else if (mode === '-') for (const f of flags) original.flags.delete(f)
      else {
        original.flags = new Set(flags)
      }
      if (!silent) send(`* ${message.__seq} FETCH (UID ${message.uid} FLAGS (${[...original.flags].join(' ')}))`)
    }
    send(`${tag} OK STORE completed`)
  }

  private handleCopyMove(tag: string, command: string, rest: string, state: ConnectionState, send: (line: string) => void): void {
    const mailbox = state.selected
    if (!mailbox) return send(`${tag} NO No mailbox selected`)
    const match = rest.match(/^(\S+)\s+("([^"]*)"|\S+)$/)
    if (!match) return send(`${tag} BAD ${command} syntax`)
    const set = match[1]
    const targetName = match[3] ?? match[2]
    const target = this.findMailbox(targetName)
    if (!target) return send(`${tag} NO No such mailbox`)
    const messages = this.uidSet(set, mailbox)
    const sourceUids: number[] = []
    const destUids: number[] = []
    for (const message of messages) {
      const original = mailbox.messages.find((m) => m.uid === message.uid)
      if (!original) continue
      const uid = target.messages.length ? Math.max(...target.messages.map((m) => m.uid)) + 1 : 1
      target.messages.push({ ...original, uid, flags: new Set(original.flags) })
      sourceUids.push(original.uid)
      destUids.push(uid)
    }
    if (this.options.uidplus && sourceUids.length) {
      send(`* OK [COPYUID ${target.uidValidity} ${sourceUids.join(',')} ${destUids.join(',')}] ${command} completed`)
    }
    if (command === 'MOVE') {
      const seqs = messages.map((m) => m.__seq).sort((a, b) => b - a)
      for (const message of messages) {
        const idx = mailbox.messages.findIndex((m) => m.uid === message.uid)
        if (idx >= 0) mailbox.messages.splice(idx, 1)
      }
      for (const seq of seqs) send(`* ${seq} EXPUNGE`)
    }
    send(`${tag} OK ${command} completed`)
  }

  private handleExpunge(tag: string, state: ConnectionState, send: (line: string) => void, uidSet?: string): void {
    const mailbox = state.selected
    if (!mailbox) return send(`${tag} NO No mailbox selected`)
    const targets = uidSet
      ? this.uidSet(uidSet, mailbox).map((m) => m.uid)
      : mailbox.messages.filter((m) => m.flags.has('\\Deleted')).map((m) => m.uid)
    const seqs: number[] = []
    mailbox.messages.forEach((m, index) => {
      if (targets.includes(m.uid) && m.flags.has('\\Deleted')) seqs.push(index + 1)
    })
    for (const seq of seqs.sort((a, b) => b - a)) {
      mailbox.messages.splice(seq - 1, 1)
      send(`* ${seq} EXPUNGE`)
    }
    send(`${tag} OK EXPUNGE completed`)
  }
}

export function formatImapDate(date: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getUTCDate())}-${months[date.getUTCMonth()]}-${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`
}
