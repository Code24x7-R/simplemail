import { ExtractorPstReader } from './extractor-reader'

/**
 * Utility-process entry for PST parsing (PST-05). A malformed file can crash
 * this process without affecting the main process or the UI.
 */
let reader: ExtractorPstReader | null = null

interface Request {
  id: number
  cmd: 'open' | 'folders' | 'list' | 'message' | 'close' | 'ping'
  path?: string
  folderPath?: string
  offset?: number
  limit?: number
  uid?: number
}

const port = process.parentPort
if (port) {
  port.on('message', (event) => {
    const request = event.data as Request
    void handle(request)
  })
}

async function handle(request: Request): Promise<void> {
  const reply = (payload: Record<string, unknown>): void => {
    port?.postMessage({ id: request.id, ...payload })
  }
  try {
    switch (request.cmd) {
      case 'open': {
        reader = new ExtractorPstReader()
        const scan = await reader.open(String(request.path))
        reply({ ok: true, data: scan })
        break
      }
      case 'folders': {
        if (!reader) throw new Error('No PST open')
        reply({ ok: true, data: await reader.folders() })
        break
      }
      case 'list': {
        if (!reader) throw new Error('No PST open')
        reply({
          ok: true,
          data: await reader.listMessages(
            String(request.folderPath),
            Number(request.offset ?? 0),
            Math.min(Number(request.limit ?? 100), 500)
          )
        })
        break
      }
      case 'message': {
        if (!reader) throw new Error('No PST open')
        reply({ ok: true, data: await reader.message(Number(request.uid)) })
        break
      }
      case 'ping': {
        reply({ ok: true, data: { pong: true } })
        break
      }
      case 'close': {
        await reader?.close()
        reader = null
        reply({ ok: true })
        break
      }
      default:
        reply({ ok: false, error: 'Unknown command' })
    }
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : 'PST reader failed' })
  }
}
