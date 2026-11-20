import { Issuer, type Client } from 'openid-client'
import type {
  Account,
  AuthProgress,
  AuthProgressPhase,
  Clock,
  Logger,
  RandomSource,
  TokenSet
} from '@shared/types'
import type { OAuthProviderId } from '@shared/types'
import type { ProviderConfig } from '@shared/oauth/providers'
import { PROVIDERS } from '@shared/oauth/providers'
import { buildAuthorizationUrl, createPkce, parseCallbackUrl } from '@shared/oauth/pkce'
import { TokenError, type RefreshFn } from '@shared/oauth/token-manager'
import { oauthFailureMessage } from '@shared/oauth/errors'
import { OAuthCallbackError, startLoopbackServer } from './loopback'
import type { SettingsStore } from '../settings-store'

export interface ResolvedProvider {
  id: OAuthProviderId
  label: string
  issuer: string
  scopes: string[]
  clientId: string
  /** Google Desktop clients require the generated secret at token exchange. */
  clientSecret?: string
  config: ProviderConfig
}

export interface OAuthSecretStore {
  getOAuthClientSecret(provider: 'google' | 'microsoft'): string | null
}

export interface OAuthDeps {
  settings: SettingsStore
  clock: Clock
  random: RandomSource
  logger?: Logger
  openBrowser: (url: string) => Promise<void>
  /** DPAPI-backed secret store for providers that require a client secret. */
  secrets?: OAuthSecretStore
  /** Discovery timeout in ms. */
  timeoutMs?: number
  /** Live status for the renderer; never includes tokens or secrets. */
  onProgress?: (progress: AuthProgress) => void
}

function envKey(provider: string, name: string): string | undefined {
  return process.env[`SIMPLEMAIL_${name}_${provider.toUpperCase()}`]
}

/**
 * Resolves the provider runtime from settings plus test overrides.
 * Production builds ship no client IDs; the user supplies them (AUTH-03/09).
 */
export function resolveProvider(
  provider: 'google' | 'microsoft',
  settings: SettingsStore,
  secrets?: OAuthSecretStore
): ResolvedProvider {
  const config = PROVIDERS[provider]
  const clientId =
    envKey(provider, 'CLIENT') ?? settings.get().oauthClientIds[provider] ?? ''
  const issuer = envKey(provider, 'ISSUER') ?? config.issuer
  const scopes = envKey(provider, 'SCOPES')?.split(/[\s,]+/).filter(Boolean) ?? config.scopes
  const clientSecret =
    envKey(provider, 'SECRET') ?? secrets?.getOAuthClientSecret(provider) ?? undefined
  return {
    id: provider,
    label: config.label,
    issuer,
    scopes,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    config
  }
}

export interface AuthResult {
  account: Account
  tokens: TokenSet
  persistentVault: boolean
}

/**
 * OAuth2 authorization-code flow with PKCE (AUTH-01/02/03).
 * Uses openid-client for discovery and token exchange, and the shared pure
 * builder for the authorization URL so the URL is unit-testable.
 */
function emailFromIdToken(idToken: string | undefined): string | undefined {
  if (!idToken) return undefined
  try {
    const payload = idToken.split('.')[1]
    if (!payload) return undefined
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email?: string
      preferred_username?: string
    }
    return claims.email ?? claims.preferred_username
  } catch {
    return undefined
  }
}

export class OAuthService {
  private readonly issuers = new Map<string, Issuer>()

  constructor(private readonly deps: OAuthDeps) {}

  private progress(
    provider: OAuthProviderId,
    phase: AuthProgressPhase,
    message: string,
    accountId?: string
  ): void {
    try {
      this.deps.onProgress?.({
        provider,
        phase,
        message,
        ...(accountId ? { accountId } : {})
      })
    } catch {
      /* progress reporting must never break sign-in */
    }
  }

  private async issuer(url: string): Promise<Issuer> {
    const cached = this.issuers.get(url)
    if (cached) return cached
    const discovered = await Issuer.discover(url)
    this.issuers.set(url, discovered)
    return discovered
  }

  private authConfig(resolved: ResolvedProvider): {
    token_endpoint_auth_method: 'none' | 'client_secret_post'
    client_secret?: string
  } {
    return resolved.clientSecret
      ? { token_endpoint_auth_method: 'client_secret_post', client_secret: resolved.clientSecret }
      : { token_endpoint_auth_method: 'none' }
  }

  private makeClient(issuer: Issuer, redirectUri: string, resolved: ResolvedProvider): Client {
    return new issuer.Client({
      client_id: resolved.clientId,
      redirect_uris: [redirectUri],
      response_types: ['code'],
      ...this.authConfig(resolved)
    })
  }

  async startAuth(provider: 'google' | 'microsoft'): Promise<AuthResult> {
    const resolved = resolveProvider(provider, this.deps.settings, this.deps.secrets)
    if (!resolved.clientId) {
      throw new Error(
        `No OAuth client ID is configured for ${resolved.label}. Add one in Settings → Accounts, or set SIMPLEMAIL_CLIENT_${provider.toUpperCase()}.`
      )
    }
    return this.runFlow(resolved)
  }

  async runFlow(resolved: ResolvedProvider): Promise<AuthResult> {
    this.progress(resolved.id, 'start', `Contacting ${resolved.label}…`)
    const issuer = await this.issuer(resolved.issuer)
    const state = this.deps.random.uuid()
    const server = await startLoopbackServer(state, { timeoutMs: this.deps.timeoutMs ?? 5 * 60_000 })
    try {
      const client = this.makeClient(issuer, server.redirectUri, resolved)
      const pkce = await createPkce(this.deps.random)
      const extraParams: Record<string, string> =
        resolved.id === 'google'
          ? { access_type: 'offline', prompt: 'select_account consent', include_granted_scopes: 'true' }
          : { prompt: 'select_account' }
      const authUrl = buildAuthorizationUrl({
        authorizationEndpoint: issuer.metadata.authorization_endpoint ?? '',
        clientId: resolved.clientId,
        redirectUri: server.redirectUri,
        scopes: resolved.scopes,
        state,
        codeChallenge: pkce.challenge,
        extraParams
      })
      this.deps.logger?.info('opening OAuth consent', { provider: resolved.id })
      this.progress(resolved.id, 'browser', `Opening the ${resolved.label} sign-in page…`)
      await this.deps.openBrowser(authUrl)
      this.progress(
        resolved.id,
        'browser',
        `Browser opened. Complete sign-in and approve access for ${resolved.label}.`
      )
      this.progress(
        resolved.id,
        'waiting',
        `Waiting for ${resolved.label} to return control to SimpleMail. Keep this window open.`
      )
      const callbackUrl = await server.callback
      this.progress(
        resolved.id,
        'exchange',
        'Authorization received. Exchanging the sign-in code for tokens…'
      )
      const parsed = parseCallbackUrl(callbackUrl.toString(), state)
      if (!parsed.code) {
        const detail = parsed.error
          ? `${parsed.error}${parsed.errorDescription ? `: ${parsed.errorDescription}` : ''}`
          : (parsed.errorDescription ?? 'Sign-in was not completed')
        throw new TokenError('invalid_grant', oauthFailureMessage(resolved.id, detail))
      }
      // Providers now send `iss` (RFC 9207) and openid-client enforces it when
      // discovery advertises support. Pass the whole callback, not just code/state.
      const callbackParameters: Record<string, string> = {}
      for (const [key, value] of callbackUrl.searchParams) callbackParameters[key] = value
      const raw = await client.callback(server.redirectUri, callbackParameters, {
        code_verifier: pkce.verifier,
        state
      })
      const tokens = this.mapTokens(raw)
      this.progress(resolved.id, 'verify', 'Tokens received. Verifying mail access…')
      this.assertRequiredScopes(resolved, tokens)
      const email = await this.resolveEmail(client, tokens)
      this.progress(resolved.id, 'verify', `Signed in as ${email}. Preparing the account…`)
      const displayName = email.split('@')[0]
      const account: Account = {
        id: this.deps.random.uuid(),
        provider: resolved.id,
        email,
        displayName,
        createdAt: this.deps.clock.now()
      }
      return { account, tokens, persistentVault: true }
    } catch (err) {
      const message =
        err instanceof TokenError
          ? err.message
          : err instanceof OAuthCallbackError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : 'Sign-in failed'
      const friendly = err instanceof TokenError ? message : oauthFailureMessage(resolved.id, message)
      this.progress(resolved.id, 'error', friendly)
      if (err instanceof TokenError) throw err
      this.deps.logger?.warn('OAuth flow failed', { provider: resolved.id, reason: message })
      throw new TokenError('network', friendly)
    } finally {
      await server.close()
    }
  }

  private assertRequiredScopes(resolved: ResolvedProvider, tokens: TokenSet): void {
    if (!tokens.scope) return
    const granted = new Set(tokens.scope.split(/\s+/).filter(Boolean).map((s) => s.toLowerCase()))
    const missing = resolved.config.requiredScopes.filter(
      (scope) => !granted.has(scope.toLowerCase())
    )
    if (!missing.length) return
    const detail =
      resolved.id === 'google'
        ? 'In Google Cloud Console → OAuth consent screen → Data Access, add https://mail.google.com/ to the scopes, save, then sign in again.'
        : 'In Entra → App registrations → API permissions, add the IMAP and SMTP delegated permissions, grant consent, then sign in again.'
    throw new TokenError(
      'invalid_grant',
      `${resolved.label} did not grant mail access (missing: ${missing.join(', ')}). ${detail}`
    )
  }

  private async resolveEmail(client: Client, tokens: TokenSet): Promise<string> {
    try {
      const info = await client.userinfo(tokens.accessToken)
      const email = (info.email as string | undefined) ?? (info.preferred_username as string | undefined)
      if (email) return email
    } catch {
      /* fall through to the already-verified ID token */
    }
    const fromIdToken = emailFromIdToken(tokens.idToken)
    if (fromIdToken) return fromIdToken
    throw new TokenError(
      'network',
      'Sign-in succeeded, but the provider did not return an email address. Check that the email scope is granted for this OAuth client.'
    )
  }

  mapTokens(raw: {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    expires_at?: number
    scope?: string
    token_type?: string
    id_token?: string
  }): TokenSet {
    const expiresAt =
      typeof raw.expires_at === 'number'
        ? raw.expires_at * 1000
        : this.deps.clock.now() + (raw.expires_in ?? 3600) * 1000
    if (!raw.access_token) throw new TokenError('network', 'Token endpoint returned no access token')
    return {
      accessToken: raw.access_token,
      refreshToken: raw.refresh_token,
      expiresAt,
      scope: raw.scope,
      tokenType: raw.token_type,
      idToken: raw.id_token
    }
  }

  /** Returns a refresh function bound to a provider (used by TokenManager). */
  createRefreshFn(provider: 'google' | 'microsoft'): RefreshFn {
    return async ({ refreshToken }) => {
      const resolved = resolveProvider(provider, this.deps.settings, this.deps.secrets)
      const issuer = await this.issuer(resolved.issuer)
      const client = new issuer.Client({
        client_id: resolved.clientId,
        ...this.authConfig(resolved)
      })
      try {
        const raw = await client.refresh(refreshToken)
        return this.mapTokens(raw)
      } catch (err) {
        const code = (err as { error?: string }).error
        if (code === 'invalid_grant' || code === 'invalid_request') {
          throw new TokenError('invalid_grant', 'The sign-in is no longer valid; sign in again.')
        }
        throw new TokenError(
          'network',
          oauthFailureMessage(provider, err instanceof Error ? err.message : 'Token refresh failed')
        )
      }
    }
  }

  /** Best-effort token revocation on account removal (AUTH-08). */
  async revoke(provider: 'google' | 'microsoft', token: string): Promise<boolean> {
    try {
      const resolved = resolveProvider(provider, this.deps.settings, this.deps.secrets)
      const issuer = await this.issuer(resolved.issuer)
      const client = new issuer.Client({
        client_id: resolved.clientId,
        ...this.authConfig(resolved)
      })
      if (!issuer.metadata.revocation_endpoint) return false
      await client.revoke(token, 'refresh_token')
      return true
    } catch {
      return false
    }
  }
}
