import { z } from 'zod'
import { oauthProviderIdSchema } from './oauth/providers'

/**
 * IPC contract. Every payload is validated in the main process before use
 * (SEC-02). Keep this file dependency-free apart from zod.
 */

const id = z.string().min(1).max(200)
const uid = z.number().int().positive().max(2 ** 31 - 1)
const folderPath = z.string().min(1).max(2000)
const uids = z.array(uid).min(1).max(20_000)
const mailServer = z.object({
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[a-z0-9.-]+$/i, 'Enter a hostname or IP address without a scheme'),
  port: z.number().int().min(1).max(65_535),
  secure: z.boolean()
})

export const ipcRequest = {
  'app:info': z.object({}),
  'app:openInstallFolder': z.object({}),
  'app:openHelp': z.object({}),
  'settings:get': z.object({}),
  'settings:update': z.object({
    patch: z.record(z.string(), z.unknown())
  }),
  'accounts:list': z.object({}),
  'accounts:demo': z.object({}),
  'accounts:startAuth': z.object({ provider: oauthProviderIdSchema }),
  'accounts:addImap': z.object({
    email: z.string().trim().email().max(320),
    displayName: z.string().trim().min(1).max(120),
    username: z.string().trim().min(1).max(320).optional(),
    password: z.string().min(1).max(1024),
    imap: mailServer,
    smtp: mailServer
  }),
  'accounts:remove': z.object({ accountId: id }),
  'accounts:reauth': z.object({ accountId: id, password: z.string().min(1).max(1024).optional() }),
  'mail:folders': z.object({ accountId: id }),
  'contacts:recent': z.object({ accountId: id, limit: z.number().int().min(1).max(200).default(50) }),
  'mail:sync': z.object({ accountId: id, force: z.boolean().optional() }),
  'folders:create': z.object({
    accountId: id,
    parentPath: folderPath.optional(),
    name: z.string().min(1).max(120)
  }),
  'folders:rename': z.object({ accountId: id, path: folderPath, name: z.string().min(1).max(120) }),
  'folders:delete': z.object({ accountId: id, path: folderPath, confirm: z.boolean() }),
  'mail:list': z.object({
    accountId: id.optional(),
    folderPath: folderPath.optional(),
    archiveId: id.optional(),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(500).default(100),
    unreadOnly: z.boolean().optional(),
    filter: z.enum(['all', 'unread', 'starred', 'attachments']).default('all'),
    sort: z.enum(['newest', 'oldest', 'sender', 'subject']).default('newest'),
    category: z.enum(['personal', 'transactional', 'subscription', 'promotion', 'notification']).optional(),
    excludeFolderPath: folderPath.optional(),
    tag: z.string().trim().min(1).max(40).optional()
  }),
  'mail:threads': z.object({
    accountId: id,
    threadKeys: z.array(z.string().trim().min(1).max(400)).min(1).max(500),
    excludeFolderPath: folderPath.optional()
  }),
  'mail:get': z.object({
    accountId: id.optional(),
    folderPath: folderPath.optional(),
    archiveId: id.optional(),
    uid: uid.optional(),
    messageId: id.optional(),
    /** For archive virtual ids of the form "<archiveId>:<uid>". */
    key: z.string().max(300).optional()
  }),
  'mail:action': z.object({
    accountId: id,
    folderPath,
    uids,
    action: z.enum(['markRead', 'markUnread', 'star', 'unstar', 'delete', 'archive'])
  }),
  'mail:move': z.object({
    accountId: id,
    from: folderPath,
    to: folderPath,
    uids,
    confirm: z.boolean().optional()
  }),
  'mail:undoMove': z.object({ accountId: id, moveId: z.number().int().positive() }),
  'mail:junk': z.object({
    accountId: id,
    folderPath,
    uids,
    action: z.enum(['junk', 'notJunk'])
  }),
  'mail:emptyTrash': z.object({ accountId: id }),
  'mail:emptyJunk': z.object({ accountId: id }),
  'outbox:list': z.object({ accountId: id }),
  'outbox:retry': z.object({ accountId: id, id: z.number().int().positive() }),
  'outbox:retryAll': z.object({ accountId: id }),
  'outbox:cancel': z.object({ accountId: id, id: z.number().int().positive() }),
  'rules:list': z.object({ accountId: id }),
  'rules:create': z.object({
    accountId: id,
    matchType: z.enum(['sender', 'domain']),
    matchValue: z.string().trim().min(1).max(320),
    targetFolder: folderPath
  }),
  'rules:setEnabled': z.object({ accountId: id, id: z.number().int().positive(), enabled: z.boolean() }),
  'rules:update': z.object({
    accountId: id,
    id: z.number().int().positive(),
    matchType: z.enum(['sender', 'domain']),
    matchValue: z.string().trim().min(1).max(320),
    targetFolder: folderPath
  }),
  'rules:delete': z.object({ accountId: id, id: z.number().int().positive() }),
  'mail:markAllRead': z.object({ accountId: id, folderPath }),
  'mail:send': z.object({
    accountId: id,
    to: z.array(z.string()).min(1).max(100),
    cc: z.array(z.string()).max(100).optional(),
    bcc: z.array(z.string()).max(100).optional(),
    subject: z.string().max(1000),
    text: z.string().max(500_000),
    inReplyTo: z.string().max(1000).optional(),
    references: z.array(z.string().max(1000)).max(50).optional(),
    attachmentPaths: z.array(z.string().max(4000)).max(20).optional(),
    remoteAttachments: z
      .array(
        z.object({
          accountId: id,
          folderPath,
          uid: uid,
          attachmentId: z.string().min(1).max(500),
          filename: z.string().max(500),
          size: z.number().int().min(0).max(100 * 1024 * 1024),
          mimeType: z.string().max(200)
        })
      )
      .max(20)
      .optional(),
    draftUid: uid.optional(),
    draftFolderPath: folderPath.optional(),
    requestReadReceipt: z.boolean().optional(),
    requestDeliveryReceipt: z.boolean().optional()
  }),
  'mail:sendReceipt': z.object({ accountId: id, folderPath, uid, confirm: z.boolean() }),
  'mail:saveDraft': z.object({
    accountId: id,
    draftUid: uid.optional(),
    draftFolderPath: folderPath.optional(),
    to: z.array(z.string()).max(100),
    cc: z.array(z.string()).max(100).optional(),
    bcc: z.array(z.string()).max(100).optional(),
    subject: z.string().max(1000),
    text: z.string().max(500_000),
    inReplyTo: z.string().max(1000).optional(),
    references: z.array(z.string().max(1000)).max(50).optional(),
    attachmentPaths: z.array(z.string().max(4000)).max(20).optional(),
    requestReadReceipt: z.boolean().optional(),
    remoteAttachments: z
      .array(
        z.object({
          accountId: id,
          folderPath,
          uid: uid,
          attachmentId: z.string().min(1).max(500),
          filename: z.string().max(500),
          size: z.number().int().min(0).max(100 * 1024 * 1024),
          mimeType: z.string().max(200)
        })
      )
      .max(20)
      .optional()
  }),
  'mail:search': z.object({
    accountId: id.optional(),
    archiveId: id.optional(),
    query: z.string().max(1000),
    scope: z
      .enum(['this-account', 'this-archive', 'all-archives', 'everything'])
      .default('everything'),
    limit: z.number().int().min(1).max(500).default(100)
  }),
  'mail:attachment': z.object({
    accountId: id.optional(),
    archiveId: id.optional(),
    folderPath: folderPath.optional(),
    uid: uid.optional(),
    attachmentId: z.string().min(1).max(500)
  }),
  'mail:saveAttachment': z.object({
    accountId: id.optional(),
    archiveId: id.optional(),
    folderPath: folderPath.optional(),
    uid: uid.optional(),
    attachmentId: z.string().min(1).max(500)
  }),
  'mail:pickAttachments': z.object({}),
  'mail:allowImages': z.object({
    accountId: id,
    folderPath,
    uid,
    scope: z.enum(['message', 'sender'])
  }),
  'tags:list': z.object({ accountId: id }),
  'tags:add': z.object({
    accountId: id,
    folderPath,
    uid,
    tags: z.array(z.string().trim().min(1).max(40)).min(1).max(20)
  }),
  'tags:remove': z.object({ accountId: id, folderPath, uid, tag: z.string().trim().min(1).max(40) }),
  'sort:suggest': z.object({ accountId: id, folderPath, uids }),
  'sort:classify': z.object({ accountId: id, force: z.boolean().optional() }),
  'sort:subscriptions': z.object({ accountId: id }),
  'sort:senderMessages': z.object({
    accountId: id,
    address: z.string().trim().email().max(320)
  }),
  'sort:unsubscribe': z.object({
    accountId: id,
    folderPath,
    uid,
    method: z.enum(['oneClick', 'mailto', 'browser'])
  }),
  'sort:reset': z.object({ accountId: id.optional() }),
  'pst:pick': z.object({}),
  'pst:scan': z.object({ path: z.string().min(1).max(4000) }),
  'pst:import': z.object({
    path: z.string().min(1).max(4000),
    folders: z.array(z.string().max(2000)).max(500).optional()
  }),
  'pst:attach': z.object({ path: z.string().min(1).max(4000) }),
  'pst:cancel': z.object({ archiveId: id }),
  'pst:remove': z.object({ archiveId: id, confirm: z.boolean() }),
  'archives:list': z.object({}),
  'archives:folders': z.object({ archiveId: id }),
  'archives:locate': z.object({ archiveId: id }),
  'llm:test': z.object({}),
  'llm:run': z.object({
    kind: z.enum(['summarize', 'suggestReply', 'classify', 'draft']),
    accountId: id.optional(),
    folderPath: folderPath.optional(),
    archiveId: id.optional(),
    uid: uid.optional(),
    prompt: z.string().max(4000).optional()
  }),
  'privacy:clearCache': z.object({}),
  'viewer:openExternal': z.object({ url: z.string().max(4000) })
} as const

export type IpcRequestMap = { [K in keyof typeof ipcRequest]: z.infer<(typeof ipcRequest)[K]> }

export type IpcChannel = keyof IpcRequestMap

export function validateIpc<K extends IpcChannel>(
  channel: K,
  payload: unknown
): IpcRequestMap[K] {
  const schema = ipcRequest[channel]
  if (!schema) throw new Error(`Unknown IPC channel: ${channel}`)
  const result = schema.safeParse(payload ?? {})
  if (!result.success) {
    throw new Error(`Invalid IPC payload for ${channel}: ${result.error.issues[0]?.message ?? 'invalid'}`)
  }
  return result.data as IpcRequestMap[K]
}
