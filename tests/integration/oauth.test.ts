import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OAuthService, type OAuthSecretStore } from '@main/auth/oauth'
import { MockOAuthServer } from '@main/demo/mock-oauth'
import { TokenError } from '@shared/oauth/token-manager'
import type { AuthProgress } from '@shared/types'
import { defaultSettings } from '@shared/settings'
import type { SettingsStore } from '@main/settings-store'
import { fixedClock } from '@shared/runtime'
import { webRandom } from '@shared/runtime'

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

function settingsWith(clientId: string): SettingsStore {
  return {
    get: () => ({ ...defaultSettings, oauthClientIds: { google: clientId } }),
    update: vi.fn(),
    resetToDefaults: vi.fn()
  } as unknown as SettingsStore
}

describe('OAuth2 + PKCE against the mock provider', () => {
  let server: MockOAuthServer
  let issuer = ''

  beforeAll(async () => {
    server = new MockOAuthServer({ email: 'demo@simplemail.test', clientId: 'test-client' })
    const started = await server.start()
    issuer = started.issuer
    process.env.SIMPLEMAIL_ISSUER_GOOGLE = issuer
    process.env.SIMPLEMAIL_CLIENT_GOOGLE = 'test-client'
  })

  afterAll(async () => {
    delete process.env.SIMPLEMAIL_ISSUER_GOOGLE
    delete process.env.SIMPLEMAIL_CLIENT_GOOGLE
    await server.stop()
  })

  const openBrowser = async (url: string): Promise<void> => {
    const authorization = await fetch(url, { redirect: 'manual' })
    expect(authorization.status).toBe(302)
    const location = authorization.headers.get('location')
    expect(location).toBeTruthy()
    const callback = await fetch(location as string, { redirect: 'manual' })
    expect([200, 400]).toContain(callback.status)
  }

  function service(
    secrets?: OAuthSecretStore,
    onProgress?: (progress: AuthProgress) => void
  ): OAuthService {
    return new OAuthService({
      settings: settingsWith(process.env.SIMPLEMAIL_CLIENT_GOOGLE ?? 'test-client'),
      clock: fixedClock(1_000_000),
      random: webRandom,
      logger,
      secrets,
      openBrowser,
      timeoutMs: 15_000,
      onProgress
    })
  }

  it('completes discovery, authorization code exchange and PKCE', async () => {
    const result = await service().startAuth('google')
    expect(server.authorizationRequests.at(-1)?.prompt).toBe('select_account consent')
    expect(result.account.email).toBe('demo@simplemail.test')
    expect(result.account.provider).toBe('google')
    expect(result.tokens.accessToken).toMatch(/^at-/)
    expect(result.tokens.refreshToken).toMatch(/^rt-/)
    expect(result.tokens.expiresAt).toBeGreaterThan(Date.now() + 30 * 60_000)
    const tokenRequest = server.tokenRequests.at(-1)!
    expect(tokenRequest.grant_type).toBe('authorization_code')
    expect(tokenRequest.code_verifier).toBeTruthy()
    expect(tokenRequest.client_secret).toBeUndefined()
  })

  it('reports progress from browser wait through token verification', async () => {
    const phases: AuthProgress[] = []
    await service(undefined, (progress) => phases.push(progress)).startAuth('google')
    const sequence = phases.map((progress) => progress.phase)
    expect(sequence).toEqual(
      expect.arrayContaining(['start', 'browser', 'waiting', 'exchange', 'verify'])
    )
    expect(phases.find((progress) => progress.phase === 'waiting')?.message).toMatch(
      /Waiting for Google/i
    )
    expect(phases.some((progress) => progress.message.includes('Signed in as'))).toBe(true)
  })

  it('refreshes tokens and surfaces a revoked refresh token as invalid_grant', async () => {
    const oauth = service()
    const auth = await oauth.startAuth('google')
    const refresh = oauth.createRefreshFn('google')
    const refreshed = await refresh({ accountId: auth.account.id, refreshToken: auth.tokens.refreshToken! })
    expect(refreshed.accessToken).not.toBe(auth.tokens.accessToken)
    expect(refreshed.refreshToken).toBeTruthy()

    server.revokeAllRefreshTokens()
    await expect(
      refresh({ accountId: auth.account.id, refreshToken: refreshed.refreshToken! })
    ).rejects.toBeInstanceOf(TokenError)
    await expect(
      refresh({ accountId: auth.account.id, refreshToken: refreshed.refreshToken! })
    ).rejects.toMatchObject({ kind: 'invalid_grant' })
  })

  it('revokes a refresh token when the provider supports revocation', async () => {
    const oauth = service()
    const auth = await oauth.startAuth('google')
    const revoked = await oauth.revoke('google', auth.tokens.refreshToken!)
    expect(revoked).toBe(true)
    expect(server.revoked).toContain(auth.tokens.refreshToken)
  })

  it('falls back to verified ID-token claims when userinfo is unavailable', async () => {
    server.setUserinfoFails(true)
    try {
      const result = await service().startAuth('google')
      expect(result.account.email).toBe('demo@simplemail.test')
    } finally {
      server.setUserinfoFails(false)
    }
  })

  it('sends the configured Google desktop client secret at token exchange', async () => {
    const secured = new MockOAuthServer({
      email: 'demo@simplemail.test',
      clientId: 'secure-client',
      requireClientSecret: true,
      clientSecret: 's3cret'
    })
    const started = await secured.start()
    const previous = {
      issuer: process.env.SIMPLEMAIL_ISSUER_GOOGLE,
      client: process.env.SIMPLEMAIL_CLIENT_GOOGLE
    }
    process.env.SIMPLEMAIL_ISSUER_GOOGLE = started.issuer
    process.env.SIMPLEMAIL_CLIENT_GOOGLE = 'secure-client'
    try {
      const secretStore: OAuthSecretStore = { getOAuthClientSecret: () => 's3cret' }
      const result = await service(secretStore).startAuth('google')
      expect(result.account.email).toBe('demo@simplemail.test')
      expect(secured.tokenRequests.at(-1)?.client_secret).toBe('s3cret')

      await expect(service().startAuth('google')).rejects.toThrow(/client secret/i)
    } finally {
      if (previous.issuer) process.env.SIMPLEMAIL_ISSUER_GOOGLE = previous.issuer
      if (previous.client) process.env.SIMPLEMAIL_CLIENT_GOOGLE = previous.client
      await secured.stop()
    }
  })

  it('rejects sign-in when Gmail access was not granted', async () => {
    const partial = new MockOAuthServer({
      email: 'demo@simplemail.test',
      clientId: 'partial-client',
      omitScopes: ['https://mail.google.com/']
    })
    const started = await partial.start()
    const previous = {
      issuer: process.env.SIMPLEMAIL_ISSUER_GOOGLE,
      client: process.env.SIMPLEMAIL_CLIENT_GOOGLE
    }
    process.env.SIMPLEMAIL_ISSUER_GOOGLE = started.issuer
    process.env.SIMPLEMAIL_CLIENT_GOOGLE = 'partial-client'
    try {
      await expect(service().startAuth('google')).rejects.toThrow(/did not grant mail access/i)
    } finally {
      if (previous.issuer) process.env.SIMPLEMAIL_ISSUER_GOOGLE = previous.issuer
      if (previous.client) process.env.SIMPLEMAIL_CLIENT_GOOGLE = previous.client
      await partial.stop()
    }
  })

  it('turns Google access_denied into test-user guidance', async () => {
    const denied = new MockOAuthServer({
      email: 'second@simplemail.test',
      clientId: 'test-client',
      authorizationError: 'access_denied',
      authorizationErrorDescription: 'The user denied the request'
    })
    const started = await denied.start()
    const previous = {
      issuer: process.env.SIMPLEMAIL_ISSUER_GOOGLE,
      client: process.env.SIMPLEMAIL_CLIENT_GOOGLE
    }
    process.env.SIMPLEMAIL_ISSUER_GOOGLE = started.issuer
    process.env.SIMPLEMAIL_CLIENT_GOOGLE = 'test-client'
    try {
      await expect(service().startAuth('google')).rejects.toThrow(/Test users/i)
    } finally {
      if (previous.issuer) process.env.SIMPLEMAIL_ISSUER_GOOGLE = previous.issuer
      if (previous.client) process.env.SIMPLEMAIL_CLIENT_GOOGLE = previous.client
      await denied.stop()
    }
  })

  it('rejects clients with no configured client id', async () => {
    const oauth = new OAuthService({
      settings: settingsWith(''),
      clock: fixedClock(1),
      random: webRandom,
      logger,
      openBrowser: async () => {}
    })
    delete process.env.SIMPLEMAIL_CLIENT_GOOGLE
    await expect(oauth.startAuth('google')).rejects.toThrow(/client ID/i)
    process.env.SIMPLEMAIL_CLIENT_GOOGLE = 'test-client'
  })
})
