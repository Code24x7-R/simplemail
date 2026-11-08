import type { Clock, LlmClient, LlmMessageInput, Logger } from '@shared/types'
import type { Category } from '@shared/types'
import { parseLlmResponse, type ParsedLlm } from '@shared/llm/schemas'
import {
  buildClassifyPrompt,
  buildDraftPrompt,
  buildSuggestReplyPrompt,
  buildSummarizePrompt,
  DEFAULT_MAX_CHARS,
  type PromptPair
} from '@shared/llm/prompts'
import type { SettingsStore } from '../settings-store'
import type { SecretStore } from '../auth/secrets'

export class LlmDisabledError extends Error {
  constructor() {
    super('The assistant is off. Enable it in Settings after reading what is sent.')
    this.name = 'LlmDisabledError'
  }
}

interface ChatChunk {
  choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>
}

/**
 * OpenAI-compatible chat client (LLM-01/02/04). Streaming is optional: if the
 * server returns plain JSON we still parse it. All output is schema-validated
 * before it reaches the renderer (LLM-05).
 */
export class OpenAiCompatibleClient implements LlmClient {
  private controller: AbortController | null = null
  private onChunk?: (text: string) => void

  constructor(
    private readonly settings: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly clock: Clock,
    private readonly logger: Logger
  ) {}

  setChunkHandler(handler: ((text: string) => void) | undefined): void {
    this.onChunk = handler
  }

  cancel(): void {
    this.controller?.abort()
    this.controller = null
  }

  private endpointUrl(): string {
    const base = this.settings.get().llmEndpoint.trim().replace(/\/+$/, '')
    if (!base) throw new Error('Set an assistant endpoint in Settings first.')
    return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`
  }

  private async call(prompt: PromptPair, kind: 'summarize' | 'suggestReply' | 'classify' | 'draft'): Promise<ParsedLlm> {
    const settings = this.settings.get()
    if (!settings.llmEnabled) throw new LlmDisabledError()
    const apiKey = this.secrets.getLlmApiKey()
    this.cancel()
    this.controller = new AbortController()
    const controller = this.controller
    const timeout = setTimeout(() => controller.abort(), 60_000)
    try {
      const response = await fetch(this.endpointUrl(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({
          model: settings.llmModel || undefined,
          temperature: 0.2,
          max_tokens: 1200,
          stream: true,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user }
          ]
        }),
        signal: controller.signal
      })
      if (!response.ok) {
        this.logger.warn('LLM request failed', { status: response.status })
        throw new Error(`The assistant endpoint returned ${response.status}`)
      }
      const contentType = response.headers.get('content-type') ?? ''
      let raw = ''
      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data:')) continue
            const data = trimmed.slice(5).trim()
            if (data === '[DONE]') continue
            try {
              const chunk = JSON.parse(data) as ChatChunk
              const delta = chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? ''
              if (delta) {
                raw += delta
                this.onChunk?.(delta)
              }
            } catch {
              /* ignore malformed SSE frames */
            }
          }
        }
      } else {
        const body = (await response.json()) as ChatChunk
        raw = body.choices?.[0]?.message?.content ?? ''
        if (raw) this.onChunk?.(raw)
      }
      this.logger.info('LLM response received', { kind, chars: raw.length, at: this.clock.now() })
      return parseLlmResponse(kind, raw)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('The assistant request was cancelled.')
      }
      throw err
    } finally {
      clearTimeout(timeout)
    }
  }

  async summarize(message: LlmMessageInput): Promise<string> {
    const parsed = await this.call(buildSummarizePrompt(message, this.maxChars()), 'summarize')
    const items = parsed.actionItems?.length ? `\n\nAction items:\n- ${parsed.actionItems.join('\n- ')}` : ''
    return `${parsed.summary ?? ''}${items}`.trim()
  }

  async suggestReply(message: LlmMessageInput, ctx?: string): Promise<string> {
    const parsed = await this.call(buildSuggestReplyPrompt(message, ctx, this.maxChars()), 'suggestReply')
    return parsed.reply ?? ''
  }

  async classify(message: LlmMessageInput): Promise<Category> {
    const parsed = await this.call(buildClassifyPrompt(message, this.maxChars()), 'classify')
    return parsed.category ?? 'personal'
  }

  async draftFromPrompt(prompt: string): Promise<string> {
    const parsed = await this.call(buildDraftPrompt(prompt), 'draft')
    return parsed.subject ? `Subject: ${parsed.subject}\n\n${parsed.body ?? ''}` : (parsed.body ?? '')
  }

  private maxChars(): number {
    return this.settings.get().llmMaxChars || DEFAULT_MAX_CHARS
  }
}
