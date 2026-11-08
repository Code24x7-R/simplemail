# Connecting a real Google or Microsoft account

SimpleMail ships with **no OAuth client IDs**. You create a desktop (public) client for each
provider you want to use, then paste the credentials into **Settings → Accounts**.

Google's "Desktop app" clients still generate a **client secret** and Google requires it at the
token exchange (Google does not treat it as confidential, but it must be sent). Paste both the
Client ID and Client secret for Google. SimpleMail stores the secret with Windows DPAPI via
Electron `safeStorage` and uses it only in the main process. Microsoft public/native clients do
not need a secret.

The redirect URI is always a loopback address on a random free port:

```
http://127.0.0.1:<port>/callback
```

Both providers accept arbitrary loopback ports for native/desktop clients. If a provider
changes that rule, re-check this document when you upgrade.

---

## Google (Gmail)

1. Open <https://console.cloud.google.com/> and create (or select) a project.
2. **APIs & Services → Library**: enable the Gmail API.
3. **APIs & Services → OAuth consent screen**:
   - Choose **External** (or Internal for a Workspace domain).
   - Add the scopes `openid`, `email`, `profile`, and **`https://mail.google.com/`**.
     `https://mail.google.com/` must be listed under **Data Access → Scopes** (use
     “Add or remove scopes” and paste it). Enabling the Gmail API alone is not enough, and
     without this scope IMAP authentication fails with “Invalid credentials (Failure)”.
   - While the app is in **Testing**, add your own account under **Test users**.
   - For other users, Google requires app verification for the restricted `mail.google.com`
     scope. That is a human-gated process outside this project.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Desktop app**.
   - Name it (for example `SimpleMail desktop`).
   - Copy the **Client ID** and the **Client secret** (Google generates both for desktop
     clients; the secret is required even though it is not confidential).
5. In SimpleMail: **Settings → Accounts**, paste the **Google client ID**, then paste the
   **Google client secret** and press **Save Google secret**.
   Or set `SIMPLEMAIL_CLIENT_GOOGLE` and `SIMPLEMAIL_CLIENT_SECRET_GOOGLE` before launching
   (useful for local testing).

Scopes requested by default: `openid email profile https://mail.google.com/`
(IMAP + SMTP in one scope). If Google narrows the scope set, update
`src/shared/oauth/providers.ts` and record the change in `DECISIONS.md`.

IMAP: `imap.gmail.com:993` (TLS). SMTP: `smtp.gmail.com:465` (TLS).
Gmail saves sent mail automatically; SimpleMail does not append a second copy.

---

## Microsoft (Outlook.com / Microsoft 365)

1. Open <https://entra.microsoft.com/> → **App registrations → New registration**.
2. Supported account types: choose **Accounts in any organizational directory and personal
   Microsoft accounts** for the widest reach, or restrict to your tenant. The tenant used for
   sign-in is controlled by `oauthTenant` (default `common`).
3. **Authentication → Add a platform → Mobile and desktop applications**.
   Add a redirect URI of type *public client/native*:
   `http://127.0.0.1/callback` (Microsoft matches loopback redirects loosely for native
   clients; if your tenant rejects the dynamic port, register a fixed port and use a fixed
   port build — record the decision).
4. Enable **Allow public client flows** (required for PKCE without a secret).
5. **API permissions → Add a permission → APIs my organization uses → Office 365 Exchange Online**:
   - `IMAP.AccessAsUser.All` (delegated)
   - `SMTP.Send` (delegated)
   - plus `openid`, `email`, `profile`, `offline_access`.
   Grant admin consent if your tenant requires it (human-gated).
6. Copy the **Application (client) ID** and paste it into
   **Settings → Accounts → Microsoft client ID**, or set `SIMPLEMAIL_CLIENT_MICROSOFT`.

IMAP: `outlook.office365.com:993` (TLS). SMTP: `smtp.office365.com:587` (STARTTLS).
Microsoft saves sent mail automatically; SimpleMail does not append a second copy.

Tenant admin policies can disable IMAP/SMTP per mailbox. If authentication succeeds but IMAP
is refused, check the mailbox’s protocol settings and conditional-access policies.

---

## Environment overrides (development and tests only)

| Variable | Meaning |
|---|---|
| `SIMPLEMAIL_CLIENT_GOOGLE` / `SIMPLEMAIL_CLIENT_MICROSOFT` | OAuth client ID |
| `SIMPLEMAIL_CLIENT_SECRET_GOOGLE` / `SIMPLEMAIL_CLIENT_SECRET_MICROSOFT` | Client secret (Google desktop clients require it) |
| `SIMPLEMAIL_ISSUER_GOOGLE` / `SIMPLEMAIL_ISSUER_MICROSOFT` | Override discovery issuer (tests) |
| `SIMPLEMAIL_SCOPES_GOOGLE` / `SIMPLEMAIL_SCOPES_MICROSOFT` | Space/comma separated scope override |
| `SIMPLEMAIL_IMAP_HOST`, `SIMPLEMAIL_IMAP_PORT`, `SIMPLEMAIL_IMAP_SECURE` | Point IMAP at a local mock |
| `SIMPLEMAIL_SMTP_HOST`, `SIMPLEMAIL_SMTP_PORT`, `SIMPLEMAIL_SMTP_SECURE` | Point SMTP at a local mock |
| `SIMPLEMAIL_PROFILE` | Isolated user-data directory |
| `SIMPLEMAIL_DEMO=1` | Start the in-process demo mailbox (mock IMAP/SMTP) |

Never commit production credentials. The client secret for a desktop app is not a real secret
(Google embeds it in distributed apps), but SimpleMail still stores it encrypted and never logs
or renders it.

---

## Verifying a connection

1. Launch SimpleMail and complete the browser consent flow.
2. The folder list should populate and the Inbox should sync.
3. Send a message to yourself. It should appear in Sent once (no duplicate).
4. Restart the app. The account should reconnect without a new consent prompt
   (refresh token), unless the provider revoked it.
5. Remove the account. Its tokens, cache and queued actions are deleted; revocation is
   attempted when the provider supports it.

If sign-in loops or fails:

- `client_secret is missing` / `invalid_client`: paste the **client secret** for the Google
  Desktop app client (Settings → Accounts → Save Google secret). If the ID belongs to a Web
  application client, create a Desktop app client and use its ID and secret.
- Confirm the exact client ID and that the app type is *Desktop/native*.
- Confirm the provider allows loopback redirects for your app.
- Google: the account must be a test user while the consent screen is in Testing.
- Microsoft: check `oauthTenant`, admin consent, and mailbox protocol policies.
