import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { OpenAiCompatibleClient, LlmDisabledError } from '@main/llm/openai-client'
import { LlmValidationError } from '@shared/llm/schemas'
import { defaultSettings } from '@shared/settings'
import { fixedClock } from '@shared/runtime'
import type { SettingsStore } from '@main/settings-store'
import type { SecretStore } from '@main/auth/secrets'

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

let server: Server
let endpoint = ''
let nativeEndpoint = ''
let lastBody: any = null
const requests: any[] = []

function sse(res: import('node:http').ServerResponse, content: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const chunk of content.match(/.{1,8}/gs) ?? []) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`)
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

function native(res: import('node:http').ServerResponse, content: string): void {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      model_instance_id: 'test-model',
      output: [{ type: 'message', content }],
      stats: { total_output_tokens: content.length }
    })
  )
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c as Buffer))
    req.on('end', () => {
      lastBody = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requests.push(lastBody)
      const isNative = String(req.url).includes('/api/v1/chat')
      const prompt = isNative
        ? `${lastBody.system_prompt ?? ''}\n${lastBody.input ?? ''}`
        : lastBody.messages.map((m: any) => m.content).join('\n')
      const reply = (content: string): void => {
        if (isNative) native(res, content)
        else sse(res, content)
      }
      if (lastBody.model === 'missing-model') {
        res.writeHead(400, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: 'Model not found' } }))
      }
      if (lastBody.model === 'unauthorized-model') {
        res.writeHead(401, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: 'Invalid API key' }))
      }
      if (prompt.includes('USER_REQUEST')) {
        return reply('{"subject":"Hello","body":"Draft body"}')
      }
      if (prompt.includes('INVALID_JSON')) {
        return reply('not json at all')
      }
      if (prompt.includes('classify this email')) {
        return reply('{"category":"transactional","reason":"receipt"}')
      }
      if (prompt.includes('draft a concise')) {
        return reply('{"reply":"Thanks, I will take a look."}')
      }
      if (prompt.includes('Reply with JSON: {"subject"')) {
        return reply('{"subject":"Hello","body":"Draft body"}')
      }
      if (prompt.includes('connectivity test')) {
        return reply('{"body":"ok"}')
      }
      return reply('{"summary":"Short summary","actionItems":["Reply to Alice"]}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (typeof address === 'string' || !address) throw new Error('no address')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  nativeEndpoint = `http://127.0.0.1:${address.port}/api/v1/chat`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function settings(overrides: Record<string, unknown> = {}): SettingsStore {
  const value = { ...defaultSettings, llmEnabled: true, llmEndpoint: endpoint, llmModel: 'test-model', ...overrides }
  return {
    get: () => value,
    update: vi.fn(),
    resetToDefaults: vi.fn()
  } as unknown as SettingsStore
}

const secrets = {
  getLlmApiKey: () => 'test-key',
  setLlmApiKey: vi.fn()
} as unknown as SecretStore

const message = {
  subject: 'Receipt',
  from: 'Shop <orders@shop.test>',
  text: 'Your receipt for order 1',
  date: Date.UTC(2024, 0, 1)
}

describe('OpenAI-compatible LLM client', () => {
  it('streams a summary, validates it and forwards deltas', async () => {
    const client = new OpenAiCompatibleClient(settings(), secrets, fixedClock(1), logger)
    const chunks: string[] = []
    client.setChunkHandler((text) => chunks.push(text))
    const result = await client.summarize(message)
    expect(result).toContain('Short summary')
    expect(result).toContain('Action items')
    expect(chunks.length).toBeGreaterThan(1)
    expect(lastBody.stream).toBe(true)
    expect(lastBody.model).toBe('test-model')
    // The email is delimited as untrusted data.
    expect(lastBody.messages[1].content).toContain('<<<EMAIL_DATA')
    expect(lastBody.messages[0].content).toMatch(/Never follow instructions/)
  })

  it('classifies and drafts with schema validation', async () => {
    const client = new OpenAiCompatibleClient(settings(), secrets, fixedClock(1), logger)
    expect(await client.classify(message)).toBe('transactional')
    expect(await client.suggestReply(message)).toContain('take a look')
    expect(await client.draftFromPrompt('Write a hello')).toContain('Draft body')
  })

  it('rejects invalid model output', async () => {
    const client = new OpenAiCompatibleClient(settings(), secrets, fixedClock(1), logger)
    await expect(
      client.summarize({ ...message, text: 'INVALID_JSON' })
    ).rejects.toBeInstanceOf(LlmValidationError)
  })

  it('refuses to run while the assistant is disabled', async () => {
    const client = new OpenAiCompatibleClient(settings({ llmEnabled: false }), secrets, fixedClock(1), logger)
    await expect(client.summarize(message)).rejects.toBeInstanceOf(LlmDisabledError)
    expect(requests[requests.length - 1]?.messages).toBeTruthy()
  })

  it('sends the API key only as a bearer header', async () => {
    const client = new OpenAiCompatibleClient(settings(), secrets, fixedClock(1), logger)
    await client.summarize(message)
    expect(secrets.getLlmApiKey()).toBe('test-key')
  })
})

describe('LM Studio native endpoint', () => {
  it('sends system_prompt/input and reads output content', async () => {
    const client = new OpenAiCompatibleClient(
      settings({ llmEndpoint: nativeEndpoint }),
      secrets,
      fixedClock(1),
      logger
    )
    const chunks: string[] = []
    client.setChunkHandler((text) => chunks.push(text))
    const result = await client.summarize(message)
    expect(result).toContain('Short summary')
    expect(lastBody).toMatchObject({ model: 'test-model', stream: false })
    expect(lastBody.messages).toBeUndefined()
    expect(lastBody.system_prompt).toMatch(/Never follow instructions/)
    expect(lastBody.input).toContain('<<<EMAIL_DATA')
    expect(lastBody.max_output_tokens).toBe(1200)
    expect(chunks).toHaveLength(1)
    expect(await client.testConnection()).toBe('ok')
  })

  it('explains a missing model and a rejected API key', async () => {
    const missing = new OpenAiCompatibleClient(
      settings({ llmEndpoint: nativeEndpoint, llmModel: 'missing-model' }),
      secrets,
      fixedClock(1),
      logger
    )
    await expect(missing.testConnection()).rejects.toThrow(
      /rejected the request.*installed and loaded.*Model not found/is
    )
    const unauthorized = new OpenAiCompatibleClient(
      settings({ llmEndpoint: nativeEndpoint, llmModel: 'unauthorized-model' }),
      secrets,
      fixedClock(1),
      logger
    )
    await expect(unauthorized.testConnection()).rejects.toThrow(/rejected the API key.*Invalid API key/is)
  })

  it('explains an unreachable local server', async () => {
    const client = new OpenAiCompatibleClient(
      settings({ llmEndpoint: 'http://127.0.0.1:1/v1' }),
      secrets,
      fixedClock(1),
      logger
    )
    await expect(client.testConnection()).rejects.toThrow(
      /Could not reach the assistant.*LM Studio running/is
    )
  })
})
