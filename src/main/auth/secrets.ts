import { safeStorage } from 'electron'
import { readJson, writeJsonAtomic } from '../paths'
import { join } from 'node:path'
import { dataDir } from '../paths'

export type OAuthProviderId = 'google' | 'microsoft'

interface SecretFile {
  version: number
  llmApiKey?: string
  oauthClientSecrets?: Partial<Record<OAuthProviderId, string>>
}

/**
 * Small secret store for the LLM API key (LLM-02) and OAuth client secrets
 * (Google Desktop clients require one). Values are encrypted with safeStorage
 * when available; otherwise they stay in memory for the session.
 */
export class SecretStore {
  private readonly file = join(dataDir(), 'secrets.json')
  private memory: string | null = null
  private readonly oauthMemory = new Map<OAuthProviderId, string>()
  private loaded = false
  private data: SecretFile = { version: 1 }

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    this.data = readJson<SecretFile>(this.file, { version: 1 })
  }

  getLlmApiKey(): string | null {
    if (this.memory) return this.memory
    this.load()
    if (!this.data.llmApiKey) return null
    if (!safeStorage.isEncryptionAvailable()) return null
    try {
      const value = safeStorage.decryptString(Buffer.from(this.data.llmApiKey, 'base64'))
      this.memory = value
      return value
    } catch {
      return null
    }
  }

  /** Google Desktop-client secrets are required at token exchange (AUTH-01). */
  getOAuthClientSecret(provider: OAuthProviderId): string | null {
    const cached = this.oauthMemory.get(provider)
    if (cached) return cached
    this.load()
    const stored = this.data.oauthClientSecrets?.[provider]
    if (!stored) return null
    if (!safeStorage.isEncryptionAvailable()) return null
    try {
      const value = safeStorage.decryptString(Buffer.from(stored, 'base64'))
      this.oauthMemory.set(provider, value)
      return value
    } catch {
      return null
    }
  }

  setOAuthClientSecret(provider: OAuthProviderId, secret: string | null): { persistent: boolean } {
    this.load()
    if (!secret) {
      this.oauthMemory.delete(provider)
      if (this.data.oauthClientSecrets) delete this.data.oauthClientSecrets[provider]
      writeJsonAtomic(this.file, this.data)
      return { persistent: true }
    }
    this.oauthMemory.set(provider, secret)
    if (!safeStorage.isEncryptionAvailable()) return { persistent: false }
    this.data.oauthClientSecrets = {
      ...(this.data.oauthClientSecrets ?? {}),
      [provider]: safeStorage.encryptString(secret).toString('base64')
    }
    writeJsonAtomic(this.file, this.data)
    return { persistent: true }
  }

  setLlmApiKey(key: string | null): { persistent: boolean } {
    this.load()
    if (!key) {
      this.memory = null
      delete this.data.llmApiKey
      writeJsonAtomic(this.file, this.data)
      return { persistent: true }
    }
    this.memory = key
    if (!safeStorage.isEncryptionAvailable()) {
      return { persistent: false }
    }
    this.data.llmApiKey = safeStorage.encryptString(key).toString('base64')
    writeJsonAtomic(this.file, this.data)
    return { persistent: true }
  }
}
