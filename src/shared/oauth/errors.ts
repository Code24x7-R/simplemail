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
      ? 'Google rejected this client because no client secret was sent. Google Desktop app clients require the client secret generated with the Client ID. Paste it under Settings → Accounts → Google client secret and sign in again. (If this ID belongs to a Web application client, create a Desktop app client and use its ID and secret.)'
      : 'The Microsoft app registration requires a client secret. Paste it under Settings → Accounts → Microsoft client secret, or use a public/native registration with public client flows enabled.'
  }

  if (lower.includes('access_denied')) {
    return provider === 'google'
      ? 'Google denied access (access_denied). While the OAuth consent screen is in Testing, every Google account you connect must be listed under Google Cloud Console → APIs & Services → OAuth consent screen → Test users. Add the additional account there (or publish the app / use an Internal Workspace app) and try again. A Google Workspace administrator can also block this app for the selected account.'
      : 'Microsoft denied access (access_denied). Check tenant/admin consent, Conditional Access policies, and whether the selected account is allowed to use this app.'
  }

  if (lower.includes('timed out') || lower.includes('timeout')) {
    return `${message} — the browser sign-in was not completed within 5 minutes. Start the sign-in again and finish the consent screen.`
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
