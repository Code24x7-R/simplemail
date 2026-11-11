import type { Clock, LlmClient, LlmMessageInput, Logger } from '@shared/types'
import type { Category } from '@shared/types'
import { parseLlmResponse, LlmValidationError, type ParsedLlm } from '@shared/llm/schemas'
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

interface NativeResponse {
  output?: Array<{ type?: string; content?: string }>
  error?: string | { message?: string }
}

interface EndpointInfo {
  url: string
  protocol: 'lmstudio' | 'openai'
}

function endpointFor(raw: string): EndpointInfo {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new Error(
      'Set an assistant endpoint in Settings. LM Studio: http://localhost:1234/api/v1/chat; OpenAI-compatible: http://localhost:1234/v1.'
    )
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('The assistant endpoint must start with http:// or https://.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('The assistant endpoint is not a valid URL.')
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  if (/\/api\/v1\/chat$/i.test(path)) {
    return { url: trimmed, protocol: 'lmstudio' }
  }
  if (/\/api\/v1$/i.test(path)) {
    return { url: `${trimmed}/chat`, protocol: 'lmstudio' }
  }
  if (/\/chat\/completions$/i.test(path)) {
    return { url: trimmed, protocol: 'openai' }
  }
  if (/\/v1$/i.test(path)) {
    return { url: `${trimmed}/chat/completions`, protocol: 'openai' }
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  if (local && (!path || path === '/')) {
    return { url: `${trimmed}/api/v1/chat`, protocol: 'lmstudio' }
  }
  return { url: `${trimmed}/chat/completions`, protocol: 'openai' }
}

function nativeText(body: NativeResponse): string {
  if (!Array.isArray(body.output)) {
    const error = typeof body.error === 'string' ? body.error : body.error?.message
    if (error) throw new Error(`LM Studio returned an error: ${error}`)
    return ''
  }
  return body.output
    .filter((item) => (item.type === 'message' || item.type === 'text' || !item.type) && item.content)
    .map((item) => item.content ?? '')
    .join('')
}

function errorDetail(body: string): string {
  if (!body.trim()) return ''
  try {
    const parsed = JSON.parse(body) as {
      error?: string | { message?: string }
      message?: string
    }
    const detail =
      typeof parsed.error === 'string'
        ? parsed.error
        : (parsed.error?.message ?? parsed.message)
    if (detail) return detail.replace(/\s+/g, ' ').slice(0, 300)
  } catch {
    /* plain-text server response */
  }
  return body.replace(/\s+/g, ' ').trim().slice(0, 300)
}

function httpError(status: number, body: string, endpoint: EndpointInfo, model: string): string {
  const detail = errorDetail(body)
  const suffix = detail ? ` Server said: “${detail}”.` : ''
  if (status === 404 || status === 405) {
    return `The assistant endpoint was not found (HTTP ${status}). For LM Studio use http://localhost:1234/api/v1/chat; for an OpenAI-compatible server use the base URL ending in /v1.${suffix}`
  }
  if (status === 400 || status === 422) {
    const modelHint = model
      ? ` Check that model “${model}” is installed and loaded in LM Studio.`
      : ' Load a model in LM Studio and put its model key in Settings.'
    return `The assistant rejected the request (HTTP ${status}).${modelHint}${suffix}`
  }
  if (status === 401 || status === 403) {
    return `The assistant rejected the API key (HTTP ${status}). Check the key, or leave it blank for local LM Studio.${suffix}`
  }
  if (status === 429) {
    return `The assistant is rate-limited or busy (HTTP 429). Wait a moment and try again, or check LM Studio's queue.${suffix}`
  }
  if (status >= 500) {
    return `The assistant server failed (HTTP ${status}). Check the LM Studio server log; the model may have crashed or run out of memory.${suffix}`
  }
  return `The assistant endpoint returned HTTP ${status}${endpoint.protocol === 'lmstudio' ? ' (LM Studio)' : ''}.${suffix}`
}

/**
 * LLM adapter for LM Studio's native /api/v1/chat API and OpenAI-compatible
 * /v1/chat/completions APIs. Endpoint errors are translated into actionable
 * hints; response text is never logged or inserted as HTML.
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

  private async request(prompt: PromptPair): Promise<string> {
    const settings = this.settings.get()
    if (!settings.llmEnabled) throw new LlmDisabledError()
    const endpoint = endpointFor(settings.llmEndpoint)
    const apiKey = this.secrets.getLlmApiKey()
    this.cancel()
    this.controller = new AbortController()
    const controller = this.controller
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 60_000)
    try {
      const native = endpoint.protocol === 'lmstudio'
      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify(
          native
            ? {
                ...(settings.llmModel ? { model: settings.llmModel } : {}),
                system_prompt: prompt.system,
                input: prompt.user,
                temperature: 0.2,
                max_output_tokens: 1200,
                stream: false
              }
            : {
                model: settings.llmModel || undefined,
                temperature: 0.2,
                max_tokens: 1200,
                stream: true,
                response_format: { type: 'json_object' },
                messages: [
                  { role: 'system', content: prompt.system },
                  { role: 'user', content: prompt.user }
                ]
              }
        ),
        signal: controller.signal
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        this.logger.warn('LLM request failed', { status: response.status, protocol: endpoint.protocol })
        throw new Error(httpError(response.status, body, endpoint, settings.llmModel))
      }

      let raw = ''
      if (native) {
        const text = await response.text()
        let body: NativeResponse
        try {
          body = JSON.parse(text) as NativeResponse
        } catch {
          throw new Error(
            `LM Studio returned non-JSON output. Check that ${endpoint.url} is the native chat endpoint (not the UI or a static page).`
          )
        }
        raw = nativeText(body)
        if (!raw) {
          throw new Error(
            `LM Studio returned no message text. Load a model in LM Studio${settings.llmModel ? ` (requested “${settings.llmModel}”)` : ''} and try again.`
          )
        }
        this.onChunk?.(raw)
      } else {
        const contentType = response.headers.get('content-type') ?? ''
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
                const delta =
                  chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? ''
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
        if (!raw) {
          throw new Error(
            `The assistant returned no message text. Check that model “${settings.llmModel || '(not set)'}” is available at the endpoint.`
          )
        }
      }
      this.logger.info('LLM response received', {
        protocol: endpoint.protocol,
        chars: raw.length,
        at: this.clock.now()
      })
      return raw
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (timedOut) {
          throw new Error(
            'The assistant request timed out after 60 seconds. LM Studio may still be loading the model; wait for it to finish, then try again.'
          )
        }
        throw new Error('The assistant request was cancelled.')
      }
      if (err instanceof LlmDisabledError) throw err
      if (err instanceof TypeError) {
        const origin = (() => {
          try {
            return new URL(endpoint.url).origin
          } catch {
            return endpoint.url
          }
        })()
        throw new Error(
          `Could not reach the assistant at ${origin}. Is LM Studio running with its Local Server started? Check the port (default 1234) and the endpoint path.`
        )
      }
      throw err
    } finally {
      clearTimeout(timeout)
    }
  }

  private async call(
    prompt: PromptPair,
    kind: 'summarize' | 'suggestReply' | 'classify' | 'draft'
  ): Promise<ParsedLlm> {
    const raw = await this.request(prompt)
    try {
      return parseLlmResponse(kind, raw)
    } catch (err) {
      if (err instanceof LlmValidationError) {
        const model = this.settings.get().llmModel || '(the loaded model)'
        throw new LlmValidationError(
          `${err.message}. The model must return the requested JSON object; ${model} may not follow strict JSON instructions. Try again or choose a more instruction-following model.`
        )
      }
      throw err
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

  /** Small end-to-end probe used by the Settings button. */
  async testConnection(): Promise<string> {
    const parsed = await this.call(
      {
        system: 'You are a connectivity test. Reply with one JSON object only and no markdown.',
        user: 'Reply with {"body":"ok"}.'
      },
      'draft'
    )
    return parsed.body ?? 'ok'
  }

  private maxChars(): number {
    return this.settings.get().llmMaxChars || DEFAULT_MAX_CHARS
  }
}
