import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

afterEach(() => cleanup())

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

if (!('ResizeObserver' in globalThis)) {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub
}

if (typeof window !== 'undefined') {
  ;(window as unknown as { simplemail: unknown }).simplemail = {
    invoke: vi.fn(async () => ({ messages: [], total: 0 })),
    on: vi.fn(() => () => {}),
    platform: 'win32'
  }
}
