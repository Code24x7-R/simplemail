import { htmlToPlainText } from '../html/text'

export function replyQuoteBody(input: {
  text?: string
  html?: string
  snippet?: string
}): string {
  return (
    input.text?.trim() ||
    htmlToPlainText(input.html).trim() ||
    input.snippet?.trim() ||
    ''
  )
}

export function buildReplyQuote(input: {
  date: number
  from: string
  text?: string
  html?: string
  snippet?: string
}): string {
  const body = replyQuoteBody(input)
  const header = `\n\n---\nOn ${new Date(input.date).toLocaleString()}, ${input.from} wrote:\n`
  return body ? `${header}> ${body.split('\n').join('\n> ')}` : header
}
