import type { RandomSource } from '../types'

export interface PkcePair {
  verifier: string
  challenge: string
  method: 'S256'
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** RFC 7636 S256 PKCE pair. Async because WebCrypto digest is async. */
export async function createPkce(random: RandomSource, verifierBytes = 32): Promise<PkcePair> {
  const verifier = random.bytes(verifierBytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: base64url(new Uint8Array(digest)), method: 'S256' }
}

export interface AuthorizationUrlInput {
  authorizationEndpoint: string
  clientId: string
  redirectUri: string
  scopes: string[]
  state: string
  codeChallenge: string
  extraParams?: Record<string, string>
}

/** Builds an authorization-code + PKCE URL. Deterministic and unit-tested. */
export function buildAuthorizationUrl(input: AuthorizationUrlInput): string {
  if (!input.authorizationEndpoint) throw new Error('authorizationEndpoint is required')
  if (!input.clientId) throw new Error('clientId is required')
  if (!input.redirectUri) throw new Error('redirectUri is required')
  if (!input.state) throw new Error('state is required')
  if (!input.codeChallenge) throw new Error('codeChallenge is required')

  const url = new URL(input.authorizationEndpoint)
  const params = url.searchParams
  params.set('response_type', 'code')
  params.set('client_id', input.clientId)
  params.set('redirect_uri', input.redirectUri)
  params.set('scope', input.scopes.join(' '))
  params.set('state', input.state)
  params.set('code_challenge', input.codeChallenge)
  params.set('code_challenge_method', 'S256')
  for (const [k, v] of Object.entries(input.extraParams ?? {})) {
    if (!params.has(k)) params.set(k, v)
  }
  return url.toString()
}

export interface CallbackResult {
  code?: string
  state?: string
  error?: string
  errorDescription?: string
}

/** Parses the loopback redirect. Never throws; returns structured errors. */
export function parseCallbackUrl(rawUrl: string, expectedState: string): CallbackResult {
  let url: URL
  try {
    url = new URL(rawUrl, 'http://127.0.0.1')
  } catch {
    return { error: 'invalid_callback' }
  }
  const state = url.searchParams.get('state') ?? undefined
  const error = url.searchParams.get('error') ?? undefined
  const result: CallbackResult = { state, error: error ?? undefined }
  if (error) {
    result.errorDescription =
      url.searchParams.get('error_description') ??
      url.searchParams.get('error_description_uri') ??
      undefined
    return result
  }
  if (state !== expectedState) return { state, error: 'state_mismatch' }
  const code = url.searchParams.get('code') ?? undefined
  if (!code) return { state, error: 'missing_code' }
  return { code, state }
}
