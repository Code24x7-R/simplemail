import type { SimpleMailApi } from '@shared/api'

declare global {
  interface Window {
    simplemail: SimpleMailApi
  }
}

export {}
