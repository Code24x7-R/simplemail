/**
 * Turns provider token-endpoint errors into actionable guidance (AUTH-03/09).
 * SimpleMail is a public/native OAuth client and never stores a client secret.
 */
export function oauthFailureMessage(
  provider: 'google' | 'microsoft',
  raw: string | undefined
): string {
  const message = (raw ?? 'Sign-in failed').trim()
  const lower = message.toLowerCase()

  if (
    lower.includes('client_secret is missing') ||
    lower.includes('client secret is missing') ||
    lower.includes('client_secret_missing')
  ) {
    return provider === 'google'
      ? 'Google rejected this client because it is a Web application client, which requires a client secret. SimpleMail uses public desktop clients and does not store secrets. In Google Cloud Console create an OAuth client of type “Desktop app”, then paste that Client ID in Settings → Accounts and sign in again.'
      : 'The Microsoft app registration requires a client secret. SimpleMail uses public/native clients only. In Entra → App registrations → Authentication, add the “Mobile and desktop applications” platform and enable public client flows, then sign in again.'
  }

  if (lower.includes('invalid_client') || lower.includes('unauthorized_client')) {
    return `${message} — check that the OAuth client ID belongs to a desktop/native app and that the loopback redirect is allowed for it.`
  }

  if (lower.includes('invalid_grant')) {
    return `${message} — the sign-in code expired or was already used. Start the Google sign-in again.`
  }

  if (lower.includes('redirect_uri_mismatch')) {
    return `${message} — the registered redirect URI does not allow a loopback 127.0.0.1 callback. Recreate a Desktop app client or add http://127.0.0.1/… to the client.`
  }

  return message
}
