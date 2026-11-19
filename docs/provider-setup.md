# Connecting a real Google or Microsoft account

SimpleMail ships with **no OAuth client IDs**. You create one desktop (public) client per
provider you want to use. The **Add Google account** / **Add Microsoft account** form collects
that provider's Client ID and secret before opening the browser; the same values can be edited in
**Settings → Accounts**. One client is shared by every mailbox of that provider — do not create a
client per mailbox.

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
   - While the app is in **Testing**, add **every Google account you intend to connect** under
     **Test users**. A second personal/work account that is not listed is rejected with
     `403: access_denied` before the app receives a token.
   - For other users, Google requires app verification for the restricted `mail.google.com`
     scope. That is a human-gated process outside this project.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Desktop app**.
   - Name it (for example `SimpleMail desktop`).
   - Copy the **Client ID** and the **Client secret** (Google generates both for desktop
     clients; the secret is required even though it is not confidential).
5. In SimpleMail: **+ Add account → Add Google account**, fill in the **Google client ID** and
   **Google client secret**, then choose **Open Google sign-in**. The form is pre-filled with the
   shared client ID on later adds. You can also edit the values in **Settings → Accounts**.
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
6. Copy the **Application (client) ID**. Use **+ Add account → Add Microsoft account** and
   fill in the **Microsoft OAuth client ID**, or set `SIMPLEMAIL_CLIENT_MICROSOFT`. The same
   registration is shared by all Microsoft accounts you add.

IMAP: `outlook.office365.com:993` (TLS). SMTP: `smtp.office365.com:587` (STARTTLS).
Microsoft saves sent mail automatically; SimpleMail does not append a second copy.

Tenant admin policies can disable IMAP/SMTP per mailbox. If authentication succeeds but IMAP
is refused, check the mailbox’s protocol settings and conditional-access policies.

---

## Standard IMAP/SMTP accounts (password or app password)

Use **+ Add account → Other IMAP / SMTP…**. This path is for providers that do not offer
OAuth for desktop mail clients, or where you prefer an app password.

1. Enter the email address and, if different, the login username.
2. Enter the provider's incoming IMAP and outgoing SMTP servers.
3. Choose **SSL/TLS** for implicit TLS (normally IMAP 993 / SMTP 465) or **STARTTLS** for
   upgrade-on-connect (normally IMAP 143 / SMTP 587). Non-secure ports are required to upgrade;
   plaintext authentication is not offered.
4. Enter the password or app password. SimpleMail checks the IMAP login and folder list, then
   authenticates to SMTP with `verify()` before saving anything.
5. On success the account is added, the Inbox syncs, and sent mail is appended to the server's
   Sent folder (generic IMAP servers do not save it automatically).

Typical settings (verify with your provider):

| Provider | IMAP | SMTP |
|---|---|---|
| Fastmail | `imap.fastmail.com:993` SSL/TLS | `smtp.fastmail.com:465` SSL/TLS |
| Proton Mail Bridge | host/port shown by Bridge, usually localhost | host/port shown by Bridge |
| Yahoo | `imap.mail.yahoo.com:993` SSL/TLS | `smtp.mail.yahoo.com:465` SSL/TLS |
| iCloud | `imap.mail.me.com:993` SSL/TLS | `smtp.mail.me.com:587` STARTTLS |
| Zoho | `imap.zoho.com:993` SSL/TLS | `smtp.zoho.com:465` SSL/TLS |

Gmail and Microsoft 365 can also be used here with an app password only when the account/tenant
still permits password-based IMAP/SMTP; OAuth is preferred for those providers.

The password is encrypted with Windows DPAPI in the local database and is only decrypted in the
main process. Removing the account deletes the stored password. If DPAPI is unavailable the
password stays in memory for the session, and you will be asked to re-enter it after restart.

If the check fails:

- **IMAP check failed / authentication failed** — verify the username (some providers use the
  full address, others a short name), use an app password if two-step verification is enabled,
  enable IMAP in the provider's settings, and confirm the port/TLS mode.
- **SMTP check failed** — SMTP may be disabled or restricted to a different port; confirm the
  SMTP server and STARTTLS/TLS choice. Some providers require the same app password for both.
- **Certificate error** — the server certificate must be valid for its hostname; SimpleMail
  verifies certificates and does not offer an insecure bypass.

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
5. Remove the account. Its tokens or password, cache and queued actions are deleted; OAuth
   revocation is attempted when the provider supports it.
6. For a password account, use Settings → Accounts → **Update password** (or the re-sign-in
   banner) to replace an expired app password; both servers are re-checked first.

If sign-in loops or fails:

- `client_secret is missing` / `invalid_client`: paste the **client secret** for the Google
  Desktop app client (Settings → Accounts → Save Google secret). If the ID belongs to a Web
  application client, create a Desktop app client and use its ID and secret.
- Confirm the exact client ID and that the app type is *Desktop/native*.
- Confirm the provider allows loopback redirects for your app.
- Google `403: access_denied`: the selected account is not a test user while the consent screen is
  in Testing, or a Workspace administrator has blocked the app. Add every account under **Test
  users**, publish/verify the app, or use an Internal Workspace consent screen.
- Microsoft: check `oauthTenant`, admin consent, and mailbox protocol policies.
