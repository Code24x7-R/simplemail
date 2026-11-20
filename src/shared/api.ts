import type { IpcChannel, IpcRequestMap } from './ipc-schema'

export type EventChannel =
  | 'mail:updated'
  | 'mail:new-arrival'
  | 'mail:sync-progress'
  | 'mail:queued'
  | 'mail:outbox-error'
  | 'mail:sync-error'
  | 'mail:classification-progress'
  | 'sort:rule-offer'
  | 'auth:needs-reauth'
  | 'auth:progress'
  | 'auth:resolved'
  | 'auth:vault-unavailable'
  | 'accounts:changed'
  | 'archives:changed'
  | 'pst:progress'
  | 'pst:done'
  | 'pst:error'
  | 'pst:cancelled'
  | 'pst:warning'
  | 'llm:chunk'

export interface SimpleMailApi {
  invoke<K extends IpcChannel>(channel: K, payload: IpcRequestMap[K]): Promise<unknown>
  on(channel: EventChannel, listener: (payload: unknown) => void): () => void
  platform: string
}

export const EVENT_CHANNELS: EventChannel[] = [
  'mail:updated',
  'mail:new-arrival',
  'mail:sync-progress',
  'mail:queued',
  'mail:outbox-error',
  'mail:sync-error',
  'mail:classification-progress',
  'sort:rule-offer',
  'auth:needs-reauth',
  'auth:progress',
  'auth:resolved',
  'auth:vault-unavailable',
  'accounts:changed',
  'archives:changed',
  'pst:progress',
  'pst:done',
  'pst:error',
  'pst:cancelled',
  'pst:warning',
  'llm:chunk'
]
