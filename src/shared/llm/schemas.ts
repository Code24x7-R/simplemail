import { z } from 'zod'
import type { Category } from '../types'
import { isCategory } from '../sort/classify'

export const categorySchema = z.enum(['personal', 'transactional', 'subscription', 'promotion', 'notification'])

export const summarySchema = z.object({
  summary: z.string().min(1).max(4000),
  actionItems: z.array(z.string().max(500)).max(10).optional()
})

export const replySchema = z.object({
  reply: z.string().min(1).max(8000)
})

export const classifySchema = z.object({
  category: categorySchema,
  reason: z.string().max(500).optional()
})

export const draftSchema = z.object({
  subject: z.string().max(300).optional(),
  body: z.string().min(1).max(8000)
})

export class LlmValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LlmValidationError'
  }
}

export function extractJson(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new LlmValidationError('Model output contained no JSON object')
  const slice = text.slice(start, end + 1)
  try {
    return JSON.parse(slice)
  } catch {
    throw new LlmValidationError('Model output was not valid JSON')
  }
}

export interface ParsedLlm {
  summary?: string
  actionItems?: string[]
  reply?: string
  category?: Category
  reason?: string
  subject?: string
  body?: string
}

export function parseLlmResponse(kind: 'summarize' | 'suggestReply' | 'classify' | 'draft', raw: string): ParsedLlm {
  const data = extractJson(raw)
  switch (kind) {
    case 'summarize': {
      const parsed = summarySchema.safeParse(data)
      if (!parsed.success) throw new LlmValidationError('Invalid summary response')
      return { summary: parsed.data.summary, actionItems: parsed.data.actionItems }
    }
    case 'suggestReply': {
      const parsed = replySchema.safeParse(data)
      if (!parsed.success) throw new LlmValidationError('Invalid reply response')
      return { reply: parsed.data.reply }
    }
    case 'classify': {
      const parsed = classifySchema.safeParse(data)
      if (!parsed.success) throw new LlmValidationError('Invalid classification response')
      if (!isCategory(parsed.data.category)) throw new LlmValidationError('Unknown category')
      return { category: parsed.data.category, reason: parsed.data.reason }
    }
    case 'draft': {
      const parsed = draftSchema.safeParse(data)
      if (!parsed.success) throw new LlmValidationError('Invalid draft response')
      return { subject: parsed.data.subject, body: parsed.data.body }
    }
  }
}
