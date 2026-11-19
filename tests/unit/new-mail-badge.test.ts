import { describe, expect, it } from 'vitest'
import { inflateSync } from 'node:zlib'
import { BADGE_SIZE, badgeLabel, isBackgroundAttention, renderBadgePng } from '@main/notify/badge'

function idat(png: Buffer): Buffer {
  let offset = 8
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.subarray(offset + 4, offset + 8).toString('ascii')
    const data = png.subarray(offset + 8, offset + 8 + length)
    if (type === 'IDAT') return data
    offset += 12 + length
  }
  throw new Error('IDAT chunk not found')
}

function pixels(png: Buffer): Uint8Array {
  const raw = inflateSync(idat(png))
  const stride = BADGE_SIZE * 4
  const rgba = new Uint8Array(BADGE_SIZE * BADGE_SIZE * 4)
  for (let y = 0; y < BADGE_SIZE; y++) {
    expect(raw[y * (stride + 1)]).toBe(0)
    raw.copy(rgba, y * stride, y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
  }
  return rgba
}

describe('new-mail badge', () => {
  it('caps the label in the conventional way', () => {
    expect(badgeLabel(1)).toBe('1')
    expect(badgeLabel(42)).toBe('42')
    expect(badgeLabel(99)).toBe('99')
    expect(badgeLabel(100)).toBe('99+')
    expect(badgeLabel(-3)).toBe('0')
    expect(badgeLabel(Number.NaN)).toBe('0')
  })

  it('treats minimised windows and unfocused visible windows as background', () => {
    expect(isBackgroundAttention({ visible: false, minimized: true, focused: true })).toBe(true)
    expect(isBackgroundAttention({ visible: true, minimized: false, focused: false })).toBe(true)
    expect(isBackgroundAttention({ visible: true, minimized: false, focused: true })).toBe(false)
    expect(isBackgroundAttention({ visible: false, minimized: false, focused: false })).toBe(false)
  })

  it('renders a 32x32 RGBA PNG with a red disc and white digits', () => {
    const png = renderBadgePng(42)
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(png.readUInt32BE(16)).toBe(BADGE_SIZE)
    expect(png.readUInt32BE(20)).toBe(BADGE_SIZE)
    expect(png[24]).toBe(8)
    expect(png[25]).toBe(6)

    const rgba = pixels(png)
    let red = 0
    let white = 0
    let transparent = 0
    for (let index = 0; index < rgba.length; index += 4) {
      if (rgba[index + 3] === 0) transparent += 1
      if (rgba[index] === 211 && rgba[index + 1] === 47 && rgba[index + 2] === 47) red += 1
      if (rgba[index] === 255 && rgba[index + 1] === 255 && rgba[index + 2] === 255) white += 1
    }
    expect(transparent).toBeGreaterThan(0)
    expect(red).toBeGreaterThan(100)
    expect(white).toBeGreaterThan(20)
  })
})
