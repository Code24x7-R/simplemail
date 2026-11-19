import { createServer, type Server } from 'node:http'
import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto'
import { URL } from 'node:url'

export interface MockOAuthOptions {
  /** Scopes to omit from the granted token response (simulate partial consent). */
  omitScopes?: string[]
  email?: string
  clientId?: string
  accessTokenTtlSeconds?: number
  /** Simulate providers whose userinfo endpoint is unavailable. */
  userinfoFails?: boolean
  /** Include RFC 9207 `iss` in the authorization response (Google does). */
  includeIss?: boolean
  /** Require client_secret at the token endpoint (Google Desktop clients do). */
  requireClientSecret?: boolean
  clientSecret?: string
  /** Return this OAuth error from /authorize instead of issuing a code. */
  authorizationError?: string
  authorizationErrorDescription?: string
}

interface PendingCode {
  redirectUri: string
  challenge?: string
  email: string
  scope?: string
}

/**
 * Local OAuth2/OIDC provider for integration tests (discovery, PKCE,
 * authorization code, refresh, userinfo, revocation).
 */
export class MockOAuthServer {
  private server: Server | null = null
  private readonly codes = new Map<string, PendingCode>()
  private readonly accessTokens = new Map<string, string>()
  private readonly refreshTokens = new Map<string, string>()
  readonly tokenRequests: Array<Record<string, string>> = []
  readonly authorizationRequests: Array<Record<string, string>> = []
  readonly revoked: string[] = []
  issuer = ''
  private email: string
  private clientId: string
  private ttl: number
  private userinfoFails: boolean
  private includeIss: boolean
  private requireClientSecret: boolean
  private clientSecret: string
  private authorizationError?: string
  private authorizationErrorDescription?: string
  private readonly omitScopes: string[]
  private readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 })

  constructor(options: MockOAuthOptions = {}) {
    this.email = options.email ?? 'demo@simplemail.test'
    this.clientId = options.clientId ?? 'test-client'
    this.ttl = options.accessTokenTtlSeconds ?? 3600
    this.userinfoFails = options.userinfoFails ?? false
    this.includeIss = options.includeIss ?? true
    this.requireClientSecret = options.requireClientSecret ?? false
    this.clientSecret = options.clientSecret ?? 'test-client-secret'
    this.omitScopes = options.omitScopes ?? []
    this.authorizationError = options.authorizationError
    this.authorizationErrorDescription = options.authorizationErrorDescription
  }

  async start(port = 0): Promise<{ port: number; issuer: string }> {
    this.server = createServer((req, res) => this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject)
      this.server?.listen(port, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (typeof address === 'string' || !address) throw new Error('Mock OAuth failed to bind')
    this.issuer = `http://127.0.0.1:${address.port}`
    return { port: address.port, issuer: this.issuer }
  }

  private idToken(email: string): string {
    const now = Math.floor(Date.now() / 1000)
    const header = { alg: 'RS256', kid: 'mock-key', typ: 'JWT' }
    const payload = {
      iss: this.issuer,
      sub: `user-${email}`,
      aud: this.clientId,
      iat: now,
      exp: now + 3600,
      email,
      email_verified: true
    }
    const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
    const signingInput = `${encode(header)}.${encode(payload)}`
    const signature = createSign('RSA-SHA256').update(signingInput).sign(this.keys.privateKey)
    return `${signingInput}.${signature.toString('base64url')}`
  }

  private issue(email = this.email): { access: string; refresh: string; idToken: string } {
    const access = `at-${randomUUID()}`
    const refresh = `rt-${randomUUID()}`
    this.accessTokens.set(access, email)
    this.refreshTokens.set(refresh, email)
    return { access, refresh, idToken: this.idToken(email) }
  }

  private json(res: import('node:http').ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(text)
  }

  private async handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.issuer || 'http://127.0.0.1')
    if (url.pathname === '/.well-known/openid-configuration') {
      return this.json(res, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        userinfo_endpoint: `${this.issuer}/userinfo`,
        revocation_endpoint: `${this.issuer}/revoke`,
        jwks_uri: `${this.issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile', 'offline_access'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true
      })
    }
    if (url.pathname === '/jwks') {
      const jwk = this.keys.publicKey.export({ format: 'jwk' })
      return this.json(res, 200, { keys: [{ ...jwk, kid: 'mock-key', alg: 'RS256', use: 'sig' }] })
    }
    if (url.pathname === '/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') ?? ''
      const state = url.searchParams.get('state') ?? ''
      const challenge = url.searchParams.get('code_challenge') ?? undefined
      const clientId = url.searchParams.get('client_id') ?? ''
      const request: Record<string, string> = {}
      for (const [key, value] of url.searchParams) request[key] = value
      this.authorizationRequests.push(request)
      if (!redirectUri || clientId !== this.clientId) {
        res.writeHead(400).end('invalid client or redirect')
        return
      }
      if (this.authorizationError) {
        const target = new URL(redirectUri)
        target.searchParams.set('error', this.authorizationError)
        if (this.authorizationErrorDescription) {
          target.searchParams.set('error_description', this.authorizationErrorDescription)
        }
        target.searchParams.set('state', state)
        if (this.includeIss) target.searchParams.set('iss', this.issuer)
        res.writeHead(302, { location: target.toString() })
        res.end()
        return
      }
      const code = `code-${randomUUID()}`
      this.codes.set(code, {
        redirectUri,
        challenge,
        email: this.email,
        scope: url.searchParams.get('scope') ?? undefined
      })
      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      target.searchParams.set('state', state)
      if (this.includeIss) target.searchParams.set('iss', this.issuer)
      res.writeHead(302, { location: target.toString() })
      res.end()
      return
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
      const body: Record<string, string> = {}
      for (const [k, v] of params) body[k] = v
      this.tokenRequests.push(body)
      if (this.requireClientSecret && body.client_secret !== this.clientSecret) {
        return this.json(res, 400, {
          error: 'invalid_request',
          error_description: 'client_secret is missing.'
        })
      }
      if (body.client_id !== this.clientId) {
        return this.json(res, 401, { error: 'invalid_client' })
      }
      if (body.grant_type === 'authorization_code') {
        const pending = this.codes.get(body.code ?? '')
        if (!pending) return this.json(res, 400, { error: 'invalid_grant', error_description: 'unknown code' })
        this.codes.delete(body.code ?? '')
        if (pending.challenge) {
          const verifier = body.code_verifier ?? ''
          const expected = createHash('sha256').update(verifier).digest('base64url')
          if (expected !== pending.challenge) {
            return this.json(res, 400, { error: 'invalid_grant', error_description: 'PKCE mismatch' })
          }
        }
        const tokens = this.issue(pending.email)
        const granted = (pending.scope ?? body.scope ?? 'openid email profile')
          .split(/\s+/)
          .filter((s) => s && !this.omitScopes.includes(s))
          .join(' ')
        return this.json(res, 200, {
          access_token: tokens.access,
          refresh_token: tokens.refresh,
          id_token: tokens.idToken,
          token_type: 'Bearer',
          expires_in: this.ttl,
          scope: granted
        })
      }
      if (body.grant_type === 'refresh_token') {
        const email = this.refreshTokens.get(body.refresh_token ?? '')
        if (!email) return this.json(res, 400, { error: 'invalid_grant', error_description: 'revoked' })
        this.refreshTokens.delete(body.refresh_token ?? '')
        const tokens = this.issue(email)
        return this.json(res, 200, {
          access_token: tokens.access,
          refresh_token: tokens.refresh,
          token_type: 'Bearer',
          expires_in: this.ttl
        })
      }
      return this.json(res, 400, { error: 'unsupported_grant_type' })
    }
    if (url.pathname === '/userinfo') {
      if (this.userinfoFails) return this.json(res, 503, { error: 'temporarily_unavailable' })
      const auth = req.headers.authorization ?? ''
      const token = auth.replace(/^Bearer\s+/i, '')
      const email = this.accessTokens.get(token)
      if (!email) return this.json(res, 401, { error: 'invalid_token' })
      return this.json(res, 200, { email, name: 'Demo User' })
    }
    if (url.pathname === '/revoke' && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
      const token = params.get('token') ?? ''
      this.revoked.push(token)
      this.refreshTokens.delete(token)
      return this.json(res, 200, {})
    }
    return this.json(res, 404, { error: 'not_found' })
  }

  /** Invalidates every refresh token to simulate a revoked sign-in. */
  revokeAllRefreshTokens(): void {
    this.refreshTokens.clear()
  }

  setUserinfoFails(value: boolean): void {
    this.userinfoFails = value
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve()
      this.server.close(() => resolve())
    })
    this.server = null
  }
}
