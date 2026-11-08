import { contextBridge, ipcRenderer } from 'electron'
import { EVENT_CHANNELS, type EventChannel, type SimpleMailApi } from '@shared/api'

const listeners = new Map<EventChannel, Set<(payload: unknown) => void>>()
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  ipcRenderer.on('simplemail:event', (_event, message: { channel: EventChannel; payload: unknown }) => {
    const set = listeners.get(message.channel)
    if (!set) return
    for (const listener of set) {
      try {
        listener(message.payload)
      } catch {
        /* a renderer listener must never break the bridge */
      }
    }
  })
}

const api: SimpleMailApi = {
  invoke: (channel, payload) => ipcRenderer.invoke('simplemail:request', { channel, payload }),
  on: (channel, listener) => {
    if (!EVENT_CHANNELS.includes(channel)) throw new Error(`Unknown event channel ${channel}`)
    wire()
    let set = listeners.get(channel)
    if (!set) {
      set = new Set()
      listeners.set(channel, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
    }
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('simplemail', api)
