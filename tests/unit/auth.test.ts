import { describe, expect, it, vi } from 'vitest'
import { TokenError, TokenManager } from '@shared/oauth/token-manager'
import type { Clock, TokenSet, TokenStore } from '@shared/types'
import { createHash, randomBytes } from 'node:crypto'
import { buildAuthorizationUrl, createPkce, parseCallbackUrl } from '@shared/oauth/pkce'
import { FakeRandom } from '@shared/runtime'
import { oauthFailureMessage } from '@shared/oauth/errors'

function clockAt(ms: number): Clock & { set(v: number): void } {
  let value = ms
  return { now: () => value, set: (v) => (value = v) }
}

class MemoryStore implements TokenStore {
  saved: TokenSet | null = null
  saves = 0
  constructor(private initial: TokenSet | null = null) {}
  async load(): Promise<TokenSet | null> {
    return this.initial
  }
  async save(_id: string, tokens: TokenSet): Promise<void> {
    this.saved = tokens
    this.saves += 1
    this.initial = tokens
  }
  async clear(): Promise<void> {
    this.initial = null
  }
}

const baseTokens = (expiresAt: number): TokenSet => ({
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt,
  tokenType: 'Bearer'
})

describe('TokenManager', () => {
  it('reuses a valid token', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() + 10 * 60_000))
    const refresh = vi.fn()
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh })
    const tokens = await manager.getAccessToken()
    expect(tokens.accessToken).toBe('access-1')
    expect(refresh).not.toHaveBeenCalled()
    expect(manager.status).toBe('valid')
  })

  it('refreshes within the 60s expiry margin', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() + 30_000))
    const refresh = vi.fn(async () => ({ accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: clock.now() + 3_600_000 }))
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh })
    const tokens = await manager.getAccessToken()
    expect(tokens.accessToken).toBe('access-2')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(store.saves).toBe(1)
  })

  it('deduplicates concurrent refreshes', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() - 1))
    let resolveRefresh: (t: TokenSet) => void = () => {}
    const pending = new Promise<TokenSet>((resolve) => {
      resolveRefresh = resolve
    })
    const refresh = vi.fn(() => pending)
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh })
    const p1 = manager.getAccessToken()
    const p2 = manager.getAccessToken()
    const p3 = manager.getAccessToken()
    await Promise.resolve()
    await Promise.resolve()
    resolveRefresh({ accessToken: 'access-3', refreshToken: 'r', expiresAt: clock.now() + 1000_000 })
    const results = await Promise.all([p1, p2, p3])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(results.map((r) => r.accessToken)).toEqual(['access-3', 'access-3', 'access-3'])
  })

  it('retries transient failures with backoff then succeeds', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() - 1))
    const sleep = vi.fn(async () => {})
    let calls = 0
    const refresh = vi.fn(async () => {
      calls += 1
      if (calls < 3) throw new TokenError('network', 'temporary')
      return { accessToken: 'access-4', refreshToken: 'r', expiresAt: clock.now() + 1000_000 }
    })
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh, sleep, maxAttempts: 3 })
    const tokens = await manager.getAccessToken()
    expect(tokens.accessToken).toBe('access-4')
    expect(refresh).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('enters needs-reauth immediately on invalid_grant (no retry)', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() - 1))
    const sleep = vi.fn(async () => {})
    const refresh = vi.fn(async () => {
      throw new TokenError('invalid_grant', 'revoked')
    })
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh, sleep, maxAttempts: 3 })
    await expect(manager.getAccessToken()).rejects.toThrow('revoked')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(manager.status).toBe('needs-reauth')
    await expect(manager.getAccessToken()).rejects.toMatchObject({ kind: 'invalid_grant' })
  })

  it('enters needs-reauth when no refresh token exists', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore({ accessToken: 'a', expiresAt: clock.now() - 1 })
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh: vi.fn() })
    await expect(manager.getAccessToken()).rejects.toMatchObject({ kind: 'no_refresh_token' })
    expect(manager.status).toBe('needs-reauth')
  })

  it('handles an auth failure with exactly one refresh attempt', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() + 1000_000))
    const refresh = vi.fn(async () => {
      throw new TokenError('invalid_grant', 'revoked')
    })
    const manager = new TokenManager({ accountId: 'a1', store, clock, refresh })
    await expect(manager.handleAuthFailure()).resolves.toBe(false)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(manager.status).toBe('needs-reauth')
  })

  it('reports an exhausted retry as an error, not needs-reauth', async () => {
    const clock = clockAt(1_000_000)
    const store = new MemoryStore(baseTokens(clock.now() - 1))
    const refresh = vi.fn(async () => {
      throw new TokenError('server', 'down')
    })
    const manager = new TokenManager({
      accountId: 'a1',
      store,
      clock,
      refresh,
      sleep: async () => {},
      maxAttempts: 2
    })
    await expect(manager.getAccessToken()).rejects.toMatchObject({ kind: 'server' })
    expect(manager.status).toBe('error')
  })
})

describe('PKCE and authorization URLs', () => {
  it('builds an S256 challenge that matches the verifier', async () => {
    const random = new FakeRandom('abc123', 'id-1')
    const pair = await createPkce(random, 32)
    const expected = createHash('sha256').update(pair.verifier).digest('base64url')
    expect(pair.challenge).toBe(expected)
    expect(pair.method).toBe('S256')
    expect(pair.verifier).not.toMatch(/[+/=]/)
  })

  it('produces different verifiers from a real random source', async () => {
    const a = await createPkce({ bytes: (n) => randomBytes(n).toString('base64url'), uuid: () => 'x' })
    const b = await createPkce({ bytes: (n) => randomBytes(n).toString('base64url'), uuid: () => 'x' })
    expect(a.verifier).not.toBe(b.verifier)
  })

  it('includes PKCE, state and scopes in the authorization URL', () => {
    const url = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: 'https://auth.example.com/authorize',
        clientId: 'client-1',
        redirectUri: 'http://127.0.0.1:1234/callback',
        scopes: ['openid', 'email'],
        state: 'state-1',
        codeChallenge: 'challenge-1'
      })
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('scope')).toBe('openid email')
    expect(url.searchParams.get('state')).toBe('state-1')
  })

  it('rejects missing required authorization inputs', () => {
    expect(() =>
      buildAuthorizationUrl({
        authorizationEndpoint: 'https://auth.example.com/authorize',
        clientId: '',
        redirectUri: 'http://127.0.0.1/cb',
        scopes: [],
        state: 's',
        codeChallenge: 'c'
      })
    ).toThrow()
  })

  it('parses a valid callback and rejects tampering', () => {
    expect(parseCallbackUrl('http://127.0.0.1:1/callback?code=abc&state=s1', 's1')).toEqual({
      code: 'abc',
      state: 's1',
      error: undefined
    })
    expect(parseCallbackUrl('http://127.0.0.1:1/callback?code=abc&state=evil', 's1').error).toBe('state_mismatch')
    expect(parseCallbackUrl('http://127.0.0.1:1/callback?error=access_denied&error_description=no', 's1').error).toBe('access_denied')
    expect(parseCallbackUrl('http://127.0.0.1:1/callback?state=s1', 's1').error).toBe('missing_code')
    expect(parseCallbackUrl('not a url', 's1').error).toBeDefined()
  })
})

describe('OAuth failure guidance', () => {
  it('explains that a Google Web application client needs a desktop client', () => {
    const message = oauthFailureMessage('google', 'invalid_request (client_secret is missing.)')
    expect(message).toMatch(/client secret/i)
    expect(message).toMatch(/Desktop app/i)
    expect(message).toMatch(/Settings → Accounts/)
  })

  it('explains Google access_denied for an additional account', () => {
    const message = oauthFailureMessage('google', 'access_denied: no')
    expect(message).toMatch(/access_denied/i)
    expect(message).toMatch(/Test users/i)
    expect(message).toMatch(/additional account/i)
    expect(message).toMatch(/Workspace administrator/i)
  })

  it('explains an OAuth browser timeout', () => {
    const message = oauthFailureMessage('google', 'timeout: Sign-in timed out')
    expect(message).toMatch(/not completed within 5 minutes/i)
    expect(message).toMatch(/Start the sign-in again/i)
  })

  it('explains Microsoft native-client configuration', () => {
    const message = oauthFailureMessage('microsoft', 'client_secret is missing')
    expect(message).toMatch(/client secret/i)
    expect(message).toMatch(/public client flows/i)
  })

  it('keeps useful provider messages for redirect and grant errors', () => {
    expect(oauthFailureMessage('google', 'redirect_uri_mismatch')).toMatch(/loopback 127\.0\.0\.1/i)
    expect(oauthFailureMessage('google', 'invalid_grant')).toMatch(/expired or was already used/i)
    expect(oauthFailureMessage('google', 'something else')).toBe('something else')
  })
})
