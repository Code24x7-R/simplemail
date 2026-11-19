import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import type { AppSettings, Logger } from '@shared/types'
import { validateIpc, type IpcChannel, type IpcRequestMap } from '@shared/ipc-schema'
import { sanitizeFilename } from '@shared/mail/attachments'
import { hasTextFilter, parseSearchQuery, toFtsMatch } from '@shared/mail/search-grammar'
import { addressesToText } from '@shared/mail/addresses'
import type { MailService } from './sync/mail-service'
import type { PstService } from './pst/pst-service'
import type { SettingsStore } from './settings-store'
import type { SecretStore } from './auth/secrets'
import type { OpenAiCompatibleClient } from './llm/openai-client'

export interface IpcDeps {
  mail: MailService
  pst: PstService
  settings: SettingsStore
  secrets: SecretStore
  llm: OpenAiCompatibleClient
  logger: Logger
  getWindow: () => BrowserWindow | null
  getAppInfo: () => Record<string, unknown>
  isTrustedFrame: (url: string) => boolean
  demoAvailable: boolean
  openHelp: () => void
}

function stripHtml(html: string | undefined): string {
  if (!html) return ''
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function registerIpc(deps: IpcDeps): void {
  const emit = (channel: string, payload: unknown): void => {
    const window = deps.getWindow()
    if (window && !window.webContents.isDestroyed()) {
      window.webContents.send('simplemail:event', { channel, payload })
    }
  }
  deps.llm.setChunkHandler((text) => emit('llm:chunk', { text }))

  ipcMain.handle('simplemail:request', async (event, message: unknown) => {
    const senderUrl = event.senderFrame?.url ?? ''
    if (!deps.isTrustedFrame(senderUrl)) {
      deps.logger.warn('rejected IPC from untrusted frame', { url: senderUrl.slice(0, 120) })
      throw new Error('This operation is not available from the message viewer.')
    }
    if (!message || typeof message !== 'object') throw new Error('Malformed request')
    const { channel, payload } = message as { channel: IpcChannel; payload: unknown }
    const data = validateIpc(channel, payload)

    switch (channel) {
      case 'app:info':
        return {
          ...deps.getAppInfo(),
          settings: deps.settings.get(),
          llmKeySet: Boolean(deps.secrets.getLlmApiKey())
        }

      case 'app:openInstallFolder': {
        const { app } = await import('electron')
        shell.showItemInFolder(app.getPath('exe'))
        return { ok: true }
      }

      case 'app:openHelp':
        deps.openHelp()
        return { ok: true }

      case 'settings:get':
        return {
          settings: deps.settings.get(),
          llmKeySet: Boolean(deps.secrets.getLlmApiKey()),
          oauthSecretsSet: {
            google: Boolean(deps.secrets.getOAuthClientSecret('google')),
            microsoft: Boolean(deps.secrets.getOAuthClientSecret('microsoft'))
          },
          vaultAvailable: Boolean(deps.getAppInfo().vaultAvailable)
        }

      case 'settings:update': {
        const patch = { ...(data as IpcRequestMap['settings:update']).patch } as Record<string, unknown>
        let llmKeyPersistent = true
        if ('llmApiKey' in patch) {
          const key = patch.llmApiKey
          delete patch.llmApiKey
          llmKeyPersistent = deps.secrets.setLlmApiKey(typeof key === 'string' && key ? key : null).persistent
        }
        if (patch.oauthClientSecrets && typeof patch.oauthClientSecrets === 'object') {
          const secrets = patch.oauthClientSecrets as Record<string, unknown>
          delete patch.oauthClientSecrets
          for (const provider of ['google', 'microsoft'] as const) {
            if (!(provider in secrets)) continue
            const value = secrets[provider]
            deps.secrets.setOAuthClientSecret(
              provider,
              typeof value === 'string' && value.trim() ? value.trim() : null
            )
          }
        }
        const settings = deps.settings.update(patch as Partial<AppSettings>)
        try {
          deps.mail.enforceCacheCap()
        } catch (err) {
          deps.logger.warn('cache cap enforcement failed', {
            reason: err instanceof Error ? err.message : 'unknown'
          })
        }
        return {
          settings,
          llmKeySet: Boolean(deps.secrets.getLlmApiKey()),
          oauthSecretsSet: {
            google: Boolean(deps.secrets.getOAuthClientSecret('google')),
            microsoft: Boolean(deps.secrets.getOAuthClientSecret('microsoft'))
          },
          vaultAvailable: Boolean(deps.getAppInfo().vaultAvailable),
          llmKeyPersistent
        }
      }

      case 'accounts:list':
        return deps.mail.listAccounts()

      case 'accounts:demo': {
        if (!deps.demoAvailable) throw new Error('Demo mode is not enabled')
        const account = await deps.mail.ensureDemoAccount('demo@simplemail.test', 'demo-token')
        void deps.mail.syncAccount(account.id)
        return account
      }

      case 'accounts:startAuth':
        return deps.mail.startOAuth((data as IpcRequestMap['accounts:startAuth']).provider)

      case 'accounts:addImap':
        return deps.mail.addImapAccount(data as IpcRequestMap['accounts:addImap'])

      case 'accounts:reauth': {
        const params = data as IpcRequestMap['accounts:reauth']
        return deps.mail.reauth(params.accountId, params.password)
      }

      case 'accounts:remove':
        await deps.mail.removeAccount((data as IpcRequestMap['accounts:remove']).accountId)
        return { ok: true }

      case 'mail:folders':
        return deps.mail.folders((data as IpcRequestMap['mail:folders']).accountId)

      case 'contacts:recent': {
        const params = data as IpcRequestMap['contacts:recent']
        return deps.mail.recentContacts(params.accountId, params.limit)
      }

      case 'mail:sync': {
        const params = data as IpcRequestMap['mail:sync']
        return deps.mail.syncAccount(params.accountId, undefined, { force: params.force })
      }

      case 'folders:create': {
        const params = data as IpcRequestMap['folders:create']
        return deps.mail.createFolder(params.accountId, params.parentPath, params.name)
      }

      case 'folders:rename': {
        const params = data as IpcRequestMap['folders:rename']
        return deps.mail.renameFolder(params.accountId, params.path, params.name)
      }

      case 'folders:delete': {
        const params = data as IpcRequestMap['folders:delete']
        return deps.mail.deleteFolder(params.accountId, params.path, params.confirm)
      }

      case 'mail:list': {
        const params = data as IpcRequestMap['mail:list']
        if (params.archiveId) {
          if (!params.folderPath) return { messages: [], total: 0 }
          const archiveOptions = {
            unreadOnly: params.filter === 'unread',
            starredOnly: params.filter === 'starred',
            hasAttachments: params.filter === 'attachments',
            sort: params.sort
          }
          const messages = await deps.pst.archiveMessages(
            params.archiveId,
            params.folderPath,
            params.offset,
            params.limit,
            archiveOptions
          )
          const total = await deps.pst.archiveCount(
            params.archiveId,
            params.folderPath,
            archiveOptions
          )
          return { messages, total }
        }
        const messages = deps.mail.listMessages({
          accountId: params.accountId,
          folderPath: params.folderPath,
          offset: params.offset,
          limit: params.limit,
          unreadOnly: params.filter === 'unread',
          starredOnly: params.filter === 'starred',
          hasAttachments: params.filter === 'attachments',
          category: params.category,
          excludeFolderPath: params.excludeFolderPath,
          tag: params.tag,
          sort: params.sort
        })
        return {
          messages,
          total: deps.mail.countMessages({
            accountId: params.accountId,
            folderPath: params.folderPath,
            unreadOnly: params.filter === 'unread',
            starredOnly: params.filter === 'starred',
            hasAttachments: params.filter === 'attachments',
            category: params.category,
            excludeFolderPath: params.excludeFolderPath,
            tag: params.tag
          })
        }
      }

      case 'mail:threads': {
        const params = data as IpcRequestMap['mail:threads']
        return {
          messages: deps.mail.listThreadMembers(params.accountId, params.threadKeys, {
            excludeFolderPath: params.excludeFolderPath
          })
        }
      }

      case 'tags:list':
        return deps.mail.listTags((data as IpcRequestMap['tags:list']).accountId)

      case 'tags:add': {
        const params = data as IpcRequestMap['tags:add']
        return deps.mail.addTag(params.accountId, params.folderPath, params.uid, params.tags)
      }

      case 'tags:remove': {
        const params = data as IpcRequestMap['tags:remove']
        return deps.mail.removeTag(params.accountId, params.folderPath, params.uid, params.tag)
      }

      case 'mail:get': {
        const params = data as IpcRequestMap['mail:get']
        if (params.archiveId && params.uid) {
          return deps.pst.archiveMessage(params.archiveId, params.uid, params.folderPath)
        }
        if (!params.accountId || !params.folderPath || !params.uid) {
          throw new Error('Message reference is incomplete')
        }
        return deps.mail.getMessage(params.accountId, params.folderPath, params.uid)
      }

      case 'mail:action': {
        const params = data as IpcRequestMap['mail:action']
        return deps.mail.action(params.accountId, params.folderPath, params.uids, params.action)
      }

      case 'mail:markAllRead': {
        const params = data as IpcRequestMap['mail:markAllRead']
        return deps.mail.markAllRead(params.accountId, params.folderPath)
      }

      case 'mail:move': {
        const params = data as IpcRequestMap['mail:move']
        return deps.mail.moveMessages(params.accountId, params.from, params.to, params.uids, {
          confirm: params.confirm
        })
      }

      case 'mail:undoMove': {
        const params = data as IpcRequestMap['mail:undoMove']
        await deps.mail.undoMove(params.accountId, params.moveId)
        return { ok: true }
      }

      case 'mail:junk': {
        const params = data as IpcRequestMap['mail:junk']
        return deps.mail.reportJunk(params.accountId, params.folderPath, params.uids, params.action)
      }

      case 'mail:emptyTrash':
        return deps.mail.emptyTrash((data as IpcRequestMap['mail:emptyTrash']).accountId)

      case 'mail:emptyJunk':
        return deps.mail.emptyJunk((data as IpcRequestMap['mail:emptyJunk']).accountId)

      case 'outbox:list':
        return deps.mail.listOutbox((data as IpcRequestMap['outbox:list']).accountId)

      case 'outbox:retry': {
        const params = data as IpcRequestMap['outbox:retry']
        return deps.mail.retryOutboxItem(params.accountId, params.id)
      }

      case 'outbox:retryAll':
        return deps.mail.retryAllOutbox((data as IpcRequestMap['outbox:retryAll']).accountId)

      case 'outbox:cancel': {
        const params = data as IpcRequestMap['outbox:cancel']
        return deps.mail.cancelOutboxItem(params.accountId, params.id)
      }

      case 'rules:list':
        return deps.mail.listRules((data as IpcRequestMap['rules:list']).accountId)

      case 'rules:create': {
        const params = data as IpcRequestMap['rules:create']
        return deps.mail.addRule(params.accountId, params)
      }

      case 'rules:setEnabled': {
        const params = data as IpcRequestMap['rules:setEnabled']
        return deps.mail.setRuleEnabled(params.accountId, params.id, params.enabled)
      }

      case 'rules:update': {
        const params = data as IpcRequestMap['rules:update']
        return deps.mail.updateRule(params.accountId, params.id, params)
      }

      case 'rules:delete': {
        const params = data as IpcRequestMap['rules:delete']
        deps.mail.deleteRule(params.accountId, params.id)
        return { ok: true }
      }

      case 'mail:send': {
        const params = data as IpcRequestMap['mail:send']
        return deps.mail.sendMessage(params.accountId, params)
      }

      case 'mail:sendReceipt': {
        const params = data as IpcRequestMap['mail:sendReceipt']
        return deps.mail.sendReadReceipt(params.accountId, params.folderPath, params.uid, params.confirm)
      }

      case 'mail:saveDraft': {
        const params = data as IpcRequestMap['mail:saveDraft']
        return deps.mail.saveDraft(params.accountId, params)
      }

      case 'mail:search': {
        const params = data as IpcRequestMap['mail:search']
        const query = parseSearchQuery(params.query)
        const match = hasTextFilter(query) ? toFtsMatch(query) : ''
        const serverMessages: ReturnType<MailService['search']> = []
        if (params.scope === 'this-account') {
          if (!params.accountId) throw new Error('Choose an account before searching it')
          serverMessages.push(...deps.mail.search(params.accountId, params.query, params.limit))
        } else if (params.scope === 'everything') {
          // "Everything" searches every cached account plus imported archives.
          serverMessages.push(...deps.mail.search(undefined, params.query, params.limit))
        }
        let archiveMessages: ReturnType<MailService['search']> = []
        if (params.scope === 'this-archive') {
          if (!params.archiveId) throw new Error('Choose an archive before searching it')
          archiveMessages = deps.pst.searchArchive(params.archiveId, match, params.limit)
        } else if (params.scope === 'all-archives' || params.scope === 'everything') {
          archiveMessages = deps.pst.searchArchives(match, params.limit)
        }
        const messages = [...archiveMessages, ...serverMessages]
          .sort((a, b) => b.date - a.date)
          .slice(0, params.limit)
        return { messages }
      }

      case 'mail:attachment':
        throw new Error('Use mail:saveAttachment to write an attachment')

      case 'mail:saveAttachment': {
        const params = data as IpcRequestMap['mail:saveAttachment']
        const file = params.archiveId && params.uid
          ? await deps.pst.archiveAttachment(params.archiveId, params.uid, params.attachmentId)
          : await deps.mail.getAttachment(
              String(params.accountId),
              String(params.folderPath),
              Number(params.uid),
              params.attachmentId
            )
        const filename = sanitizeFilename(file.filename)
        const result = await dialog.showSaveDialog({
          title: 'Save attachment',
          defaultPath: filename,
          buttonLabel: 'Save'
        })
        if (result.canceled || !result.filePath) return { saved: false }
        await writeFile(result.filePath, file.content)
        return { saved: true, path: result.filePath }
      }

      case 'mail:pickAttachments': {
        const result = await dialog.showOpenDialog({
          title: 'Attach files',
          properties: ['openFile', 'multiSelections']
        })
        return { paths: result.canceled ? [] : result.filePaths }
      }

      case 'mail:allowImages': {
        const params = data as IpcRequestMap['mail:allowImages']
        return deps.mail.allowImages(params.accountId, params.folderPath, params.uid, params.scope)
      }

      case 'sort:suggest': {
        const params = data as IpcRequestMap['sort:suggest']
        return deps.mail.suggest(params.accountId, params.folderPath, params.uids)
      }

      case 'sort:classify': {
        const params = data as IpcRequestMap['sort:classify']
        void deps.mail.classifyInBackground(params.accountId)
        return { started: true }
      }

      case 'sort:subscriptions':
        return deps.mail.subscriptions((data as IpcRequestMap['sort:subscriptions']).accountId)

      case 'sort:senderMessages': {
        const params = data as IpcRequestMap['sort:senderMessages']
        return deps.mail.listSenderMessages(params.accountId, params.address)
      }

      case 'sort:unsubscribe': {
        const params = data as IpcRequestMap['sort:unsubscribe']
        return deps.mail.unsubscribe(params.accountId, params.folderPath, params.uid, params.method)
      }

      case 'sort:reset': {
        const params = data as IpcRequestMap['sort:reset']
        if (params.accountId) deps.mail.resetSortingData(params.accountId)
        return { ok: true }
      }

      case 'pst:pick':
        return { path: await deps.pst.pickFile() }

      case 'pst:scan':
        return deps.pst.scan((data as IpcRequestMap['pst:scan']).path)

      case 'pst:import': {
        const params = data as IpcRequestMap['pst:import']
        return deps.pst.import(params.path, params.folders)
      }

      case 'pst:attach':
        return deps.pst.attach((data as IpcRequestMap['pst:attach']).path)

      case 'pst:cancel': {
        await deps.pst.cancel((data as IpcRequestMap['pst:cancel']).archiveId)
        return { ok: true }
      }

      case 'pst:remove': {
        const params = data as IpcRequestMap['pst:remove']
        await deps.pst.remove(params.archiveId, params.confirm)
        return { ok: true }
      }

      case 'archives:list':
        return deps.pst.listArchives()

      case 'archives:folders':
        return deps.pst.archiveFolders((data as IpcRequestMap['archives:folders']).archiveId)

      case 'archives:locate':
        return deps.pst.relocate((data as IpcRequestMap['archives:locate']).archiveId)

      case 'llm:test':
        return { text: await deps.llm.testConnection() }

      case 'llm:run': {
        const params = data as IpcRequestMap['llm:run']
        deps.llm.cancel()
        if (params.kind === 'draft') {
          if (!params.prompt) throw new Error('Describe the draft you want first')
          return { kind: 'draft', text: await deps.llm.draftFromPrompt(params.prompt) }
        }
        let detail
        if (params.archiveId && params.uid) {
          detail = await deps.pst.archiveMessage(params.archiveId, params.uid, params.folderPath)
        } else if (params.accountId && params.folderPath && params.uid) {
          detail = await deps.mail.getMessage(params.accountId, params.folderPath, params.uid)
        } else {
          throw new Error('Choose a message first')
        }
        const input = {
          subject: detail.subject,
          from: addressesToText(detail.from),
          text: detail.text ?? stripHtml(detail.html),
          date: detail.date
        }
        if (params.kind === 'summarize') return { kind: params.kind, text: await deps.llm.summarize(input) }
        if (params.kind === 'suggestReply') return { kind: params.kind, text: await deps.llm.suggestReply(input) }
        const category = await deps.llm.classify(input)
        if (params.accountId && params.folderPath && params.uid) {
          deps.mail.setCategory(params.accountId, params.folderPath, params.uid, category)
        }
        return { kind: params.kind, category }
      }

      case 'privacy:clearCache':
        deps.mail.clearCache()
        return { ok: true }

      case 'viewer:openExternal': {
        const url = (data as IpcRequestMap['viewer:openExternal']).url
        if (!/^(https?|mailto):/i.test(url)) throw new Error('Only web and mail links can be opened')
        await shell.openExternal(url)
        return { ok: true }
      }

      default:
        throw new Error(`Unhandled channel ${channel}`)
    }
  })
}
