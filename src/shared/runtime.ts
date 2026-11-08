import type { RandomSource, Clock } from './types'

/**
 * WebCrypto-backed randomness. Available in Node >= 19 and in browsers, so it
 * works in shared modules without importing node:crypto (ARCH-01).
 */
export const webRandom: RandomSource = {
  bytes(length: number): string {
    const buf = new Uint8Array(length)
    globalThis.crypto.getRandomValues(buf)
    return base64url(buf)
  },
  uuid(): string {
    return globalThis.crypto.randomUUID()
  }
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export const fixedClock = (now: number): Clock => ({ now: () => now })

export class FakeRandom implements RandomSource {
  constructor(
    private readonly seed = 'x',
    private readonly uuidValue = '00000000-0000-4000-8000-000000000000'
  ) {}
  bytes(length: number): string {
    return this.seed.repeat(Math.ceil(length / this.seed.length) + 1).slice(0, length)
  }
  uuid(): string {
    return this.uuidValue
  }
}
