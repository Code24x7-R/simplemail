import type { load } from 'cheerio'
import {
  ALLOWED_DISPLAY_VALUES,
  ALLOWED_STYLE_PROPERTIES,
  DANGEROUS_STYLE_PATTERNS,
  MAX_STYLE_VALUE_LENGTH
} from './policy'

/** Filters an inline style attribute. Returns '' when nothing survives. */
export function filterInlineStyle(style: string): string {
  const out: string[] = []
  for (const rawDecl of style.split(';')) {
    const idx = rawDecl.indexOf(':')
    if (idx < 0) continue
    const prop = rawDecl.slice(0, idx).trim().toLowerCase()
    const value = rawDecl.slice(idx + 1).trim()
    if (!ALLOWED_STYLE_PROPERTIES.has(prop)) continue
    if (!value || value.length > MAX_STYLE_VALUE_LENGTH) continue
    const lower = value.toLowerCase().replace(/\s+/g, ' ')
    if (DANGEROUS_STYLE_PATTERNS.some((p) => lower.includes(p))) continue
    if (lower.includes('position')) continue
    if (/[<>\\]/.test(value)) continue
    if (prop === 'display' && !ALLOWED_DISPLAY_VALUES.has(lower)) continue
    out.push(`${prop}: ${value}`)
  }
  return out.join('; ')
}

type CheerioApi = ReturnType<typeof load>

interface CssRule {
  selector: string
  declarations: string
}

/** Extracts only plain CSS rules; at-rules, @import, @font-face and @media are dropped. */
function extractCssRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CssRule[] = []
  let index = 0
  while (index < text.length && rules.length < 3000) {
    const open = text.indexOf('{', index)
    if (open < 0) break
    const selectorText = text.slice(index, open).trim()
    let depth = 1
    let cursor = open + 1
    while (cursor < text.length && depth > 0) {
      if (text[cursor] === '{') depth += 1
      else if (text[cursor] === '}') depth -= 1
      cursor += 1
    }
    if (depth !== 0) break
    const body = text.slice(open + 1, cursor - 1)
    index = cursor
    if (!selectorText || selectorText.startsWith('@')) continue
    for (const part of selectorText.split(',')) {
      const selector = part.trim()
      if (!selector || selector.length > 400 || /[{}@]/.test(selector) || /:has\(/i.test(selector)) {
        continue
      }
      rules.push({ selector, declarations: body })
    }
  }
  return rules
}

function parseStyleDeclarations(style: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const declaration of filterInlineStyle(style).split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    if (property && value) values.set(property, value)
  }
  return values
}

function serializeStyle(values: Map<string, string>): string {
  return [...values.entries()].map(([property, value]) => `${property}: ${value}`).join('; ')
}

/**
 * Hoists safe, filtered declarations from <style> blocks into inline styles.
 * Original inline styles always win. This restores class-based colours used by
 * providers (for example Google security alerts) without keeping active CSS.
 */
export function applyStyleSheet(
  $: CheerioApi,
  css: string,
  inlineStyles: Map<unknown, Map<string, string>>
): void {
  const cssStyles = new Map<unknown, Map<string, string>>()
  for (const rule of extractCssRules(css)) {
    let matched: ReturnType<CheerioApi>
    try {
      matched = $(rule.selector)
    } catch {
      continue
    }
    const declarations = parseStyleDeclarations(rule.declarations)
    if (!declarations.size) continue
    matched.each((_, element) => {
      const inline = inlineStyles.get(element)
      const target = cssStyles.get(element) ?? new Map<string, string>()
      for (const [property, value] of declarations) {
        if (!inline?.has(property)) target.set(property, value)
      }
      cssStyles.set(element, target)
    })
  }
  for (const [element, cssValues] of cssStyles) {
    const inline = inlineStyles.get(element) ?? new Map<string, string>()
    const merged = new Map<string, string>([...cssValues.entries()])
    for (const [property, value] of inline) merged.set(property, value)
    $(element as never).attr('style', serializeStyle(merged))
  }
}

type Rgb = [number, number, number]

const NAMED_COLORS: Record<string, Rgb> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  maroon: [128, 0, 0],
  navy: [0, 0, 128],
  teal: [0, 128, 128],
  olive: [128, 128, 0],
  lime: [0, 255, 0],
  aqua: [0, 255, 255],
  cyan: [0, 255, 255],
  fuchsia: [255, 0, 255],
  magenta: [255, 0, 255],
  purple: [128, 0, 128],
  orange: [255, 165, 0],
  charcoal: [54, 69, 79]
}

function parseColor(raw: string | undefined): Rgb | null {
  if (!raw) return null
  const value = raw.replace(/!important/i, '').trim().toLowerCase()
  if (!value || value === 'transparent' || value === 'inherit' || value === 'currentcolor') {
    return null
  }
  const named = NAMED_COLORS[value]
  if (named) return named
  const hex = value.match(/^#([0-9a-f]{3,8})$/)
  if (hex) {
    const digits = hex[1]
    if (digits.length === 3 || digits.length === 4) {
      return [
        parseInt(digits[0] + digits[0], 16),
        parseInt(digits[1] + digits[1], 16),
        parseInt(digits[2] + digits[2], 16)
      ]
    }
    if (digits.length === 6 || digits.length === 8) {
      return [
        parseInt(digits.slice(0, 2), 16),
        parseInt(digits.slice(2, 4), 16),
        parseInt(digits.slice(4, 6), 16)
      ]
    }
    return null
  }
  const rgb = value.match(/^rgba?\(([^)]+)\)$/)
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean)
    if (parts.length >= 3) {
      const channel = (part: string): number =>
        part.endsWith('%')
          ? Math.round((Number.parseFloat(part) / 100) * 255)
          : Number.parseFloat(part)
      const channels = parts.slice(0, 3).map(channel)
      if (channels.every((channelValue) => Number.isFinite(channelValue))) {
        return [
          Math.max(0, Math.min(255, Math.round(channels[0]))),
          Math.max(0, Math.min(255, Math.round(channels[1]))),
          Math.max(0, Math.min(255, Math.round(channels[2])))
        ]
      }
    }
  }
  return null
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function hexColor([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

function bestTextColor(background: Rgb): Rgb {
  const white: Rgb = [255, 255, 255]
  const black: Rgb = [0, 0, 0]
  return contrastRatio(background, white) >= contrastRatio(background, black) ? white : black
}

/**
 * Adjusts text colour only when it would be unreadable against the effective
 * background (WCAG contrast < 3.5). This fixes black-on-charcoal emails whose
 * colour came from a stripped stylesheet, while leaving adequate colours alone.
 */
export function enforceContrast($: CheerioApi): void {
  const backgroundColorOf = (element: unknown, style: Map<string, string>): Rgb | null => {
    const raw =
      style.get('background-color') ??
      style.get('background') ??
      ($(element as never).attr('bgcolor') ?? undefined)
    if (!raw) return null
    const token = raw.match(/#[0-9a-f]{3,8}|rgba?\([^)]*\)|\b[a-z]+\b/i)?.[0]
    return parseColor(token)
  }

  const walk = (
    element: unknown,
    inheritedColor: Rgb,
    inheritedBackground: Rgb,
    inheritedExplicitBackground: boolean
  ): void => {
    const $element = $(element as never)
    const style = parseStyleDeclarations($element.attr('style') ?? '')
    const ownBackground = backgroundColorOf(element, style)
    const background = ownBackground ?? inheritedBackground
    const explicitBackground = inheritedExplicitBackground || ownBackground !== null
    const ownColor = parseColor(style.get('color')) ?? parseColor($element.attr('color'))
    let color = ownColor ?? inheritedColor
    // Only correct text on an explicitly coloured surface. Default white
    // surfaces keep intentional muted greys used by providers.
    if (explicitBackground && contrastRatio(background, color) < 3.5) {
      color = bestTextColor(background)
      style.set('color', hexColor(color))
      $element.attr('style', serializeStyle(style))
    }
    for (const child of $element.children().toArray()) {
      walk(child, color, background, explicitBackground)
    }
  }

  for (const root of $.root().children().toArray()) {
    walk(root, [26, 28, 31], [255, 255, 255], false)
  }
}
