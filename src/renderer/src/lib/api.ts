import type { IpcChannel, IpcRequestMap } from '@shared/ipc-schema'

export async function invoke<K extends IpcChannel>(
  channel: K,
  payload: IpcRequestMap[K]
): Promise<any> {
  return window.simplemail.invoke(channel, payload)
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  return String(err)
}
