import { deflateSync } from 'node:zlib'

/**
 * Small, dependency-free PNG generator for the Windows taskbar overlay icon.
 * The main process cannot use a canvas, so digits are drawn from a 3x5 bitmap
 * font into an RGBA raster and encoded as a PNG.
 */

export const BADGE_SIZE = 32

const DIGITS: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '001', '001'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '+': ['000', '010', '111', '010', '000']
}

/** Windows badges are tiny; 99+ is the conventional overflow label. */
export function badgeLabel(count: number): string {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return value > 99 ? '99+' : String(value)
}

export interface WindowAttentionState {
  visible: boolean
  minimized: boolean
  focused: boolean
}

/**
 * A minimised Windows window reports `isVisible() === false`, so minimisation
 * must be checked before visibility. A hidden-but-not-minimised window (for
 * example during startup) is not background attention.
 */
export function isBackgroundAttention(state: WindowAttentionState): boolean {
  return state.minimized || (state.visible && !state.focused)
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, checksum])
}

function setPixel(pixels: Uint8Array, x: number, y: number, r: number, g: number, b: number): void {
  if (x < 0 || y < 0 || x >= BADGE_SIZE || y >= BADGE_SIZE) return
  const offset = (y * BADGE_SIZE + x) * 4
  pixels[offset] = r
  pixels[offset + 1] = g
  pixels[offset + 2] = b
  pixels[offset + 3] = 255
}

function drawLabel(pixels: Uint8Array, label: string): void {
  const scale = label.length <= 2 ? 3 : 2
  const glyphWidth = 3 * scale
  const gap = scale
  const totalWidth = label.length * glyphWidth + (label.length - 1) * gap
  const totalHeight = 5 * scale
  const startX = Math.floor((BADGE_SIZE - totalWidth) / 2)
  const startY = Math.floor((BADGE_SIZE - totalHeight) / 2)
  label.split('').forEach((character, index) => {
    const rows = DIGITS[character]
    if (!rows) return
    const originX = startX + index * (glyphWidth + gap)
    rows.forEach((row, rowIndex) => {
      row.split('').forEach((cell, columnIndex) => {
        if (cell !== '1') return
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            setPixel(
              pixels,
              originX + columnIndex * scale + dx,
              startY + rowIndex * scale + dy,
              255,
              255,
              255
            )
          }
        }
      })
    })
  })
}

/**
 * Renders a 32x32 RGBA PNG badge: white rim, red disc and a white count.
 * Returned as a Buffer so nativeImage can turn it into a taskbar icon.
 */
export function renderBadgePng(count: number): Buffer {
  const label = badgeLabel(count)
  const pixels = new Uint8Array(BADGE_SIZE * BADGE_SIZE * 4)
  const center = BADGE_SIZE / 2
  for (let y = 0; y < BADGE_SIZE; y++) {
    for (let x = 0; x < BADGE_SIZE; x++) {
      const dx = x + 0.5 - center
      const dy = y + 0.5 - center
      const distance = Math.sqrt(dx * dx + dy * dy)
      if (distance <= 15.5) setPixel(pixels, x, y, 255, 255, 255)
      if (distance <= 13.5) setPixel(pixels, x, y, 211, 47, 47)
    }
  }
  drawLabel(pixels, label)

  const header = Buffer.alloc(13)
  header.writeUInt32BE(BADGE_SIZE, 0)
  header.writeUInt32BE(BADGE_SIZE, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  header[10] = 0 // deflate
  header[11] = 0 // adaptive filtering
  header[12] = 0 // no interlace

  const stride = BADGE_SIZE * 4
  const raw = Buffer.alloc((stride + 1) * BADGE_SIZE)
  for (let y = 0; y < BADGE_SIZE; y++) {
    raw[y * (stride + 1)] = 0
    Buffer.from(pixels.buffer, pixels.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1
    )
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}
