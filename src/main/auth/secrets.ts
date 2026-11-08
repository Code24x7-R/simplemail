import { safeStorage } from 'electron'
import { readJson, writeJsonAtomic } from '../paths'
import { join } from 'node:path'
import { dataDir } from '../paths'

interface SecretFile {
  version: number
  llmApiKey?: string
}

/**
 * Small secret store for the LLM API key (LLM-02). Values are encrypted with
 * safeStorage when available; otherwise they stay in memory for the session.
 */
export class SecretStore {
  private readonly file = join(dataDir(), 'secrets.json')
  private memory: string | null = null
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
