# SimpleMail User Manual

SimpleMail is a calm, local-first Windows email client for Google, Microsoft and standard
IMAP/SMTP accounts. Mail is downloaded over IMAP, sent over SMTP, and cached locally so the app
stays usable offline. There is no telemetry and no account data is sent anywhere except your mail
provider, an assistant endpoint you explicitly configure, and remote images you explicitly allow.

This manual covers the desktop UI and account provisioning. Developer/build documentation lives in
[`README.md`](README.md) and [`docs/`](docs/).

## Contents

1. [Getting started](#getting-started)
2. [The main window](#the-main-window)
3. [Accounts and provisioning](#accounts-and-provisioning)
4. [Reading and organizing mail](#reading-and-organizing-mail)
5. [Composing email](#composing-email)
6. [Settings reference](#settings-reference)
7. [PST archives](#pst-archives)
8. [Privacy, security and local data](#privacy-security-and-local-data)
9. [Troubleshooting](#troubleshooting)
10. [Known limitations](#known-limitations)
11. [Quick reference](#quick-reference)

---

## Getting started

### Install and launch

Run the SimpleMail installer and open **SimpleMail** from the Start menu or desktop shortcut.
The build is currently unsigned, so Windows SmartScreen or a security prompt may appear on first
launch. SimpleMail does not register the app with an external service or send telemetry on its own.

SimpleMail is a single-instance app. Opening it again while it is running restores the existing
window instead of starting a second copy.

### First launch

Open Help at any time with **F1**, the **?** button at the bottom of the sidebar, **Help → SimpleMail
Help** in the menu bar, or **About → Help**. The Help window is generated from this manual when the
app is built.

If no accounts are configured, the window shows a welcome panel. To get started:

1. Click **+ Add account** in the left sidebar.
2. Choose **Add Google account**, **Add Microsoft account**, **Add other IMAP / SMTP account…**, or, in a development
   build started with demo mode, **Use demo mailbox**.
3. Complete the provider sign-in or fill in the IMAP/SMTP form.
4. Wait for the first **Inbox** sync to finish. The folder list and message list populate as mail is
   cached.

### Where data is stored

| Item | Location |
|---|---|
| Profile, settings, cache, archives | `%APPDATA%\simplemail` |
| Logs | `%APPDATA%\simplemail\logs\main.log` |
| Imported/linked archives | `%APPDATA%\simplemail\archives\` |

You can override the profile location with the `SIMPLEMAIL_PROFILE` environment variable. This is
intended for testing; normal use should stay on the default profile.

### Demo mode (development builds)

Demo mode starts local mock IMAP and SMTP servers with seeded fixtures. It never contacts the
network. From a PowerShell prompt in the project directory:

```powershell
$env:SIMPLEMAIL_DEMO='1'; npm run dev
```

Then choose **Use demo mailbox** under **+ Add account**.

---

## The main window

SimpleMail uses three panes:

1. **Sidebar** — accounts, folders, smart views and app actions.
2. **Message list** — the messages in the selected folder/archive/result set.
3. **Reading pane** — the selected message, its attachments and message actions.

### Sidebar

- **Compose** — open a new message. Disabled until an account is connected.
- **Accounts** — click an account to switch to it. Each account has its own folders, cache and
  compose ownership.
- **+ Add account** — connect Google, Microsoft, another IMAP/SMTP mailbox, or the demo mailbox.
- **Folders** — Inbox, Sent, Drafts, Trash, Archive, Junk and any custom folders or labels. Unread
  counts appear to the right. The Junk folder hides its unread badge.
  - **+** creates a folder.
  - **Sync** requests an immediate refresh.
  - **⋯** opens folder actions: create a subfolder, rename, or delete a custom folder. System
    folders are protected.
- **Smart views** — **Subscriptions** and **Promotions**.
- **Tags** — local tags appear here once messages are tagged.
- **Archives** — imported or linked Outlook PST archives. Expand one to browse its folders.
- **Offline queue** — appears when actions are waiting for a connection. Click it to inspect,
  retry or cancel queued actions.
- **Import PST…** — open the Outlook data file workflow.
- **⚙ / i** — Settings and About.

### Message list

The header shows the folder name, message count, and actions that apply to the whole folder:

- **Select** — enter selection mode and show checkboxes.
- **Mark all read** — mark every message in the current folder as read.
- **Empty Trash** / **Empty Junk** — permanently clear those folders after confirmation.

Below the header:

- **Search** — type a query and press **Find**. The scope selector controls whether the search
  covers `this account`, `this archive`, `all archives`, or `everything`.
- **Show** — filter by **All**, **Unread**, **Starred**, or **Attachments**.
- **Sort** — **Newest**, **Oldest**, **Sender**, or **Subject**.
- **Threading** — when enabled in Settings, related messages collapse into one conversation row.
  Use the chevron to expand/collapse; expanded members show a folder badge when they come from
  another folder.

Click a row to open it. Use **Ctrl/Shift-click** or the checkboxes from selection mode to select
several messages. Checking a row does not open it or mark it read.

### Reading pane

The reading pane toolbar contains:

- **Reply**, **Reply all**, **Forward**.
- **Mark read** / **Mark unread** and **Star** / **Unstar**.
- **Headers** — show or hide the stored internet headers, with **Copy all**.
- **Move**, **Archive**, **Junk** / **Not junk**, **Delete**.
- **Edit draft** when the open message is a server draft.

Message body features:

- HTML mail is rendered in a sandboxed, script-free viewer.
- Remote images are blocked by default. Use **Show images for this message** or **Always show
  images from `<domain>`** when you trust the sender. A warning asks for confirmation for Junk or
  suspicious messages.
- A suspicious-message banner explains why a sender looks risky.
- Document attachments are listed separately from inline styling images. Use the attachment action
  to save a file; attachments are never opened automatically.
- The **Assistant** row appears when the optional assistant is enabled. See
  [Composing email](#composing-email).
- Tags can be added or removed at the bottom of the message.

### Keyboard shortcuts

Shortcuts work when focus is not inside a text field or select control.

| Key | Action |
|---|---|
| `j` / `↓` | Next message |
| `k` / `↑` | Previous message |
| `c` | New message |
| `r` | Reply |
| `a` | Reply all |
| `s` | Star / unstar |
| `e` | Archive |
| `Delete` | Delete (move to Trash) |
| `m` | Open the move picker |
| `x` | Toggle selection of the current message |
| `u` | Toggle read/unread |
| `/` | Focus the search box |
| `Ctrl+A` | Select all loaded messages |
| `Escape` | Close the top dialog / leave selection mode |

---

## Accounts and provisioning

SimpleMail ships with **no OAuth client IDs**. To use Google or Microsoft, you create one OAuth
app (a desktop client) in the provider's developer console. Clicking **Add Google account** or
**Add Microsoft account** opens a credential form for that provider's Client ID and Client secret
before the browser sign-in starts. You can also edit the same values later in **Settings →
Accounts**. For standard mailboxes, use an app password instead.

**One OAuth client is shared by every mailbox of that provider.** You do **not** create a separate
client ID per mailbox. You can add as many Google or Microsoft accounts as you need: repeat
**+ Add account → Add Google account** or **Add Microsoft account** for each mailbox (for example
personal, work and subscriptions). The provider's account chooser opens each time so you can pick a
different account. Each mailbox gets its own cache, drafts, offline queue and history. Signing into
an already-connected mailbox refreshes it instead of creating a duplicate; re-signing in must
return the same mailbox address.

Each account row in the sidebar can show a **red new-mail count**. It counts unread messages that
arrive in that account's Inbox through background polling or IDLE, including while the window is
minimised. Opening the account, or selecting its Inbox, clears the count. The count is capped at
`99+` just like the taskbar badge. If the account's Inbox is already open and SimpleMail has focus,
new messages do not add a badge because they are already visible; the blue folder unread count still
updates.

Detailed provider steps are also in [`docs/provider-setup.md`](docs/provider-setup.md).

### Google (Gmail)

#### 1. Create the Google OAuth client

1. Open <https://console.cloud.google.com/> and create or select a project.
2. Open **APIs & Services → Library** and enable the **Gmail API**.
3. Open **APIs & Services → OAuth consent screen**.
   - Choose **External** (or **Internal** for a Workspace domain).
   - Add the scopes `openid`, `email`, `profile`, and **`https://mail.google.com/`**.
     `https://mail.google.com/` must be listed under **Data Access → Scopes**. Enabling the Gmail
     API alone is not enough.
   - While the consent screen is in **Testing**, add **every Google account you intend to connect**
     under **Test users** (personal, work, subscriptions, and so on). A second account that is not
     listed here gets `403: access_denied` before SimpleMail can receive a token.
   - For other users, Google may require app verification for the restricted mail scope.
4. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**.
   - Application type: **Desktop app**.
   - Copy the **Client ID** and **Client secret**. Google generates a secret for desktop clients
     even though it is not confidential; SimpleMail needs both.
5. In SimpleMail, click **+ Add account → Add Google account** and fill in the **Google OAuth
   client ID** and **Google OAuth client secret** in the connection form. The same values can be
   edited later in **Settings → Accounts (OAuth client IDs)**.

#### 2. Connect the Gmail account

1. After saving the client ID and secret, click **Open Google sign-in**.
2. A browser window opens. Sign in and approve the requested mail access. The account chooser is
   forced, so you can choose a different Google mailbox each time.
3. Return to SimpleMail. The connection dialog stays open and shows each stage: browser opened,
   waiting for approval, exchanging the token, and loading folders. Keep the dialog open until it
   says **Account connected**; the first folder load can take a few seconds.
4. The account appears in the sidebar and the Inbox begins syncing. If sign-in succeeds but the
   first sync fails, the account is still saved and the dialog shows the connection error so you can
   fix IMAP access and use **Sync now**.

For a second Gmail account, click **+ Add account → Add Google account** again. The form is
pre-filled with the shared client ID and the browser chooser lets you select the other mailbox.

Gmail normally saves sent messages automatically, so SimpleMail does not append a second copy to
Sent. If sign-in fails with an invalid-credentials error, confirm that IMAP is enabled in Gmail
settings and that the `https://mail.google.com/` scope was granted.

### Microsoft (Outlook.com / Microsoft 365)

#### 1. Create the Microsoft app registration

1. Open <https://entra.microsoft.com/> and go to **App registrations → New registration**.
2. Choose **Accounts in any organizational directory and personal Microsoft accounts** for the
   widest reach, or restrict it to your tenant.
3. Open **Authentication → Add a platform → Mobile and desktop applications** and add this redirect
   URI:
   ```
   http://127.0.0.1/callback
   ```
4. Enable **Allow public client flows** (needed for PKCE without a client secret).
5. Open **API permissions → Add a permission → APIs my organization uses → Office 365 Exchange
   Online** and add these delegated permissions:
   - `IMAP.AccessAsUser.All`
   - `SMTP.Send`
   - `openid`, `email`, `profile`, `offline_access`
6. Grant admin consent if your tenant requires it.
7. Copy the **Application (client) ID**.

In SimpleMail, click **+ Add account → Add Microsoft account** and fill in the **Microsoft OAuth
client ID** in the connection form. A Microsoft client secret is optional and only needed if your
tenant requires one. The same values can be edited later in **Settings → Accounts**.

#### 2. Connect the Microsoft account

1. Click **Open Microsoft sign-in**.
2. Sign in through the browser and approve the permissions. The account chooser is forced.
3. Return to SimpleMail and wait for the Inbox to sync.

For another Microsoft mailbox, repeat **+ Add account → Add Microsoft account**. One app
registration serves every Microsoft account you add.

Microsoft normally saves sent mail automatically. If authentication succeeds but IMAP is refused,
check the mailbox's protocol settings, tenant policies and conditional-access rules.

### Other IMAP/SMTP accounts (password or app password)

Use this path for providers without desktop OAuth, or when you prefer an app password.

1. Click **+ Add account → Other IMAP / SMTP…**.
2. Fill in:
   - **Email address**
   - **Display name** (optional; defaults to the email address)
   - **Username** (leave blank when it is the same as the email address)
   - **Password / app password**
3. Fill in **Incoming IMAP**:
   - **IMAP server**
   - **IMAP port**
   - **IMAP security**: **SSL/TLS** (implicit TLS, usually port 993) or **STARTTLS** (usually port
     143).
4. Fill in **Outgoing SMTP**:
   - **SMTP server**
   - **SMTP port**
   - **SMTP security**: **SSL/TLS** (usually port 465) or **STARTTLS** (usually port 587).
5. Click **Add account**. SimpleMail checks the IMAP login/folder list and SMTP authentication
   before saving anything. If either check fails, no account is created.
6. On success the Inbox syncs. Sent mail is appended to the server's Sent folder because generic
   IMAP servers do not save it automatically.

Typical settings (confirm with your provider):

| Provider | IMAP | SMTP |
|---|---|---|
| Fastmail | `imap.fastmail.com:993` SSL/TLS | `smtp.fastmail.com:465` SSL/TLS |
| Proton Mail Bridge | Host/port shown by Bridge | Host/port shown by Bridge |
| Yahoo | `imap.mail.yahoo.com:993` SSL/TLS | `smtp.mail.yahoo.com:465` SSL/TLS |
| iCloud | `imap.mail.me.com:993` SSL/TLS | `smtp.mail.me.com:587` STARTTLS |
| Zoho | `imap.zoho.com:993` SSL/TLS | `smtp.zoho.com:465` SSL/TLS |

Many providers require an app password when two-step verification is enabled. Plaintext
authentication is not offered; non-secure ports must upgrade with STARTTLS, and certificates are
always verified.

### Managing accounts

- **Switch account** — click the account in the sidebar. Each account keeps its own folders, cache,
  local draft and queued actions.
- **Add another mailbox** — use **+ Add account** again. Multiple Google and Microsoft accounts can
  be connected at the same time; the account chooser prevents accidental use of the wrong mailbox.
- **Same mailbox again** — if you sign into an account that is already connected, SimpleMail
  refreshes its tokens and selected account instead of creating a duplicate sidebar entry.
- **Re-sign in** — if a token expires or is revoked, a banner offers **Re-sign in**. Complete the
  browser flow again.
- **Update password** — for IMAP/password accounts, open **Settings → Accounts** and click
  **Update password** (or use the re-sign-in banner). Both servers are checked again.
- **Remove account** — open **Settings → Accounts** and click **Remove**. Its tokens or password,
  cached messages and queued actions are deleted. SimpleMail attempts provider-side token
  revocation where supported.

Compose is scoped to the account that opened it. Switching accounts saves/closes the open draft
rather than reusing another account's reply context.

### Sign-in troubleshooting

| Message / symptom | What to check |
|---|---|
| `client_secret is missing` / `invalid_client` | Open **+ Add account → Add Google account**, enter both the client ID and the **Google client secret**, and continue. You can also set them in **Settings → Accounts**. Make sure the client is a **Desktop app**, not a Web application. |
| Gmail: `Invalid credentials (Failure)` | Enable IMAP in Gmail settings and confirm the `https://mail.google.com/` scope is granted. |
| Google `403: access_denied` | The selected Google account is not allowed to use the OAuth app. While the consent screen is in **Testing**, add **each** account under **Test users**. For a Workspace account, an administrator may need to allow the app; publishing/verifying the app or using an Internal Workspace app also removes the test-user restriction. |
| Sign-in timed out | The browser sign-in was not completed within 5 minutes. Run **Add Google account** or **Re-sign in** again and finish the consent screen. The connection dialog shows a live waiting status while the browser is open. |
| Microsoft: IMAP authentication fails | Confirm `IMAP.AccessAsUser.All` and `SMTP.Send` are granted, public client flows are enabled, and the mailbox allows IMAP/SMTP. |
| Microsoft tenant errors | Check admin consent and the tenant used for sign-in. |
| `IMAP check failed` | Verify username, app password, server, port, TLS mode, and that IMAP is enabled at the provider. |
| `SMTP check failed` | Verify the SMTP host/port and STARTTLS/TLS mode. Some providers require the same app password for incoming and outgoing mail. |
| Certificate error | The server certificate must be valid for its hostname. SimpleMail does not offer an insecure bypass. |

---

## Reading and organizing mail

### Sync and offline behavior

- SimpleMail keeps a local cache of headers and message bodies. Opening a message downloads its
  body when needed and caches it.
- IMAP IDLE refreshes the Inbox promptly when the server supports it. A 5-minute fallback poll keeps
  all configured accounts reasonably current.
- **Sync** in the sidebar forces an immediate full refresh.
- If the network drops, changes such as moves, read/unread, star and delete are queued. The sidebar
  shows **Offline queue: N — review** when actions are waiting. Open it to **Retry**, **Retry all**
  or **Cancel**. Actions are replayed in order after reconnecting.

### Reading a message

- Opening an unread message marks it read by default. Use **Mark unread** to reverse this.
- **Headers** shows the stored internet headers; **Copy all** copies them.
- Remote images stay blocked until allowed. Allowing images for a sender applies to future messages
  from that sender.
- A suspicious-sender banner appears when authentication or link checks look wrong. Treat messages
  in Junk and high-risk messages with care.

### Search

Search covers cached headers and body text. The scope selector controls the search area:

- **This account**
- **This archive** (imported archives only)
- **All archives**
- **Everything**

Supported query tokens include:

```
from:alice@example.com     to:bob@example.com       subject:invoice
has:attachment             is:unread               is:subscription
is:promo                   in:archive               list:newsletter
before:2025-01-01          after:2024-12-01         tag:receipt
```

Free text and quoted phrases also work. Invalid query fragments degrade to free text rather than
failing the search.

### Selection and batch actions

1. Click **Select** (or Ctrl/Shift-click a row) to show checkboxes.
2. Select two or more messages to reveal batch actions:
   **Move**, **Archive**, **Delete**, **Junk** / **Not junk**, and read/unread.
3. Use the header checkbox to select all loaded messages, or **Exit** to leave selection mode.
4. Batch actions apply only to the selected messages, even when a selection spans folders through
   conversation threading.

### Threads

Enable **Group messages by conversation (threads)** in **Settings → Privacy & mail**.

- Conversations collapse into one row with a message count.
- Use the chevron to expand/collapse. Cross-folder members are labelled.
- Selecting a collapsed conversation selects every loaded member, so archive/delete/junk/move
  actions cover the whole conversation.
- The reading pane shows the conversation strip for the open message.

### Folders, moves and tags

- **Move** opens the picker with suggestions, reasons, recent destinations and a folder filter.
- You can create a new folder from the move picker and move the selection into it.
- Moves are undoable from the confirmation toast.
- Create folders with **+**, or use **⋯ → New subfolder / Rename / Delete folder**. System folders
  cannot be renamed or deleted.
- Tags are local metadata, separate from server folders/labels. Add or remove them in the reading
  pane; click a tag in the sidebar to filter.

### Junk and Trash

- **Junk** moves a message to the Junk folder and, where the server supports keywords, sets `$Junk`
  and clears `$NotJunk`.
- **Not junk** moves it back to Inbox and reverses the keywords.
- **Empty Junk** permanently deletes the Junk mailbox after confirmation.
- **Empty Trash** permanently deletes the Trash mailbox after confirmation.
- The Junk folder hides its unread badge so junk mail does not create noise.

### Smart views

- **Promotions** groups locally classified promotion mail by sender across folders. You can filter,
  select unread senders, and bulk move/archive/delete/read. Trash is excluded.
- **Subscriptions** groups newsletter/list mail by sender. Use the row actions for **Move**,
  **Archive**, **Delete**, **Unsubscribe**, and (after the grace period) **Report junk**. The app
  records unsubscribe requests and only offers a follow-up when new mail actually arrives after the
  configured grace period.

### Rules

Rules move matching mail into a folder you choose. Manage them in **Settings → Confirmed rules**:

- Match a sender address or a sender domain.
- Choose an existing destination other than Inbox.
- Pause/enable, edit the match and destination in place, or delete.
- SimpleMail may offer to create a rule after you manually file several messages from the same
  sender into the same folder. Junk/Trash destinations never trigger offers.

---

## Composing email

### New, reply, reply all and forward

- **Compose** (or `c`) opens a new message.
- **Reply** (or `r`) addresses the message's `Reply-To` header when present, otherwise the sender.
  The original body is quoted as plain text; HTML-only messages are converted to text so the quote
  still includes their content.
- **Reply all** (or `a`) adds the original Reply-To/From and To recipients, keeps original Cc
  recipients in Cc, and excludes your own address. When replying to your own Sent copy, the reply
  targets the original recipients instead of yourself.
- **Forward** includes the original subject, body and document attachments (by reference). Inline
  styling images are not treated as document attachments.
- Replies and forwards opened from a cross-account search result use the account that owns the
  message.

### Compose fields

| Field | Notes |
|---|---|
| **From** | Read-only; the account that owns the compose window. |
| **To** | Required recipient list. Separate multiple addresses with commas or semicolons. |
| **Cc** | Optional copies. |
| **Bcc** | Optional blind copies. Recipients are added to the SMTP envelope and stripped from the sent message headers; saved drafts keep them so editing restores the field. |
| **Signature** | Choose a plain-text template, or **No signature**. |
| **Subject** | Free text. |
| **Request a read receipt** | Asks the recipient to confirm reading. The recipient may decline. |
| **Request a delivery receipt** | Asks the SMTP server for a delivery-status notification. Only servers advertising DSN honour it; Gmail and Microsoft consumer mailboxes ignore it. |
| **Message body** | Plain text. Rich-text/HTML compose is not supported. |
| **Attach files** | Adds local files to the message. |
| **Save draft** | Saves to the account's Drafts folder. |
| **Send** | Sends through the account's SMTP path. |

### Drafts

- The local draft is saved as you type. Closing the compose window keeps a local copy.
- Edits also autosave to the server's Drafts folder after a short delay; the status line reports
  **Syncing draft…**, **Local draft saved**, or **Draft synced**.
- **Save draft** forces an immediate server save.
- Open the **Drafts** folder and click **Edit draft** to resume a server draft. Reply threading and
  Bcc are restored.
- A successfully sent message removes its server draft.
- Local drafts are scoped per account. Opening Compose restores a saved local draft for the current
  account when it has content.

### Signatures

Create plain-text templates in **Settings → Compose signatures**:

1. Click **Add signature template**.
2. Give it a name and enter the text.
3. Choose a **Default signature** if you want it applied automatically.
4. In Compose, switch templates with the **Signature** selector or choose **No signature**.

Switching removes only the previous trailing signature block; it does not alter the rest of the
message.

### Read and delivery receipts

- Incoming read-receipt requests appear in the reading pane. Choose **Send receipt** or decline.
- **Settings → Privacy & mail → Read receipts** controls whether receipts are asked for, never
  sent, or sent automatically when requested.
- Delivery receipts are a separate SMTP-level feature. They only work when your mail server
  advertises DSN support.

### Optional assistant

The assistant is **off by default** and only sends the text of the message you explicitly select to
the endpoint you configure.

1. Open **Settings → Assistant (optional)**.
2. Enable the assistant.
3. Set the **Endpoint** (for example `http://localhost:1234/v1` for an OpenAI-compatible local
   server) and **Model**.
4. Add an **API key** only if your endpoint requires one. It is stored with Windows protection.
5. Use **Test assistant** to verify the connection.

In the reading pane, the Assistant row offers:

- **Summarize** — summarize the open message.
- **Suggest reply** — generate a reply.
- **Classify** — suggest a local category/tag; nothing is moved automatically.

**Insert** puts the generated text into the compose editor for review. For a suggested reply with
no compose open, SimpleMail opens a real reply with the recipient, `Re:` subject, threading headers
and quoted original already filled in, then places the generated text above the quote. Nothing is
sent automatically.

Attachments are never sent to the assistant.

---

## Settings reference

Open Settings with the **⚙** button at the bottom of the sidebar.

### Appearance

- **Theme** — follow Windows, Light or Dark.

### Privacy & mail

- **Remote images** — Always block, Ask per message, or Allow for all senders. The default is
  block. You can still allow images per message or sender while reading.
- **Hide promotions from the Inbox view** — hides promotion-labelled mail from the Inbox list only;
  it never moves mail.
- **Group messages by conversation (threads)** — off by default.
- **Read receipts** — Ask before sending (default), Never send, or Send automatically when
  requested.

### New mail alerts

Alerts fire only while SimpleMail is minimised or another app has focus. Returning to SimpleMail
clears the badge.

- **Show a new-message counter on the app icon and flash the taskbar** — on by default.
- **Play a chime for new mail** — off by default. **Test sound** plays the generated WebAudio chime.

### Compose signatures

Create, edit and remove plain-text templates, and choose the default signature. See
[Signatures](#signatures).

### Local cache

- **Local cache cap (MB)** — maximum size of the local message cache.
- **Clear local cache** — removes cached mail. Imported PST archives are not deleted.
- **Reset sorting data** — clears learned move suggestions, classification history and related local
  sorting data.

### Accounts (OAuth client IDs)

- **Google client ID** and **Google client secret**.
- **Microsoft client ID** and optional **Microsoft client secret**.
- Secrets are stored with Windows DPAPI via Electron `safeStorage` when available. If protection is
  unavailable, they stay in memory for the session only.

### Assistant (optional)

Enable/disable the assistant, configure the endpoint/model/key, and test the connection. See
[Optional assistant](#optional-assistant).

### Storage disclosure

Explains that OAuth tokens and passwords are protected by Windows DPAPI, while the local message
cache and imported PST archives are stored unencrypted on this PC. DPAPI protects against other
Windows users, not malware running as you.

### Confirmed rules

List, create, edit, pause/enable and delete sender/domain rules. See [Rules](#rules).

### Accounts

Lists configured accounts. IMAP/password accounts offer **Update password**; every account offers
**Remove**.

---

## PST archives

Use **Import PST…** at the bottom of the sidebar to open an Outlook data file (`.pst`).

> `.ost` files cannot be read because they are tied to an Exchange profile. Export a `.pst` from
> Outlook instead. Choosing an `.ost` file shows an explanatory error.

1. Choose the file.
2. Wait for the scan summary: format, item/mail counts, size, estimated time, skipped item classes
   and any warnings. Search/internal Outlook folders are normally skipped because they contain no
   mail. Unicode is the normal, tested format; an ANSI file is accepted but shows a warning that it
   is less-tested.
3. Select the folders to import.
   - Mail-folder counts include normal mail, meeting requests/responses and legacy Outlook mail
     classes. Calendar, contacts, tasks and other non-mail folders are listed but disabled.
   - **Trash/Deleted Items** and **Sync Issues/Conflicts/Local/Server Failures** are unticked by
     default. Select them explicitly if you want their contents.
   - If the file has no folder named **Inbox**, the dialog says so. Some archive/export PSTs contain
     only Sent or selected folders; check the folder list before importing.
4. Choose:
   - **Import selected folders** — copies mail into a local archive that survives cache clearing.
   - **Attach read-only** — reads the PST in place. The file must stay where it is; if it moves,
     use **Locate…** on the archive in the sidebar.

Importing is resumable and cancellable, and duplicate messages are skipped. The original PST is
never modified. Imported archive mail is read-only for flags/tags; you can still read, search and
open attachments. Clear local cache never deletes imported archives — use the archive's **✕**
button to remove/detach it.

Attached PSTs are browsed in place and are not indexed for search. Imported archives support local
filters, sorting and search within the archive.

---

## Privacy, security and local data

- **No telemetry or analytics.** SimpleMail contacts only your mail provider's OAuth/IMAP/SMTP
  endpoints, the assistant endpoint when enabled, and remote image hosts when you explicitly allow
  images. PST processing is entirely local.
- **Token and password protection.** OAuth tokens, mailbox passwords and OAuth client secrets use
  Windows DPAPI through Electron `safeStorage`. They are only decrypted in the main process and are
  never written in plaintext. If DPAPI is unavailable, they remain in memory for the session and you
  may need to sign in again after restart.
- **Cache and archives are not encrypted at rest.** The local mail cache and imported PST archives
  are readable by anything running as your Windows user. Use Windows disk encryption if this matters
  to you.
- **Message rendering is hardened.** HTML is sanitized and displayed in a sandboxed iframe with
  scripts disabled. Remote images are blocked until allowed.
- **No in-app updater.** Install a new package manually when one is available.

To remove all local data, remove your accounts in Settings and delete `%APPDATA%\simplemail`. Back up
that folder first if you want to keep the cache or archives.

---

## Troubleshooting

### The app cannot connect or sign in

- Check the provider consent flow and scopes.
- For Google, confirm the OAuth client is a **Desktop app** client, the Gmail API is enabled, the
  `https://mail.google.com/` scope is granted, and the account is a test user while the consent
  screen is in Testing.
- For Microsoft, confirm the app registration uses a mobile/desktop platform, public client flows
  are enabled, the IMAP/SMTP delegated permissions are granted, and the mailbox allows IMAP/SMTP.
- For IMAP/password accounts, confirm the username, app password, host, port and TLS mode. Many
  providers require an app password when two-step verification is enabled.
- Certificates are always verified. SimpleMail will not offer an insecure bypass for a bad
  certificate.

### Mail does not refresh

- Click **Sync** in the sidebar to force a refresh.
- Check for an **Offline queue** banner or a sync-error toast.
- Confirm the machine can reach the provider's IMAP endpoint.
- Check the log file at `%APPDATA%\simplemail\logs\main.log` for the provider error.

### Actions are queued

When offline, moves, flags and deletes wait in the offline queue. Open **Offline queue** from the
sidebar to retry or cancel. Actions replay in order after reconnecting; if a folder disappeared, the
queue shows the error so you can decide what to do.

### Drafts or sent mail look wrong

- The compose status line should show **Draft synced** after a server save. If it reports a sync
  failure, the local copy is still safe.
- A server without a Sent folder may not show your sent copy in Sent. Generic IMAP accounts append
  to `Sent`; Gmail/Microsoft normally save automatically.
- If a delivery receipt is not returned, your provider may not advertise SMTP DSN. This is expected
  for consumer Gmail and Microsoft accounts.

### Images are not showing

Remote images are blocked by default. Use **Show images for this message** or **Always show images
from `<domain>`** for trusted senders. Very small tracking pixels and remote images may be fetched
only after permission.

### The assistant is unavailable

- Confirm it is enabled in **Settings → Assistant**.
- Check the endpoint URL and model name.
- Use **Test assistant** and read the error. Local servers such as LM Studio or Ollama must be
  running and reachable from the app.
- Attachments are not sent to the assistant; only the selected message text is used.

### New-mail badge or sound does not appear

- Alerts are intentionally limited to when SimpleMail is minimised or another app has focus.
- Confirm **Settings → New mail alerts** has the badge enabled and, if wanted, the chime enabled.
- Use **Test sound** to check audio output.
- The badge clears when you return to SimpleMail.

---

## Known limitations

- Rich-text/HTML compose is not supported. Compose is plain text with MIME attachments and optional
  plain-text signatures.
- Attached PST files are browsed in place; they are not indexed for search. PST upload to IMAP is
  not implemented.
- The `mailto:` handler is not registered; viewer links open your default mail client.
- Context-menu moves and drag-and-drop are not implemented. Use the Move picker.
- In-app updates were removed; install new packages manually.
- Delivery receipts depend on SMTP DSN support. Gmail and Microsoft consumer mailboxes usually
  ignore the request.
- Some provider-specific OAuth, IMAP, SMTP and PST behaviors are only verified against mock/local
  environments; see `docs/UNVERIFIED.md` for the current manual-check register.

---

## Quick reference

### Keyboard shortcuts

| Key | Action |
|---|---|
| `j` / `↓` | Next message |
| `k` / `↑` | Previous message |
| `c` | Compose |
| `r` | Reply |
| `a` | Reply all |
| `s` | Star / unstar |
| `e` | Archive |
| `Delete` | Delete |
| `m` | Move |
| `x` | Toggle selection |
| `u` | Toggle read/unread |
| `/` | Search |
| `Ctrl+A` | Select all loaded |
| `Escape` | Close dialog / leave selection |

### Common server settings

| Provider | IMAP | SMTP |
|---|---|---|
| Gmail | `imap.gmail.com:993` SSL/TLS | `smtp.gmail.com:465` SSL/TLS |
| Microsoft 365 / Outlook | `outlook.office365.com:993` SSL/TLS | `smtp.office365.com:587` STARTTLS |
| Fastmail | `imap.fastmail.com:993` SSL/TLS | `smtp.fastmail.com:465` SSL/TLS |
| Yahoo | `imap.mail.yahoo.com:993` SSL/TLS | `smtp.mail.yahoo.com:465` SSL/TLS |
| iCloud | `imap.mail.me.com:993` SSL/TLS | `smtp.mail.me.com:587` STARTTLS |
| Zoho | `imap.zoho.com:993` SSL/TLS | `smtp.zoho.com:465` SSL/TLS |

Always confirm the current server settings and app-password policy with your provider.

### Useful links

- Provider setup details: [`docs/provider-setup.md`](docs/provider-setup.md)
- Decisions and limitations: [`docs/DECISIONS.md`](docs/DECISIONS.md)
- Manual verification register: [`docs/UNVERIFIED.md`](docs/UNVERIFIED.md)
