import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export class OAuthCallbackError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'OAuthCallbackError'
  }
}

export interface LoopbackServer {
  redirectUri: string
  callback: Promise<URL>
  close(): Promise<void>
}

const okPage = `<!doctype html><html><head><meta charset="utf-8"><title>SimpleMail</title>
<style>body{font-family:Segoe UI,system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#1a1c1f}</style>
</head><body><h1>Signed in</h1><p>You can close this window and return to SimpleMail.</p></body></html>`

const errPage = `<!doctype html><html><head><meta charset="utf-8"><title>SimpleMail</title></head>
<body><h1>Sign-in failed</h1><p>Return to SimpleMail and try again.</p></body></html>`

/**
 * Loopback redirect listener (AUTH-02): binds 127.0.0.1 on a random free port,
 * accepts exactly one callback, validates state, then closes.
 */
export async function startLoopbackServer(
  expectedState: string,
  opts: { timeoutMs?: number; path?: string } = {}
): Promise<LoopbackServer> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000
  const expectedPath = opts.path ?? '/callback'
  let settle: {
    resolve: (url: URL) => void
    reject: (err: Error) => void
  } = { resolve: () => {}, reject: () => {} }

  const callback = new Promise<URL>((resolve, reject) => {
    settle = { resolve, reject }
  })

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    if (url.pathname !== expectedPath) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('Not found')
      return
    }
    const state = url.searchParams.get('state') ?? ''
    if (state !== expectedState) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
      res.end(errPage)
      settle.reject(new OAuthCallbackError('state_mismatch', 'OAuth state did not match'))
      return
    }
    const error = url.searchParams.get('error')
    if (error) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
      res.end(errPage)
      settle.reject(new OAuthCallbackError(error, url.searchParams.get('error_description') ?? error))
      return
    }
    if (!url.searchParams.get('code')) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
      res.end(errPage)
      settle.reject(new OAuthCallbackError('missing_code', 'Callback did not include an authorization code'))
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(okPage)
    settle.resolve(url)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const timer = setTimeout(() => {
    settle.reject(new OAuthCallbackError('timeout', 'Sign-in timed out'))
  }, timeoutMs)
  timer.unref?.()

  const close = async (): Promise<void> => {
    clearTimeout(timer)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  const cleanup = (): void => {
    clearTimeout(timer)
    server.close()
  }
  void callback.then(cleanup, cleanup)

  const address = server.address() as AddressInfo
  return {
    redirectUri: `http://127.0.0.1:${address.port}${expectedPath}`,
    callback,
    close
  }
}
