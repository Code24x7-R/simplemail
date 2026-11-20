/**
 * Domain types shared by main, renderer and tests.
 * This module must stay free of electron / fs / window (ARCH-01).
 */

export type OAuthProviderId = 'google' | 'microsoft'
/** `imap` is a standard IMAP/SMTP mailbox authenticated with a password. */
export type ProviderId = OAuthProviderId | 'imap' | 'demo'

export type AuthProgressPhase =
  | 'start'
  | 'browser'
  | 'waiting'
  | 'exchange'
  | 'verify'
  | 'saving'
  | 'syncing'
  | 'done'
  | 'error'

/** Live UI status for an OAuth add/re-auth flow. Never contains tokens or secrets. */
export interface AuthProgress {
  provider: OAuthProviderId
  phase: AuthProgressPhase
  message: string
  accountId?: string
}

export type SpecialUse = 'inbox' | 'sent' | 'drafts' | 'trash' | 'archive' | 'junk' | 'none'

export interface MailAddress {
  name?: string
  address: string
}

export interface OutboxItem {
  id: number
  accountId: string
  op: string
  payload: Record<string, unknown>
  status: 'pending' | 'done' | 'error'
  attempts: number
  error?: string
  createdAt?: number
  updatedAt?: number
}

export interface MailRule {
  id: number
  matchType: 'sender' | 'domain'
  matchValue: string
  targetFolder: string
  enabled: boolean
  createdAt?: number
}

export interface MailServerConfig {
  host: string
  port: number
  /** true = implicit TLS (993/465); false = STARTTLS. */
  secure: boolean
}

export interface Account {
  id: string
  provider: ProviderId
  email: string
  displayName: string
  createdAt: number
  /** Login name when it differs from the email address (IMAP/password accounts). */
  username?: string
  imap?: MailServerConfig
  smtp?: MailServerConfig
}

/** OAuth result: the account is saved even when its first sync fails. */
export interface OAuthStartResult extends Account {
  syncOk: boolean
  syncError?: string
}

export interface RemoteFolder {
  path: string
  name: string
  delimiter: string
  specialUse: SpecialUse
  attributes: string[]
}

export interface Folder extends RemoteFolder {
  accountId: string
  uidValidity?: number
  uidNext?: number
  highestModSeq?: number
  total?: number
  unread?: number
  /**
   * Highest UID below the locally cached range that still needs fetching during
   * progressive backfill. 0 means the whole folder has been cached.
   */
  backfillUid?: number
}

export interface MessageFlags {
  seen: boolean
  flagged: boolean
  answered: boolean
  deleted: boolean
  draft: boolean
  junk: boolean
  notJunk: boolean
}

export type Category = 'personal' | 'transactional' | 'subscription' | 'promotion' | 'notification'

export interface MessageSummary {
  id: number
  accountId: string
  folderPath: string
  uid: number
  messageId: string
  subject: string
  from: MailAddress[]
  to: MailAddress[]
  date: number
  size: number
  flags: MessageFlags
  snippet: string
  hasAttachments: boolean
  category?: Category
  categoryConfidence?: number
  /** Local tags only. Distinct from IMAP keywords, Gmail labels and folders. */
  tags?: string[]
  archiveId?: string
  threadKey?: string
  inReplyTo?: string
  references?: string[]
}

export type AttachmentKind = 'attachment' | 'inline'

export interface AttachmentMeta {
  id: string
  filename: string
  mimeType: string
  declaredMimeType?: string
  size: number
  contentId?: string
  embeddedMessage?: boolean
  warning?: string
  /** `inline` = styling image (logo, background, spacer), not a document. */
  kind?: AttachmentKind
  disposition?: 'inline' | 'attachment' | 'unknown'
  related?: boolean
}

export interface MessageDetail extends MessageSummary {
  html?: string
  text?: string
  headers: Record<string, string[]>
  attachments: AttachmentMeta[]
  sanitizerVersion: number
  suspicious?: SenderAssessment
  hasBlockedImages?: boolean
  readReceipt?: { requested: boolean; to?: string; sent: boolean }
}

export interface MailboxState {
  path: string
  uidValidity: number
  uidNext: number
  highestModSeq?: number
  exists: number
}

export interface RemoteHeader {
  uid: number
  messageId: string
  subject: string
  from: MailAddress[]
  to: MailAddress[]
  cc?: MailAddress[]
  date: number
  size: number
  flags: MessageFlags
  hasAttachments: boolean
  snippet: string
  inReplyTo?: string
  references: string[]
  headers: Record<string, string[]>
}

export interface RemoteAttachmentRef {
  accountId: string
  folderPath: string
  uid: number
  attachmentId: string
  filename: string
  size: number
  mimeType: string
}

export interface RemoteAttachment {
  filename: string
  mimeType: string
  size: number
  contentId?: string
  content: Uint8Array
  embeddedMessage?: boolean
  declaredMimeType?: string
  warning?: string
  /** `inline` = styling image (logo, background, spacer), not a document. */
  kind?: AttachmentKind
  disposition?: 'inline' | 'attachment' | 'unknown'
  related?: boolean
}

export interface RemoteMessage extends RemoteHeader {
  html?: string
  text?: string
  attachments: RemoteAttachment[]
}

export interface Capabilities {
  move: boolean
  uidplus: boolean
  condstore: boolean
  idle: boolean
  keywords: boolean
  authMechanisms: string[]
}

export interface TokenSet {
  accessToken: string
  refreshToken?: string
  /** epoch millis */
  expiresAt: number
  scope?: string
  tokenType?: string
  idToken?: string
}

export interface MailAuth {
  accountId: string
  email: string
  /** Login name for password auth; defaults to email. */
  username?: string
  accessToken: string
  authType?: 'oauth2' | 'password'
}

/** Injected time source so expiry/backoff logic is deterministic (ARCH-04). */
export interface Clock {
  now(): number
}

export const systemClock: Clock = { now: () => Date.now() }

/** Injected randomness for deterministic tests. */
export interface RandomSource {
  /** URL-safe random string of the given byte length, base64url encoded. */
  bytes(length: number): string
  uuid(): string
}

export interface TokenStore {
  load(accountId: string): Promise<TokenSet | null>
  save(accountId: string, tokens: TokenSet): Promise<void>
  clear(accountId: string): Promise<void>
}

export interface MailProvider {
  connect(auth: MailAuth): Promise<Capabilities>
  /** Registers an unexpected connection-loss callback (IMAP IDLE/socket). */
  onConnectionLost?(handler: () => void): void
  listFolders(): Promise<RemoteFolder[]>
  createFolder(path: string): Promise<void>
  renameFolder(path: string, newPath: string): Promise<void>
  deleteFolder(path: string): Promise<void>
  mailboxState(path: string): Promise<MailboxState>
  /** Fetch headers for an inclusive UID range. */
  fetchHeaders(path: string, fromUid: number, toUid: number): Promise<RemoteHeader[]>
  /** Fetch headers for an explicit UID set (avoids huge sparse ranges). */
  fetchHeadersByUids?(path: string, uids: number[]): Promise<RemoteHeader[]>
  /** List every UID currently in the mailbox. */
  listUids?(path: string): Promise<number[]>
  fetchMessage(path: string, uid: number): Promise<RemoteMessage>
  setFlags(path: string, uids: number[], flags: Partial<MessageFlags>): Promise<void>
  addKeywords(path: string, uids: number[], keywords: string[]): Promise<void>
  removeKeywords(path: string, uids: number[], keywords: string[]): Promise<void>
  move(path: string, uids: number[], target: string): Promise<{ copyUidMap?: Array<[number, number]> }>
  copy(path: string, uids: number[], target: string): Promise<{ copyUidMap?: Array<[number, number]> }>
  expungeUids(path: string, uids: number[]): Promise<void>
  /** Permanently delete every message in a mailbox; returns the deleted count. */
  emptyMailbox(path: string): Promise<number>
  /** Marks every message in the mailbox as seen. */
  markAllSeen(path: string): Promise<void>
  append(path: string, raw: Uint8Array, flags?: string[]): Promise<{ uid?: number }>
  idle(path: string, onEvent: () => void): Promise<{ stop(): Promise<void> }>
  close(): Promise<void>
}

export interface SmtpSender {
  send(message: OutgoingMessage): Promise<{ messageId: string }>
}

export interface OutgoingMessage {
  accountId: string
  from: MailAddress
  to: MailAddress[]
  cc?: MailAddress[]
  bcc?: MailAddress[]
  subject: string
  text: string
  html?: string
  inReplyTo?: string
  references?: string[]
  /** Extra RFC 822 headers, e.g. Disposition-Notification-To. */
  headers?: Record<string, string>
  /**
   * Requests a delivery-status notification (DSN, RFC 3461) for the SMTP
   * envelope. Only servers advertising DSN act on it; others ignore it.
   */
  deliveryReceipt?: boolean
  attachments?: Array<{ filename: string; content: Uint8Array; contentType: string }>
  /** Pre-built raw MIME (used for read-receipt reports). */
  raw?: Uint8Array
}

export interface LlmClient {
  summarize(message: LlmMessageInput, signal?: AbortSignal): Promise<string>
  suggestReply(message: LlmMessageInput, ctx?: string, signal?: AbortSignal): Promise<string>
  classify(message: LlmMessageInput, signal?: AbortSignal): Promise<Category>
  draftFromPrompt(prompt: string, signal?: AbortSignal): Promise<string>
}

export interface LlmMessageInput {
  subject: string
  from: string
  text: string
  date: number
}

export interface HtmlSanitizer {
  /** Sanitizes an HTML string with the policy's allowlists. */
  sanitize(html: string, config: SanitizerConfig): string
}

export interface SanitizerConfig {
  allowedTags: string[]
  allowedAttributes: Record<string, string[]>
  forbiddenTags: string[]
  forbiddenAttributes: string[]
  allowDataAttributes: boolean
}

export interface SanitizeMetadata {
  linkMismatches: Array<{ text: string; href: string }>
  blockedImages: number
  rewrittenImages: number
  blockedLinks: number
  removedTags: string[]
}

export interface SanitizeResult {
  html: string
  metadata: SanitizeMetadata
  version: number
}

export interface HttpClient {
  request(req: {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
    maxRedirects?: number
    maxBytes?: number
  }): Promise<{ status: number; headers: Record<string, string>; body: string }>
}

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void
  info(msg: string, meta?: Record<string, unknown>): void
  warn(msg: string, meta?: Record<string, unknown>): void
  error(msg: string, meta?: Record<string, unknown>): void
}

export interface SenderAssessment {
  severity: 'info' | 'warn' | 'high'
  reasons: Array<{ code: string; severity: 'info' | 'warn' | 'high'; message: string }>
  dismissed?: boolean
}

export interface FolderSuggestion {
  folder: string
  confidence: number
  reason: string
}

export interface MoveHistoryEntry {
  accountId: string
  senderKey: string
  folder: string
  count: number
  lastAt: number
}

export interface ClassificationResult {
  category: Category
  confidence: number
  signals: string[]
}

export interface UnsubscribeInfo {
  available: boolean
  https?: string
  mailto?: string
  oneClick: boolean
  reason?: string
}

export interface SignatureTemplate {
  name: string
  text: string
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  remoteImages: 'block' | 'ask' | 'allow'
  hidePromotions: boolean
  /** Show a taskbar/app-icon badge when new mail arrives in the background. */
  newMailBadge: boolean
  /** Play a generated chime when new mail arrives in the background. */
  newMailSound: boolean
  /** Plain-text signatures selectable in Compose. */
  signatureTemplates: SignatureTemplate[]
  defaultSignature: string
  llmEnabled: boolean
  llmEndpoint: string
  llmModel: string
  cacheCapMb: number
  llmMaxChars: number
  oauthClientIds: Partial<Record<OAuthProviderId, string>>
  oauthTenant: string
  threading: boolean
  downloadFolder: string
  unsubFollowUpDays: number
  /** Whether a sender's read-receipt request is answered. Default is to ask. */
  readReceipts: 'ask' | 'never' | 'always'
}

export interface NewMailPreview {
  accountId: string
  accountEmail: string
  folderPath: string
  uid: number
  subject: string
  from: MailAddress[]
  date: number
}

/** Emitted once per sync that discovers new unread INBOX mail. */
export interface NewMailNotice {
  accountId: string
  accountEmail: string
  folderPath: string
  count: number
  messages: NewMailPreview[]
  at: number
}

export interface PstItemSummary {
  uid: number
  subject: string
  from: MailAddress[]
  to: MailAddress[]
  date: number
  size: number
  flags: MessageFlags
  hasAttachments: boolean
  snippet: string
  messageClass: string
  folderPath: string
  messageId: string
}

export interface PstFolderInfo {
  path: string
  name: string
  depth: number
  messageCount: number
  mailCount: number
  /** False for calendar/contact/task/configuration containers. */
  mailFolder?: boolean
  /** Trash/Deleted Items and Sync Issues: offered but unticked by default. */
  excludeByDefault?: boolean
}

export interface PstScanResult {
  format: 'ansi' | 'unicode' | 'unknown'
  folders: PstFolderInfo[]
  totalMessages: number
  mailMessages: number
  skippedClasses: Record<string, number>
  totalBytes: number
  estimatedSeconds: number
  /** Non-fatal problems found while reading a damaged or inconsistent file. */
  warnings?: string[]
  /** Outlook-internal or non-mail folders that were skipped (no mail inside). */
  skippedFolders?: string[]
}

export interface PstMessage extends PstItemSummary {
  html?: string
  text?: string
  attachments: RemoteAttachment[]
  headers: Record<string, string[]>
}

export interface PstReader {
  open(path: string): Promise<PstScanResult>
  folders(): Promise<PstFolderInfo[]>
  listMessages(folderPath: string, offset: number, limit: number): Promise<PstItemSummary[]>
  message(uid: number): Promise<PstMessage>
  close(): Promise<void>
}

export interface ImportCursor {
  folderPath: string
  /** last successfully imported source item index (inclusive) */
  lastIndex: number
}

export interface ImportProgress {
  foldersDone: number
  foldersTotal: number
  /** Mail items the scan reported; used for a smooth overall percentage. */
  messagesTotal: number
  messagesImported: number
  messagesSkipped: number
  duplicates: number
  failed: number
  bytes: number
  currentFolder?: string
}
