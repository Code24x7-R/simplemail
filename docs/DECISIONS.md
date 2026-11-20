# SimpleMail — Decisions Log

This file records the environment audit, non-obvious choices, and known limitations.
It is maintained for the lifetime of the project.

## Environment audit (M0)

Audited on 2026-11-08 (build host):

| Item | Finding |
|---|---|
| OS | Windows 11 (build 26300), MSYS2/MINGW64 shell |
| Architecture | x64 |
| Node | v23.11.0 |
| npm | 11.16.0 |
| Git | 2.54.0.windows.1 |
| MSVC | Visual Studio 2022 Community, MSVC 14.44.35207 — native module rebuild is possible |
| Python | 3.13.13 (node-gyp prerequisite present) |
| npm registry | reachable (`registry.npmjs.org`) |
| Display | interactive Windows desktop session available; Electron windows can launch |
| Disk | ~29 GB free on C: (sufficient for Electron + build artifacts) |
| CI | GitHub Actions configured and executed on `windows-latest` (run [44682453590](https://github.com/Code24x7-R/simplemail/actions/runs/44682453590), five jobs green) |

### What can be verified on this host

- TypeScript/lint/unit/integration tests under Node.
- Component tests under jsdom.
- Electron application launch, renderer behavior, sandbox/CSP checks, and Playwright E2E on Windows.
- Real `safeStorage` (DPAPI) behavior for the current Windows user.
- Native module (`better-sqlite3`) load under Electron and in the packaged app.
- NSIS installer build and per-user install/upgrade on this machine.
- Mock OAuth2/IMAP/SMTP/LLM/HTTP endpoints.

### What cannot be verified here (marked `unverified-environment` in the final report)

- Real Google / Microsoft OAuth consent, app verification, tenant admin consent.
- Real IMAP/SMTP servers and provider-specific quirks (Gmail label semantics (`MOVE` = label change), Exchange/Outlook junk handling, real `List-Unsubscribe` endpoints).
- Real PST files produced by Outlook (no licensed sample and no PST writer available at build time); real-file parsing is exercised only through the `pst-extractor` adapter with a synthetic/fake reader. All PST logic tests use a fake reader.
- Code signing / SmartScreen reputation (builds are unsigned).
- GitHub Actions Windows runner behavior.

## Pinned build decisions

- **App name / identity**: product `SimpleMail`, executable `SimpleMail.exe`, installer `SimpleMail-Setup-{version}.exe`, `appId` `com.simplemail.desktop`, user-data folder `%APPDATA%\simplemail` (lowercase; pinned explicitly so upgrades do not move it), profile override `SIMPLEMAIL_PROFILE`, image protocol `simplemail-img`.
- **Editions**: `installed` vs `development`, derived from `app.isPackaged`.
- **Module format**: ESM package (`"type": "module"`); electron-vite emits ESM main/preload for Electron 45. Shared code is pure ESM TypeScript.
- **SQLite**: `better-sqlite3` pinned 13.0.3, rebuilt for the Electron ABI via `electron-builder install-app-deps` and unpacked from asar (`asarUnpack`). WAL mode, one connection reused, schema versioned by `PRAGMA user_version`.
- **OAuth library**: `openid-client` 5.7.1 (CJS, stable API for discovery + PKCE + code exchange + refresh). openid-client 6 is ESM-only and its API differs; v5.7.1 is the last stable line that meets the spec minimum and keeps the main process simple.
- **Provider redirect**: loopback `http://127.0.0.1:<random free port>/callback`, bound to 127.0.0.1, single request, `state` validated, 5-minute timeout. Google and Microsoft both currently accept loopback redirects for desktop (native) OAuth clients; re-check at release time.
- **Token vault**: Electron `safeStorage` (DPAPI on Windows). If encryption is unavailable, tokens are **session-only** and the user is told; never plaintext on disk.
- **OAuth client secrets (Google)**: Google Desktop app clients generate a client secret and Google requires it at token exchange. It is stored with `safeStorage` in `secrets.json`, used only in the main process, and never logged or rendered. Microsoft public/native clients need no secret; the field is optional there. This supersedes the earlier assumption that no desktop client has a secret (see OAUTH-SECRET-01).
- **HTML injection point**: message HTML is injected exactly once, into a sandboxed `<iframe>` via the `srcdoc` property inside `SafeMessageHtml`. Because the iframe is sandboxed *without* `allow-same-origin`, React cannot portal into its document, so `dangerouslySetInnerHTML` is not used at all; a source-scan test enforces that neither `dangerouslySetInnerHTML` nor a second `srcdoc`/`innerHTML` sink exists anywhere. This satisfies the intent of HTML-04 (single, auditable injection point); the wording deviation is recorded here.
- **Viewer isolation**: `<iframe sandbox="">` (no `allow-scripts`, no `allow-same-origin`), per-message CSP meta tag, dedicated in-memory session partition with no cookies, `webRequest` deny-by-default for that partition except `simplemail-img:`.
- **Message cache encryption**: not encrypted at rest (better-sqlite3 has no built-in encryption; SQLCipher out of scope). Disclosed in Settings and About.
- **PST reader**: `pst-extractor` 1.12.0 (pure JS, MIT) behind the `PstReader` interface, executed in a `utilityProcess`. An equivalent reader may replace it without touching the rest of the app.
- **PST default mode**: Import (attach is available per file).
- **Installer**: NSIS, per-user install (`perMachine: false`), `allowToChangeInstallationDirectory: true`.
- **Updates**: in-app updates are removed. A new NSIS package is deployed manually; the app performs no update network traffic or restart prompt.
- **Demo mode**: `SIMPLEMAIL_DEMO=1` starts in-process mock IMAP/SMTP servers with seeded fixtures and a `demo` account so the full UI can be exercised (and E2E tested) without real credentials. Demo mode is never enabled in a packaged production launch unless the environment variable is set.
- **Tags are local metadata**: tags live in `message_tags` keyed by account + Message-ID (falling back to `folder:uid`), never written to IMAP keywords or Gmail labels. AI Classify adds the category as a removable tag as well as persisting `category`. Tags survive cache clearing and UIDVALIDITY resets where a Message-ID exists.
- **Read receipts**: Compose can add `Disposition-Notification-To`. Incoming requests are parsed from `Disposition-Notification-To` / `Return-Receipt-To`; a receipt is only sent after explicit confirmation (or the user's opt-in “Always” setting), is addressed to the message From address rather than an arbitrary header-supplied third party, is recorded once per message, and is sent as an RFC 8098 `multipart/report`.
- **Attached PST recovery**: `archives:locate` re-points a linked archive at a moved file and re-reads its folder list. Imported archives remain storage-owned and cannot be relocated. Availability is derived from the file on disk after a restart.
- **Testing profile**: `SIMPLEMAIL_PROFILE` overrides `app.getPath('userData')`; every test run uses an isolated temp profile.

## Deviation / substitution log

| Requirement | Deviation | Reason |
|---|---|---|
| HTML-04 | Injection is via `iframe.srcdoc` instead of `dangerouslySetInnerHTML` | A sandboxed iframe without `allow-same-origin` cannot be rendered into by React; `srcdoc` is the only safe single sink. Enforced by a source-scan test. |
| MAIL-07 rich text, PST-04 attached indexing, PST-13 upload, `mailto:` registration | Explicitly deferred; plain-text compose with signatures is supported | Keep the product surface calm and avoid an HTML editor/sanitizer expansion in this cycle. |
| SORT-02 drag-and-drop | Not required and intentionally out of scope | The move picker covers filing without drag-state complexity; context-menu moves remain a separate gap. |

## Known limitations

- No real OAuth client IDs ship with the app; the user supplies them via Settings or environment variables (see `docs/provider-setup.md`).
- Messages are cached unencrypted (see above).
- Unsigned builds trigger SmartScreen.
- Real PST parsing depends on the external reader; malformed files are handled defensively but only fixtures were available.

## Build-verification results (this host)

| Check | Result |
|---|---|
| `npm run verify` (lint, types, coverage, integration, build, E2E) | Pass |
| Unit/component coverage | 84.54% statements, 76.09% branches, 88.14% functions, 88.56% lines (267 tests) |
| Integration tests (IMAP/SMTP/OAuth/LLM/DB/vault/PST) | 111 pass, 1 opt-in real-model test skipped |
| Playwright Electron journeys | 19 pass (demo account, security permissions, Help, compose, folders, archives) |
| Packaged app (`release/win-unpacked/SimpleMail.exe`) | Launches, loads native SQLite, syncs demo mail |
| NSIS installer | `release/SimpleMail-Setup-0.1.0.exe` produced (unsigned) |
| Performance fixtures | suggestFolders 2.0 ms/call @100k history; classify 5k in 38.1 ms; index 100k in 3.12 s; FTS search 1.7 ms @100k |
| CI workflow | executed on GitHub Actions `windows-latest`: five jobs green ([run 44682453590](https://github.com/Code24x7-R/simplemail/actions/runs/44682453590)) |

## Additional implementation decisions

- **Mock OAuth ID token**: the local mock provider mints an RS256 `id_token` with a served JWKS because
  `openid-client` v5 validates ID tokens in the authorization-code flow. This mirrors real providers.
- **SMTP test transport**: mock SMTP is plaintext; the demo/test endpoint sets `requireTls: false` and
  the SMTP client disables opportunistic STARTTLS for that endpoint. Real endpoints always require
  TLS/STARTTLS.
- **Viewer session**: an in-memory `simplemail-viewer` partition is created at startup, but a
  sandboxed `srcdoc` iframe cannot be moved into it. Isolation relies on `sandbox="allow-popups"`
  (no scripts, no same-origin) plus the per-document CSP and a global image-request block.
- **Archive search**: imported archives are indexed in their own FTS5 table and included in
  `mail:search` for scope `all`/`archive`; attached PSTs are not indexed in place.
- **PST reader**: all PST tests use the deterministic `FakePstReader`; the `pst-extractor` adapter and
  utility-process worker are compiled but real-file parsing remains `unverified-environment`.
- **Deferred by decision:** rich-text/HTML compose, attached-PST indexing, PST upload and
  `mailto:` registration. Drag-and-drop is out of scope. In-app updates were removed in favour
  of manual package deployment. Other partial items remain listed in `EVIDENCE.md`.

## Bugfix: packaged app could not find `jsdom`

**Symptom:** first launch after a Windows install crashed in the main process with
`ERR_MODULE_NOT_FOUND: Cannot find package 'jsdom'`.

**Root cause:** `jsdom` was listed in **both** `dependencies` and `devDependencies`.
electron-builder's dependency collector treats a module that is also a devDependency as
development-only and pruned it from `app.asar`. The dev and E2E runs passed because
`node_modules/jsdom` existed on disk; only the packaged app was affected.

**Fix:** `jsdom` is now a production dependency only (`@types/smtp-server` moved back to
devDependencies). Two regression guards were added:

- `tests/unit/source-scan.test.ts` fails if any runtime dependency also appears in
  `devDependencies`, and asserts the key runtime packages are present.
- `npm run check:package` opens the built `app.asar` and verifies that every runtime
  dependency's `package.json` is inside it. CI runs it after packaging.

Re-verified: rebuilt NSIS installer, `app.asar` contains `node_modules/jsdom` (1,034 jsdom
entries), and the packaged app launches and syncs demo mail (Playwright packaged test).

## Bugfix: single-instance lock ignored the profile override

While reproducing the packaged crash it became clear that `SIMPLEMAIL_PROFILE` was applied
*after* `app.requestSingleInstanceLock()`. The lock is scoped to the user-data directory, so
an isolated test profile still collided with any normally-running SimpleMail instance and the
second process exited immediately. `applyProfileOverride()` now runs before the lock. This
keeps test runs and demo profiles independent while preserving single-instance behaviour for
normal launches.

## Bugfix: PST open failed with `findBtreeItem Unable to find 8750 is desc: true`

**Symptom:** opening/importing a real PST surfaced the raw pst-extractor error
`PSTFile :: findBtreeItem Unable to find 8750 is desc: true`.

**Root cause:** pst-extractor throws that error when a descriptor node referenced by the PST's
B-tree is missing or inconsistent. Two problems in SimpleMail made it fatal and user-visible:

1. `ExtractorPstReader.open()` walked the folder tree and read items without isolating a
   failing branch, so one bad index node aborted the whole scan/open.
2. `PstService.describeReaderError()` only recognised passwords/truncation/corruption, so the
   raw library text was passed straight to the UI.

**Fix:**

- `collectPstFolders()` and `readFolderItems()` isolate each branch and each item-list read:
  a broken subfolder or index node records a warning and traversal continues with siblings;
  items read before the failure are kept.
- `open()` wraps PST construction/root errors; `createReader` failures are wrapped for attach
  and import.
- `describeReaderError()` classifies B-tree/descriptor/inconsistent-index errors as an
  actionable message: import readable parts, or repair/export with Outlook's ScanPST.
- Scan results expose `warnings`; the Import dialog lists them (first five) and a `pst:warning`
  event shows a non-blocking notice during import. Attach mode reports the same warning count.

**Tests:** `tests/unit/pst-reader.test.ts` (sibling traversal, partial item read, malformed
folder lists) and three new integration cases in `tests/integration/pst.test.ts` (actionable
scan error, actionable import error without raw text, warnings surfaced for scan and import).

**Limitation:** a real damaged PST was not available on this machine. The failure mode is
simulated at the adapter boundary; real-file recovery remains `unverified-environment`.

## Follow-up: PST scan accuracy on a real Outlook file (Unicode, 5,791 items)

Testing a real 23 MB Unicode PST (`backup.pst`) showed two scan-quality issues even though
the file's mail was fully readable:

1. The dialog said **Format: unknown** — the adapter hard-coded `'unknown'`.
2. Two Outlook **search folders** (`SPAM Search Folder 2`, `ItemProcSearch`) produced
   `findBtreeItem` warnings. They contain no mail; treating them as damaged mail folders was
   misleading.

**Fix:** `pstFormatForFileType()` maps pst-extractor's file type (14/15 ANSI, 23/36 Unicode).
Folder traversal now classifies unreadable **Outlook-internal or non-mail containers**
(`Outlook.*`, `IPF.Appointment/Contact/Task/StickyNote/Journal/Configuration/OutlookHomepage`,
or names matching search folder/ItemProc/Search Root) as `skippedFolders` instead of
`warnings`. The Import dialog shows them in a neutral “no mail; normal for Outlook data files”
note. Amber warnings remain reserved for mail-bearing folders.

**Verified read-only against the real file:** format `unicode`, 5,791 total / 5,772 mail,
`warnings: []`, `skippedFolders: [SPAM Search Folder 2, ItemProcSearch]`, `Polycom` 8 items.
No message content was inspected or retained.

## Bugfix: "PST parser did not respond in time" and invisible import progress

**Symptom:** clicking Import on the real 23 MB PST eventually produced
`The PST parser did not respond in time`, with no visible progress.

**Root causes:**

1. Every worker request used a 60 s timeout. Opening a large PST on first read (Windows Defender
   scanning the file, cold disk) can exceed that. The timeout text did not say which operation
   stalled.
2. The dialog stayed on the scan summary while the worker opened the archive (10–60 s), and the
   progress bar used `foldersDone / foldersTotal`. The 1,718-message Inbox is a single folder, so
   the bar stayed at 0 % for ~65 s even while messages were importing.
3. `bytes` used `attachment.filesize` from pst-extractor, which is a `Long` object and inflated a
   23 MB PST to 1.7 GB.
4. The time estimate assumed 120 messages/sec; measured end-to-end throughput is ~20/sec.

**Fix:**

- Worker timeouts: open/list/message 300 s, close 10 s. Timeouts name the operation and suggest
  closing Outlook / copying the file locally. Slow requests (>5 s) are logged with `cmd`/elapsed.
- The Import dialog immediately shows “Opening the archive and reading its folder list…” and hides
  the action buttons until the first progress event.
- `ImportProgress` carries `messagesTotal`; the bar uses the larger of folder progress and
  processed-message progress, so it moves during a large folder.
- Attachment/message sizes use the decoded byte length, not `filesize`; the field is labelled
  “Content processed”.
- Estimate uses the measured ~20 messages/sec (5,772 messages → ~289 s).

**Verified on the real file:**

- Previous build, full import: 4 m 48 s → 5,755 imported + 17 duplicates = 5,772 mail, 19 non-mail
  skipped, **0 failed**.
- New build: first progress at 11 s (includes open), 50 messages / 2.4 MB; cancel at 200 messages
  works; `messagesTotal` = 5,772; scan estimate 289 s.

## Bugfix: imported archive was invisible until restart; profile/log path

**Symptom:** a 10,542-item import finished successfully, but no archive, folders or mail appeared
in the sidebar. The archive database and folders were present on disk.

**Root cause:** `PstService` inserted the `archives` row but never emitted `archives:changed`.
The renderer only reloads archives on startup or on that event, so the sidebar kept its stale
empty list. Restarting the app would have shown it.

**Fix:**

- Emit `archives:changed` as soon as the archive row is created (so it appears during an import)
  and again when the import completes.
- On `pst:done`, the renderer reloads archives, auto-expands the imported archive and shows a
  “your archive is open under Archives” toast; on startup it auto-expands the newest archive.
- Sidebar opens the expanded archive and loads its folders immediately.

**Profile/log path correction:** the user-data folder was never `%APPDATA%\SimpleMail`; it is
`%APPDATA%\simplemail` (Electron derives it from the lowercase package name). `applyProfileOverride`
now pins that lowercase path explicitly so a future app-name change cannot silently orphan the
message cache, tokens and imported archives. Logs: `%APPDATA%\simplemail\logs\main.log`.

**Evidence:** integration test asserts `archives:changed` on start and completion and the archive
appearing in `listArchives`; component test asserts the store reloads and auto-expands on
`pst:done`. The real import on this machine produced `archive.pst` (195 MB, 19 folders, 10,542
messages) and the row is readable from the main database.

## Bugfix: archive messages failed with "Archive not found"

**Symptom:** imported archives listed folders and messages, but opening any message showed
`Archive not found`.

**Root cause:** `ArchiveStore` only knew its database file path. `mapSummary()` stamped every
`MessageSummary.archiveId` with that path (for example `…\archives\d2b1d3df.db`) instead of the
archive row ID. The renderer then called `mail:get` with the path, and `Repository.getArchive()`
correctly failed to find an archive with that ID. Folder listing worked because it used the real
ID from the sidebar target.

**Fix:** `ArchiveStore` now receives its archive ID from `PstService` and stamps summaries with
it. `archiveMessage`, `archiveMessages`, search results and attachments therefore all resolve
the same archive. Multiple imported archives are keyed independently.

**Tests:** the PST integration suite now asserts `messages[0].archiveId === archiveId`, opens a
message through that ID, and imports two PSTs side by side, checking each archive's messages and
detail resolve to their own ID, then removes one without affecting the other.

**Verified on the real archive:** with a copy of the user profile, `archive.pst → Inbox → first
message` rendered in the reading pane (iframe) with no `Archive not found`.

## Feature: remove/detach an archive from the archive group

The only removal path was buried in the Import dialog’s “Existing archives” list and used a
native confirm. Added a direct flow from the sidebar archive group:

- Each archive row has a `✕` action (accessible name “Remove archive …” / “Detach archive …”).
- A modal states the exact consequences: imported archives delete the local copy of
  {mail count} messages and attachments and cannot be undone; linked PSTs are detached and the
  file is left untouched. The source path is shown.
- Cancel/Escape aborts. Confirming calls `pst:remove` with `confirm: true`, removes the row,
  deletes the archive DB + blobs for imports, collapses/expands to the next archive, and returns
  the reading pane to mail if the removed archive was open.
- The Import dialog’s archive list uses the same modal instead of `window.confirm`.

## Feature: search scope selector (this account / this archive / all archives / everything)

Search previously ran against the current account (or all accounts when no account was
selected) **and** every imported archive at once. There was no way to say “search only this
archive”.

- New `SearchScope`: `this-account`, `this-archive`, `all-archives`, `everything`.
- The message list shows a **Search in** selector under the search box:
  - inside an imported archive: **This archive** (default), All archives, Everything;
  - inside an attached/linked PST: This archive is disabled (“linked, not indexed”), default
    Everything;
  - inside a mail folder: This account (default), All archives, Everything.
- Changing scope re-runs the active query; the header shows `N results · <scope>`.
- IPC `mail:search` now takes `scope` + optional `archiveId`: `this-account` searches only that
  account’s cache, `this-archive` only that archive’s FTS index, `all-archives` every imported
  archive, `everything` every cached account plus every imported archive.
- `PstService.searchArchive()` scopes to one archive; `searchArchives()` builds on it.
- Results keep their real `archiveId`, so opening a result from “All archives”/“Everything”
  still resolves the correct archive.

## Feature: separate inline styling images from document attachments

HTML mail often carries dozens of small PNG/JPG parts (logos, backgrounds, icons, spacers)
that mailparser reports as attachments. They cluttered the attachment strip and made real PDFs
hard to find.

- New pure classifier `classifyAttachment()` in `shared/mail/attachments.ts` returns
  `attachment` or `inline` using: embedded message → attachment; non-image → attachment;
  `Content-Disposition: attachment` → attachment; otherwise marked inline (content-id,
  `multipart/related`, `Content-Disposition: inline`, or PST “invisible in HTML”) and either
  ≤512 KB or a styling filename (`image001.png`, logo/signature/banner/icon/…); ≤16 KB images
  and styling names are also inline without a cid. Large cid images (pasted photos) stay visible.
- MIME parsing (`mailparser`) now records `contentId`, `disposition` and `related` and sets
  `kind`; PST extraction now records `contentId` (needed for cid rendering) and
  `isAttachmentInvisibleInHtml`.
- `hasAttachments` (paperclip, `has:attachment` search) is true only when a document attachment
  exists; inline-only newsletters no longer show a paperclip.
- Reading pane shows document attachments first. Inline images collapse behind
  “Show N inline images”; they stay individually saveable when expanded. Dates/headers unchanged.
- Existing archive DBs are migrated once (`archive.db` `user_version` 1): attachment metadata is
  reclassified, `has_attachments` corrected. No message bodies are touched.

Verified on the real archive: the “IMPORTANT CHANGES…” message shows **1 attachment** (the PDF)
plus **Show 8 inline images**; the MyAnalytics message shows **No document attachments** with
16 inline images collapsed.

## Bugfix: Google sign-in failed and no mail synced ("iss missing from the response")

**Symptom:** with a configured Google client ID, sign-in did not create an account and no mail
appeared. The main log showed `OAuth flow failed … "iss missing from the response"` and no
rows in `accounts`/`folders`/`messages`.

**Root cause:** Google (and OpenID Connect providers implementing RFC 9207) include an `iss`
parameter in the authorization redirect, and discovery advertises
`authorization_response_iss_parameter_supported: true`. openid-client v5 requires that parameter.
SimpleMail rebuilt the callback as `{ code, state }` only, discarding `iss`, so callback
validation failed *before* the token exchange. Nothing was ever stored, so the UI had nothing to
sync.

**Fix:**

- Pass the **entire callback query** (`code`, `state`, `iss`, `session_state`, …) to
  `client.callback()` instead of reconstructing two fields.
- If `userinfo` is unavailable, read the email from the already-verified ID token before failing.
  If no email is available, fail with an actionable message instead of inventing
  `unknown@localhost` (which guaranteed an IMAP auth failure).
- Surface connection failures: new `mail:sync-error` event and toasts. IMAP auth failures now
  include the provider's reason (for example “IMAP access is disabled for this account”),
  instead of silently returning an empty folder list.
- `auth:needs-reauth` messages now include the real reason as well.

**Tests:** the mock provider now advertises RFC 9207 and sends `iss` (the OAuth integration test
fails without the fix); a new case forces `userinfo` to fail and verifies the ID-token email
fallback; a synthetic `MailAuthError` test verifies `mail:sync-error`/`auth:needs-reauth`
messages. Real Google consent remains `unverified-environment` until the user retries.

## Bugfix: Google token exchange failed with "client_secret is missing"

**Symptom:** the log showed `OAuth flow failed … "invalid_request (client_secret is missing.)"`
after consent.

**Cause:** the configured Google client is of type **Web application**. Google requires a client
secret for web clients at the token endpoint. SimpleMail is a public/native OAuth client:
openid-client is configured with `token_endpoint_auth_method: 'none'` and there is deliberately
**no client-secret setting** (AUTH-01). Desktop/native clients use PKCE without a secret.

**Change:**

- Raw provider errors are now mapped by `oauthFailureMessage()`: a missing secret explains that
  the client is a Web application client and that a **Desktop app** client (or Microsoft
  “Mobile and desktop applications” platform) is required; `invalid_client`,
  `redirect_uri_mismatch` and `invalid_grant` get specific guidance.
- Settings → Accounts and `docs/provider-setup.md` state that web-application clients are not
  supported and why.

No secret storage was added. If a provider ever forces a secret for a public client, that would
be a separate, explicitly approved decision; the recommended fix is a desktop client.

## Bugfix/feature: Google desktop client secrets (OAUTH-SECRET-01)

Google’s “Desktop app” OAuth clients still require `client_secret` at the token endpoint; the
earlier implementation assumed public clients never send one, so consent succeeded but token
exchange failed with `client_secret is missing`.

- Added optional OAuth client secrets in **Settings → Accounts** for Google and Microsoft.
  Values go to the main process, are encrypted with Windows DPAPI (`safeStorage`) in
  `secrets.json`, never written to `settings.json`, never logged or rendered, and are used only
  by openid-client (`client_secret_post`).
- If DPAPI is unavailable, the secret stays in memory for the session and the UI says so.
- Environment overrides: `SIMPLEMAIL_CLIENT_SECRET_GOOGLE` / `_MICROSOFT`.
- Mock provider can now require a secret; tests verify the secret reaches the token endpoint
  and that a missing secret produces the actionable guidance.
- `client_secret is missing` guidance now points to Settings → Accounts and the Google secret,
  not only to “use a desktop client”.

## Bugfix: Google token lacked the Gmail IMAP scope → “Invalid credentials (Failure)”

**Symptom:** sign-in completed and saved `32894601rr@gmail.com`, but IMAP failed with
`Invalid credentials (Failure)`. The token row showed scope only:

```
openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile
```

**Cause:** Google did not grant `https://mail.google.com/`, so the access token is not valid for
IMAP, regardless of Gmail’s IMAP setting. This happens when that scope is missing from the OAuth
consent screen’s **Data Access** list (or consent was granted to a client/account without it).

**Fix:**

- `requiredScopes` per provider (Google: `https://mail.google.com/`; Microsoft: IMAP + SMTP).
  After the token exchange, missing required scopes abort sign-in with an actionable message
  naming the missing scope and the Cloud Console location.
- Existing accounts are checked before IMAP: a stored token without the mail scope now produces
  “Google has not granted Gmail access… use Re-sign in” instead of an IMAP credential error.
- IMAP auth failures add Gmail-specific guidance (enable IMAP + check the scope).
- Error toasts are deduplicated per account for 60 s (and identical toasts are not stacked), so a
  failing sync no longer produces a wall of dialogs.
- Mock OAuth can omit scopes; tests cover partial consent and the pre-IMAP check.

**User action required:** add `https://mail.google.com/` under OAuth consent screen → Data Access,
save; enable IMAP in Gmail settings; then remove/re-add the account (or Re-sign in) so a new token
with the Gmail scope is issued.

## Feature: multi-select messages for bulk actions

The list only supported a single selected message, so Move/Delete/Archive/Junk acted on one
item at a time.

- Selection state is `selectedUids` plus an anchor; the last focused message (`selectedUid`)
  drives the reading pane.
- Plain click opens one message. **Ctrl/Cmd+click** toggles a row, **Shift+click** selects a
  contiguous range, checkboxes toggle without opening, the header checkbox selects all loaded
  rows, `x` toggles the focused row, `Ctrl+A` selects all loaded, `Escape` clears a multi-selection.
- With two or more selected, the list shows a compact **Bulk actions** bar and the reading pane
  shows a bulk action panel. Actions: Move, Archive, Delete, Junk, Mark read/unread, Clear.
- Move reuses the move picker with all selected UIDs; Delete/Archive/Junk operate on the whole
  selection. Delete/Archive over 50 items and Junk over 50 show a confirmation.
- Selection is only offered in a mail folder with no active search. This avoids mixing folders,
  archives or accounts in one action; archives stay read-only and search results open singly.
- Selection is pruned when the list reloads and cleared on folder change, moves, deletes,
  junking and account changes. Flag actions keep the selection.

## Bugfix/feature: stable non-contiguous multi-select and Empty Trash (BULK-02)

**Symptom:** checking non-contiguous rows could drop earlier selections, and they seemed to
reappear when another row was checked.

**Cause:** checkbox selection was coupled to opening a message. Checking the first row called
`openMessage()`, which reset `selectedUids` to that one row, started a body fetch and (for unread
mail) a `markRead` action whose `reloadMessages()` could race the next checkbox clicks.

**Fix:**

- Checkbox/modifier selection is now a distinct mode (`bulkSelecting`). It never opens a message,
  never marks it read and never triggers a body fetch. The reading pane shows the selection panel.
- All selection mutations use functional Zustand updates (`set(state => …)`) so rapid
  non-contiguous clicks accumulate correctly; the anchor is kept for Shift ranges.
- Plain row click still opens one message and leaves bulk mode. `x`, `Ctrl+A`, `Shift+click`,
  checkboxes and the header checkbox all enter bulk mode; `Escape` clears it.
- Selection remains pruned on reload and cleared on folder/account change, moves, deletes and junk.
- The list bar and reading pane both show the selection; both use the same actions.

**Empty Trash (permanent delete):** the Trash folder now has an **Empty Trash** action (header,
with the message count). It confirms that the action cannot be undone, calls the provider’s
`emptyMailbox()` (IMAP `STORE \Deleted` + `EXPUNGE` over the whole mailbox), clears the local
Trash cache and updates folder counts. It requires a connection; offline attempts fail with a
toast rather than queuing a destructive operation. No per-message permanent delete was added.

**Tests:** component non-contiguous select/deselect, no-open/no-mark-read on checkbox, select-all,
bulk archive IPC, Trash empty with confirmation; integration moves a message to Trash and verifies
`emptyTrash` removes only Trash; E2E deletes one message then permanently empties Trash.

## Feature: folder/label CRUD

Added create, rename and delete for IMAP folders. In Gmail these are labels; the UI calls them
folders and notes that labels are folders.

- **Create:** “+” in the Folders header (root) or “New subfolder” in a folder’s ⋯ menu. Names are
  validated by a pure helper (`shared/mail/folders.ts`): non-empty, ≤120 chars, no control
  characters, no hierarchy separator (use New subfolder), no leading/trailing dot, unique
  case-insensitively within the parent. The new folder is selected after creation.
- **Rename:** custom folders only. The server is renamed first, then cached folder paths (and all
  descendants) are updated; the reading pane follows the new path.
- **Delete:** custom folders only, with a confirmation. A folder with subfolders must be emptied of
  subfolders first. Cached messages/folders for the deleted path are removed; Gmail may keep the
  messages under other labels (the confirmation says so). If the deleted folder was open, the app
  returns to Inbox.
- **Protection:** Inbox, Sent, Drafts, Trash, Junk, Archive and other special-use folders cannot
  be renamed or deleted. Creating a subfolder under them is allowed.
- **Offline:** all three operations require a connection and fail with an actionable toast rather
  than queueing structural changes.
- **Mock IMAP server** now implements CREATE/RENAME/DELETE (including renaming children) so the
  demo and integration tests exercise the real IMAP client.

**Tags are separate local metadata**, not folders/labels. They live in `message_tags` keyed by
account + Message-ID and are never written to IMAP keywords or Gmail labels; see the tag decision
above. Folders/labels and tags can therefore coexist without changing the folder model.

## Refinement: explicit selection mode, batch mode only at two or more (BULK-03)

The first bulk implementation always showed a checkbox on every row and opened the selection
panel for a single checked message. The list is now calmer and batch actions only appear when
they are useful:

- **Default view:** no checkboxes, no bulk bar, normal reading pane. A **Select** button in the
  message-list header enters selection mode. Ctrl/Cmd+click, Shift+click, `x` and `Ctrl+A` also
  enter it directly.
- **Selection mode:** row checkboxes and the select-all checkbox appear. Checkbox clicks toggle
  selection without opening, fetching or marking a message read.
- **One selected:** the reading pane shows “1 message selected” with *Open message* and *Clear
  selection*; no batch operations are shown. The list shows “choose at least one more”.
- **Two or more selected (batch mode):** the compact Bulk actions bar and the reading-pane batch
  panel appear with Move, Archive, Delete, Junk, Mark read/unread and Clear. This is the only
  state where batch operations are available.
- **Open or clear:** plain row click or *Open message* leaves selection mode; `Escape`, *Clear*,
  Cancel and the end of a destructive action also leave it.
- Checkboxes remain hidden when searching or viewing an archive; there is no selection mode in
  those contexts.

Tests updated: checkboxes absent by default, selection-mode entry, stable non-contiguous
selection without opening, one-selection guidance without batch actions, batch actions at two,
and the E2E multi-select journey now enters selection mode first.

## Refinement: single batch action surface; create a folder during Move (MOVE-02)

- The duplicate batch button group was removed from the message list. Batch operations now live
  only in the **reading-pane batch panel**. The list keeps a slim status line
  (“N selected · batch actions on the right”) and an **Exit** control; no action buttons.
- The **Move** picker gained **+ New folder…**. It creates a top-level folder (same validation
  and duplicate rules as the sidebar) and then moves the selected messages into it in one step.
  Errors (invalid/duplicate name) are shown and the picker stays open. Selections over 50 ask for
  confirmation before creating and moving.
- Folder creation from the picker emits the normal `mail:updated`/folders refresh, so the new
  folder appears in the sidebar after the move.

## Enhancement: read/unread toggle (READ-TOGGLE-01)

- The reading pane has a single **Mark unread / Mark read** button that reflects the current
  state and flips it. A single checked message in selection mode also has this button in its
  panel.
- Batch actions now expose one read toggle instead of two: if every selected message is read it
  offers **Mark unread**, otherwise **Mark read** (mixed selections become read first).
- `u` uses the same toggle for the focused message or the current selection.
- Flag changes update the list and the open message optimistically before the reload, so the
  button label flips immediately. Archives remain read-only and hide the toggle.

## Workflow completion pass (CORE-04)

Reviewed all implemented email workflows and closed the highest-value daily-use gaps:

- **Reply all** prefills sender + To + Cc, excludes the account address, and has an `a` shortcut.
- **Star/unstar** toggles a message or the whole selection; `s` shortcut; optimistic state.
- **Mark all read** in the current folder (server `STORE 1:* \\Seen`, local cache and unread count).
- **Undo for Archive/Delete** by returning the move id from the action and reusing the move-undo
  path; moves made from the move picker already had undo.
- Read/star/queue flag changes update the list and open message immediately.

See `docs/WORKFLOW-REVIEW.md` for the full coverage table and remaining prioritised gaps. The main
remaining daily-use gaps are server-side drafts, forwarding original attachments, recipient
autocomplete, and quick list filters.

## Core workflow completion pass 2 (CORE-05)

- **Server drafts:** `mail:saveDraft` appends a raw draft to the Drafts folder (`\Draft`, `\Seen`),
  replaces the previous draft UID (STORE `\Deleted` + UID EXPUNGE), syncs the folder, and deletes
  the draft after a successful send. `Edit draft` in the reading pane reloads it into Compose.
  Manual save only (local autosave continues); not continuous server autosync.
- **Forward attachments:** document attachments (not inline styling images) are carried by
  reference (`RemoteAttachmentRef`) and fetched in the main process at send/save time. Forwarding
  from imported PST archives remains body-only because the send path is account-bound.
- **Recipient autocomplete:** `contacts:recent` aggregates cached From/To/Cc addresses; Compose
  feeds them to native `<datalist>` for To/Cc.
- **Quick filters/sort:** backend `listMessages`/`countMessages` support unread/starred/attachment
  filters and newest/oldest/sender/subject sorting; the same options are applied by `ArchiveStore`
  for imported archives. UI exposes two compact selects for accounts and imported archives.
  Attached PSTs stay unfiltered because every change would rescan the file in place.
- **Threading:** `threadKeyFor` derives a stable key (root References → In-Reply-To → Message-ID);
  summaries carry it and a persisted `thread_key` column keeps cross-folder queries cheap. The
  list groups into conversation rows; a chevron expands the conversation inline and shows a folder
  badge on members from other folders. A collapsed conversation checkbox selects every loaded
  member, including cross-folder members, and batch actions group by source folder so a move,
  archive, delete, junk, read or star action never applies a UID to the wrong mailbox. The reading
  pane shows the full cached conversation strip. Off by default.
- **Move MRU:** last five successful move destinations per account, stored in localStorage, shown
  as “Recent folders” in the picker.

## Email rendering fidelity and contrast (CORE-06)

- `<style>` blocks are no longer discarded wholesale. A small parser extracts plain rules, drops
  at-rules (`@import`, `@media`, `@font-face`) and filters every declaration through the same
  inline-style allowlist (no `url()`, `image-set()`, `expression`, positioning or scripts). Safe
  declarations are inlined onto matching elements; original inline styles still win. This restores
  provider class-based colours (for example Google security alerts) without keeping active CSS.
- A contrast pass walks the sanitized tree and only when an element sits on an explicitly coloured
  surface changes text below WCAG 3.5 to the higher-contrast of black/white. Intentional muted greys
  on the default white surface are left alone.
- Message bodies keep a light viewer canvas in both app themes, because email colours are authored
  for light surfaces; the surrounding app chrome still follows the theme.
- Long sender addresses expose their full value through a native `title` tooltip in the reading pane
  and message list.

## Standard IMAP/SMTP password accounts (CORE-07)

- A fourth provider kind, `imap`, represents a generic mailbox. Its `Account` carries optional
  `username`, `imap` and `smtp` server settings (host, port, secure). OAuth providers keep using
  the provider table; no OAuth configuration applies to generic accounts.
- Non-secure ports are never allowed to fall back to plaintext: IMAP uses `doSTARTTLS` and SMTP
  sets `requireTLS`. Implicit TLS (993/465) is supported directly. Certificates are verified.
- Both the IMAP login/folder list and SMTP authentication are checked before the account row is
  written, so a bad host/password cannot leave a half-configured account behind.
- The password is stored as the vault's access secret (DPAPI-encrypted) with no refresh token;
  password expiry means the user updates it through re-auth. Re-auth re-checks both servers and
  rebuilds the runtime. The password never reaches the renderer after submission and is never
  logged.
- Generic IMAP servers do not save sent mail automatically, so SimpleMail appends the raw sent
  message to the Sent folder for `imap` (and demo); Gmail/Microsoft keep their server-side copy.
- Per-account server settings require schema migration 3 (`username`, `imap_json`, `smtp_json`).

## Multiple Google/Microsoft accounts (AUTH-11)

- Google authorization now uses `prompt=select_account consent`; Microsoft already used
  `prompt=select_account`. The browser chooser appears for every add/re-auth so a user can connect
  several mailboxes under the same client ID.
- Accounts are keyed by their generated UUID, not by provider or email, so two Google accounts (or
  two Microsoft accounts) coexist with independent caches, drafts, queues, histories and vault
  entries. Sidebar selection switches the owning account.
- Signing into an already-connected provider + email refreshes that account's tokens and returns the
  existing row instead of creating a duplicate. The runtime is rebuilt so the next sync uses the new
  tokens.
- OAuth re-auth verifies the returned email before saving anything. Selecting a different mailbox
  while re-authorising an account fails with an explicit message, preventing token/account mix-ups.
- The Add Account panel labels are action-oriented (**Add Google account**, **Add Microsoft
  account**) and explain that multiple mailboxes are supported.
- OAuth progress is emitted from the main process as `auth:progress` phases rather than faked in the
  renderer. The add dialog renders the live phase, disables duplicate submits, shows a short success
  state, and displays a first-sync failure instead of claiming the account is ready. Timeout errors
  explain the 5-minute browser-completion window.
- Adding a Google/Microsoft account opens a credential sheet before the browser flow. It shows the
  shared provider client ID, accepts the secret, saves both through the existing settings/vault
  path, and explains that one OAuth app serves every mailbox of that provider. Google requires both
  values; Microsoft's secret remains optional. This avoids launching a browser flow that can only
  fail at token exchange when the secret is missing.
- Google's callback `access_denied` (403) is mapped to explicit guidance: while the consent screen
  is in Testing, every account must be listed under **Test users**; a Workspace admin can also block
  the app. The callback error code is carried through the loopback rejection so this is not shown as
  a generic sign-in failure.

## Account isolation and cache normalisation (CORE-08)

- A compose window now carries its owning `accountId`. Replies, forwards, local autosaves,
  server-draft saves and sends all use that owner. Switching accounts saves the open draft under
  that account's local key and closes compose; it never reopens another account's reply context.
  Legacy unscoped `simplemail:draft` entries are ignored to avoid cross-account leakage.
- Folder trees are cached per account in the renderer. A switch paints the cached tree immediately and
  skips the folder IPC entirely when a non-empty cache exists. Refreshes compare path/special-use/count signatures and keep the same array when nothing changed.
  `mail:updated` and `mail:sync-progress` are ignored when their `accountId` is not selected.
- `reloadMessages` carries a sequence number so a slow response from a previous account/folder
  cannot overwrite the current list.
- The renderer keeps a bounded (24-entry) message-window cache keyed by target + filter + sort.
  Selecting an account/folder paints the cached window synchronously, then the SQLite/IPC read
  reconciles it. Search results are never cached. Cache entries are replaced on every completed
  reload, evicted least-recently-used, and cleared by Clear cache/account removal.
- Full account syncs are coalesced for 60 seconds per account; `mail:sync` accepts `force` and the
  **Sync now** button always forces. Folder-filtered/IDLE syncs are never coalesced. Non-selectable
  containers (Noselect, for example Gmail's `[Gmail]`) are listed but skipped for STATUS/sync.
- Imported PST archives already use a local SQLite store; attached PSTs keep an open reader and the
  sidebar caches each archive's folder list after first expansion. No per-account-switch PST query
  is performed.

## Workflow completion pass 3 (CORE-10..CORE-12)

- Server drafts now autosave 1.5 s after edits through a serialized queue. Saves read the latest
  compose snapshot, reuse the returned draft UID, show syncing/synced/error status, are cancelled
  before send, and are flushed on close/account switch while keeping a local copy. Explicit Save
  keeps its success toast.
- Confirmed rules are managed in Settings: sender/domain validation, existing non-Inbox target,
  duplicate rejection, explicit move confirmation, enable/pause and delete. Application remains
  limited to cached Inbox messages (first 500), logs matches/move IDs, records the move for undo,
  and skips non-selectable/missing targets. Automatic rule offers are still future work.
- The offline queue inspector lists pending/failed actions with payload summaries, attempt counts
  and errors; supports retry one, retry all and cancel. Replay remains ordered; a failure marks the
  item as error and leaves it for the user rather than guessing at renamed/missing targets.

## LM Studio native LLM endpoint and diagnostics (CORE-13)

- The adapter detects LM Studio native paths ending in `/api/v1/chat` (or `/api/v1`, to which it
  appends `/chat`) and uses `model`, `system_prompt`, `input`, `temperature`,
  `max_output_tokens`, and `stream:false`. It parses the native `output[].content` message array.
- OpenAI-compatible paths ending in `/v1` or `/chat/completions` keep the previous streaming
  chat-completions behaviour. A bare loopback URL such as `http://localhost:1234` defaults to the
  LM Studio native endpoint; use an explicit `/v1` for the OpenAI-compatible mode.
- The Settings page documents both forms and offers **Test assistant**, which runs a tiny
  end-to-end JSON probe. Failed probes surface status-specific hints: unreachable server/port,
  wrong path (404/405), missing/unloaded model (400/422), rejected API key (401/403), busy model
  (429), server crash (5xx), timeout/model loading, empty output, and non-JSON model output.
- Native mode does not stream deltas; OpenAI-compatible mode retains SSE streaming. Both paths
  retain schema validation, truncation and the no-tools safety prompt.

## Promotion tagging and grouped bulk actions (CORE-14)

- `Classify` with the assistant now persists the returned category in SQLite with confidence 1,
  signals `["llm"]`, and the current classifier version, so background classification does not
  overwrite it. The open message and visible list badge update immediately; imported archives stay
  read-only and show a suggestion only.
- The Promotions smart view queries category=promotion across the account (bypassing the optional
  Inbox hide-promotions filter), groups messages by sender address, and shows folder membership.
- Bulk actions operate on selected sender groups and group their UIDs by source folder before
  calling the existing move/action APIs. Move/archive/delete are confirmed with a count; messages
  already in the destination are skipped. No promotion is moved automatically.

## Periodic polling and IDLE recovery (CORE-15)

- `MailService.startPolling()` runs every 5 minutes, syncing only `INBOX` for every configured
  account (demo excluded). It is a fallback for servers without IDLE, for silent IDLE failures and
  for accounts that have not been selected in the current session. The selected account still gets
  event-driven IDLE updates.
- `ImapProvider` reports unexpected socket closes. MailService marks the runtime disconnected,
  stops IDLE, and reconnects with bounded backoff (5 s, 15 s, 60 s, 300 s). Successful reconnect
  immediately syncs INBOX and restarts IDLE. Intentional logout/re-auth/removal does not schedule a
  reconnect.
- Poll/reconnect work is per-account and skips accounts that need re-authentication; ordinary
  full-sync cooldown does not suppress the INBOX poll.

## Older-mail backfill and list pagination (MAIL-03, MAIL-04)

- **Symptom:** IMAP inboxes stopped at the newest messages (around October 2026 on the
  reporting account); mail still present on the server was absent from the app.
- **Root cause:** initial sync intentionally cached only the newest 500 UIDs per folder, but no
  later pass ever fetched below that window. The renderer also requested only the newest 300
  cached rows and had no way to ask for more, so even a complete cache would have hidden older mail.
- **Fix:** folders now persist a `backfill_uid` floor (schema migration 5). After the newest window
  is cached, sync walks backwards in 500-UID pages until UID 1 or the server's message count is
  reached, then records `backfill_uid = 0`. Existing caches seed the floor from their oldest cached
  UID so upgrading users resume backfill instead of restarting. The renderer loads the next 300-row
  page near the bottom of the virtual list and appends it without dropping the current selection.
- **Bounds:** the first paint remains the newest 500 headers; backfill is sequential, yields between
  batches, and is idempotent (`upsertHeaders`). A sparse UID space stops once the cached count
  matches the server count rather than walking empty numeric gaps.
- **Manual confirmation (2026-11-15):** the reporting user verified the fix in the running app
  against Gmail and additional real IMAP accounts: mail older than the previous newest-500 window
  (including pre-October 2026 mail) now appears, and older pages load in the list.

## Cache and parser hardening (STORE-02, STORE-03, PST-05/SEC-09)

- **Corrupt cache recovery:** startup runs `PRAGMA quick_check(1)`. If the database cannot be opened, a migration fails, or the check reports a problem, SQLite error codes/messages are classified as corruption and the cache file plus `-wal`/`-shm` are renamed to `*.corrupt-<timestamp>` before a fresh schema is created. The UI is told where the backup is; tokens, accounts and imported archives live in separate stores and are unaffected.
- **Cache cap:** `Clear local cache` now also clears UIDVALIDITY/UIDNEXT/MODSEQ/backfill cursors, so the next sync repopulates instead of thinking the folder is complete. The configured `cacheCapMb` is enforced after sync, after settings changes and at startup. Oldest bodies are cleared first (headers and list rows remain and re-download on open); only if necessary are oldest message rows removed. A checkpoint and one `VACUUM` reclaim the file space. The cap is intentionally newest-mail-oriented: evicted older cache is disposable, and Clear cache remains the full rebuild path.
- **Stale server messages:** sync compares local and remote counts. When local is larger, it fetches the authoritative UID list and removes cached rows that no longer exist. Flag refresh now fetches an explicit UID set instead of a potentially huge sparse min..max range.
- **PST resource limits:** the utility process is capped at a 512 MB V8 heap and a 768 MB working set, has an idle heartbeat, and request timeouts kill a wedged worker. Fatal parser failures (timeout/memory/heartbeat/crash) abort the current operation and keep an import `complete=false` so it remains resumable; per-item/per-folder PST damage still uses the existing partial-read path. A hostile real PST is still required for final validation (UV-PST-02).
- **Electron fuses:** electron-builder flips RunAsNode off, Node options and CLI inspect args off, cookie encryption on, embedded ASAR integrity on, and only-load-from-ASAR on. `scripts/check-packaged.cjs` reads the fuse wire and is part of `npm run package`. The packaged smoke test attaches through Chromium CDP because the production inspector flag is intentionally disabled. Fuses stay even though in-app updates were removed.

## Manual verification update (2026-11-15)

- **Manual-pass:** `UV-MAIL-04` real SMTP send → exactly one Sent copy and one send across a forced
  auth refresh; `UV-UPD-01` SimpleMail 0.1.0 NSIS install → in-place upgrade → uninstall with the
  `%APPDATA%\simplemail` profile preserved; `UV-PST-02` real locked, password-protected/corrupt and
  mid-import-removed PST cases produced actionable errors without a crash and left failed imports
  resumable.
- **Still open:** `UV-MAIL-02` (Outlook/Exchange Junk) remains unverified; `UV-MAIL-03` real IDLE
  reconnect is WIP; `UV-SEC-01` manual testing did not trigger SmartScreen or a permission prompt,
  so neither path is claimed as verified.

## Moved-message UID space (MOVE-UID-01)

- IMAP assigns destination UIDs, so a cached row moved between folders must adopt the destination
  folder's UIDVALIDITY. Keeping the source UID space could collide with an already-cached
  destination row and later make deletes hit `UNIQUE(account_id, folder_id, uid, uid_validity)`.
- COPY/MOVE responses without UIDPLUS `COPYUID` now resolve destination UIDs by stable Message-ID;
  when no match exists the caller falls back to the source UID. `Repository.relocateCached` drops
  stale duplicate rows before updating, and header upsert adopts a same-UID row instead of
  inserting a second one.
- Migration 6 re-aligns pre-existing cached rows whose UIDVALIDITY differs from their folder,
  dropping rows that would duplicate a current row.

## Duplicate folder rows (FOLDER-DUP-01)

- The sidebar was a flat list of leaf names. Two different folders with the same leaf (for
  example `Projects/2024` and `Archive/2024`) looked like duplicates, and the name fallback could
  label a user folder named "Archive"/"Sent" as a second system folder next to Gmail's
  `[Gmail]/All Mail` / `[Gmail]/Sent Mail`.
- LIST results now normalize root INBOX to `INBOX`, merge duplicate paths, and assign each special
  use at most once: explicit SPECIAL-USE attributes win, then the by-name fallback fills only a
  still-missing slot, preferring shallow selectable folders. User labels that merely share a
  system name remain normal folders.
- The sidebar builds a parent/child tree from each folder's delimiter, indents children, and
  offers collapse/expand. Full folder paths remain available as tooltips.
- Server refresh/sync now prunes cached folders absent from the authoritative LIST response
  (preserving ancestors of kept paths), so externally renamed/deleted folders no longer leave
  duplicate stale rows behind.

## Promotions delete feedback (PROMO-DELETE-01)

- The Promotions smart view now excludes the account's Trash folder. Previously a deleted promotion
  moved to Trash but was immediately listed again because the view queried every folder, which
  looked like the delete had failed.
- Selections are grouped by source folder before moving. If every selected promotion is already in
  Trash, the view makes no move call and says so, directing the user to **Empty Trash** for
  permanent deletion. Partial selections report how many were already in the destination.
- `mail:list`/`countMessages` accept an optional `excludeFolderPath` so the exclusion is applied in
  SQLite and the Promotions total stays accurate.

## Subscription lifecycle and unsubscribe wiring (SUBS-DELETE-01)

- Subscription aggregation counts only mail outside Trash. Moving/deleting every message from a
  sender into Trash therefore removes that sender from the Subscriptions view; if some mail
  remains, the row stays with the reduced count. Permanent deletion already had this effect.
- Successful unsubscribe keeps the row and its “Unsubscribed <date>” badge by default so history
  remains visible. “Show unsubscribed” can hide those rows; the unchecked state also reports how
  many are hidden.
- The action now follows the RFC 2369/8058 preference order: one-click POST, then mailto, then a
  plain browser link. Previously a row offering both mailto and HTTPS chose the browser first.

## Keyed lookups and receipt wiring (SUBS-KEY-02, MAIL-19)

- The Subscriptions view showed unsubscribed senders as still subscribed because the unsubscribe
  history was written as `sender:<address>` but read back with the bare address. Both sides now use
  `senderHistoryKey()` / `listHistoryKey()` from `@shared/sort/suggest`, so prefixed history keys
  have exactly one definition. An audit of the other derived-key stores (move history, tags, read
  receipts, image allowances, rules, archive dedupe) found no further mismatches.
- The same wiring audit found the Compose read-receipt checkbox never reached `mail:send`, and the
  request was dropped when a server-side draft was saved. The checkbox value now travels with the
  send call and is written as `Disposition-Notification-To` into the draft MIME, so reopening the
  draft (which re-derives receipt state from headers) keeps it.
- Delivery receipts are a separate concept from read receipts: they are requested at the SMTP
  envelope with RFC 3461 DSN (`RET=HDRS`, `NOTIFY=SUCCESS,FAILURE,DELAY`) and arrive as ordinary
  DSN messages. Nodemailer only emits the parameters when the server advertises DSN, so consumer
  Gmail/Microsoft accounts silently ignore the request. The checkbox says so instead of pretending
  success. DSN cannot be represented in a stored draft; it is reapplied only when sending.
- Toasts: info/success clear after 5 s, errors after 9 s, and toasts that carry an action now clear
  after 12 s instead of living until clicked. Only explicitly `sticky` condition toasts (sign-in
  needed) persist until resolved. Each toast records the `durationMs` it was scheduled with.

## Compose reply routing and assistant insertion (MAIL-07, COMPOSE-01)

- **Reply routing:** replies use the message's `Reply-To` header when present and fall back to
  `From`. Reply-all applies the same precedence, then adds the original To/Cc recipients and
  excludes the mailbox's own address. Replying to your own Sent copy targets the original
  recipients instead of yourself. Forward subject detection accepts `Fwd:` and `Fw:`.
- **Assistant insertion:** clicking **Insert** on a suggested reply with no compose window open
  now opens a real reply, prefilled with the recipient, `Re:` subject, `In-Reply-To`,
  `References` and quoted original. The generated text is inserted above the quote; when a reply
  is already open the same ordering applies instead of appending below the quoted mail. Other
  assistant output still inserts into a new message.
- **Account ownership:** replies and forwards opened from a cross-account search result use the
  account that owns the message, so the From line, draft save and send path cannot drift to the
  currently selected account. Assistant actions use the same detail owner; previously
  `runLlm` sent the selected account and returned “Message not found” for cross-account results.
- **Draft editing:** server drafts restore `In-Reply-To` and `References` from their stored headers,
  and the compose title shows Reply when the draft is a reply. Local drafts with only recipients
  and a subject (empty body) are restored instead of being discarded.

## Build footprint (BUILD-OPT-01)

- `cheerio` is externalized in the ESM main bundle instead of being bundled. Main dropped from
  about 2.34 MB to about 393 KB and the main build from 399 to 71 transformed modules. The packaged
  app still resolves it from `node_modules` (verified by the packaged smoke test).
- The renderer no longer imports zod through `@shared/settings`; the trusted main process validates
  settings with zod, while the renderer merges them with `mergeClientSettings` from the
  zod-free `@shared/settings-defaults`. Renderer dropped from about 1.36 MB to about 976 KB and the
  Rollup zod annotation warnings disappeared.
- `buildViewerDocument` moved to `@shared/html/viewer`, so the renderer no longer pulls in the
  cheerio-based sanitizer just to build the sandboxed message document.
- `npm run electron:build` is now an alias for `npm run package` instead of duplicating the same
  build → NSIS → packaging-check command.
- The remaining zod Rollup warnings seen earlier came from zod being bundled into the renderer;
  they are no longer emitted. Warnings about zod's own source comments during a build are harmless
  if they reappear after a dependency upgrade.

## In-app Help (UX-09)

- `manual.md` is the single source for user documentation. `scripts/build-help.mjs` converts it to a
  static local HTML page at `out/help/index.html` during `npm run build` (and before `npm run dev`),
  so the Help window cannot drift from the committed manual by forgetting a copy step.
- A dedicated `BrowserWindow` loads the generated file with no preload, Node access or scripts. It
  has a contents sidebar, follows the system light/dark preference, and is single-instance: F1 or
  the Help menu focuses the existing window instead of opening duplicates.
- External links from Help use the same host confirmation as message links. Relative links to
  repository-only developer docs are rendered as text because those files are not user content.
- `electron-builder.yml` ships `manual.md`; the packaging guard additionally requires both
  `manual.md` and `out/help/index.html` in the asar, so a release cannot silently omit Help.

## Automatic rule offers (SORT-14)

- An offer is emitted only for manual `learn` moves: three moves of the same sender into the same
  folder. Junk/Trash destinations never offer, and an existing sender or domain rule for that
  destination suppresses the offer.
- Emitted once per sender/folder per session; the renderer additionally remembers dismissals in
  `localStorage`, so declining is durable. Accepting calls `rules:create` and resolves the toast —
  no new mutation path is introduced.

## Junk, signatures, rules and subscription actions (SORT-06/11/14/15, MAIL-07/20)

- **Junk workflow:** “Report junk” moves to the special-use Junk folder (by-name fallback), then
  adds `$Junk` and removes `$NotJunk` on the destination UIDs when the provider reports keyword
  support. “Not junk” does the reverse and moves to Inbox. Keyword failures are logged and never
  fail the move. The Junk folder hides its unread badge and offers a confirmed **Empty Junk**.
- **Compose signatures:** signatures are plain-text templates stored in settings. A default
  template can be applied automatically; Compose can switch templates or choose none. Switching
  removes only the exact previous trailing signature block, so normal body text is preserved.
  Plain-text compose with MIME attachments is the supported path; rich text is deferred.
- **Rules:** the existing create/enable/delete API now has `rules:update`; the Settings list edits
  match type, value and destination in place with the same validation and duplicate checks as
  creation.
- **Unsubscribe follow-up:** a sender is flagged only when the unsubscribe request is old enough
  (`unsubFollowUpDays`, default 14) *and* new mail arrived after that request. This prevents both
  immediate nagging and permanent false positives. The row offers **Report junk**.
- **Subscription row actions:** Move, Archive and Delete operate on all cached messages from that
  sender (excluding Trash), grouped by source folder. Moves are undoable through the existing
  multi-move undo path.

## Background new-mail alerts (UX-08)

- **Detection:** new mail is recognised only on incremental INBOX syncs (IDLE, the 5-minute poll or
  a manual sync). The planner's forward fetch ranges are the source, so the initial bounded sync,
  UIDVALIDITY resets and older-mail backfill never announce a whole mailbox. Read-on-arrival mail
  is cached but not announced. Rows already cached under another folder (local moves, undo, Not
  junk, outbox replay) are filtered by Message-ID; full syncs also fetch INBOX first so Gmail's All
  Mail label cannot swallow the arrival.
- **Badge:** while the window is minimised or unfocused, the main process accumulates a count and
  renders a taskbar overlay icon from a dependency-free PNG generator (white rim, red disc, white
  3×5 digits, `99+` above 99). The taskbar flashes on Windows. Focus/restore clears the overlay and
  restores the title. No tray icon or native notification is added, keeping the feature local and
  unobtrusive.
- **Sound:** the renderer lazily creates one WebAudio context and plays a short two-note sine chime.
  Audio is opt-in (default off), only fires when the window was in the background, and has a
  **Test sound** button. No audio files ship with the app and no network request is made.

## Per-account new-mail badges (UX-10)

The sidebar account list reuses the existing `mail:new-arrival` event rather than deriving a
"new" state from folder unread totals:

- `NewMailNotice.count` is added to a per-account renderer counter.
- The counter uses the shared `badgeLabel()` helper so the sidebar and taskbar both cap at `99+`.
- A focused account already showing its Inbox is not badged; the message is visible and the folder
  unread count still updates. Background arrivals always count, even for the active account.
- Selecting an account or its Inbox clears that account's counter.
- Counters are renderer-session state; they are not persisted or incremented during initial,
  backfill or UIDVALIDITY-reset syncs because those paths do not emit `mail:new-arrival`.

## Verification closures (2026-11-19)

- **SEC-04** is now automated: an Electron E2E checks camera/microphone permission state, geolocation
  denial and notification denial. SmartScreen wording remains an installer-environment check
  (`UV-SEC-02`).
- **LLM-07** was exercised against a real local model (LM Studio native endpoint,
  `google/gemma-4-e4b`) with four adversarial emails. The test is opt-in via
  `SIMPLEMAIL_REAL_LLM_MODEL` so CI remains deterministic. The model produced valid summaries,
  replies and categories without following the injected canary or claiming a side effect. The
  client still exposes no tools.
- **PST-04 linked archives** already had a move/restart/relocate integration test with the real
  filesystem; that closes `UV-PST-03`. Outlook-held locks are covered by the real-file `UV-PST-02`
  manual run.

## Clipboard write permission (2026-11-20)

The security handlers originally denied every permission. That broke **Copy all** in the message
headers because `navigator.clipboard.writeText()` requests `clipboard-sanitized-write`. The handler
now allows exactly that permission; camera, microphone, geolocation, notifications and every other
permission remain denied. The viewer remains script-free, so email content cannot trigger clipboard
writes. Component coverage asserts the copied header text and the permission E2E asserts clipboard
write succeeds while the other permissions stay denied.

## PST parser memory fix (2026-11-20)

A real 1.6 GB Unicode PST tripped the 768 MB worker limit. The adapter was retaining every
folder's message objects (`byUid` plus each folder's `items`) and pst-extractor's per-folder email
tables. The reader now:

- scans folders one message at a time and stores only a lightweight UID -> folder/position index;
- clears each folder's `emailsTable`, `fallbackEmailsTable`, `subFoldersTable` and the global
  descriptor-tree cache after use;
- lists messages by cursor page (50 for import, up to the UI page size), retaining only that page's
  nodes; opening a message outside the page re-reads the containing page;
- runs the worker with `--expose-gc` and collects between folders/pages.

Result: the same archive scans and imports a 6,205-message folder with 0 failures and 0 duplicates,
peaking around 230 MB instead of exceeding 768 MB. The worker still has the existing 512 MB V8 heap
and 768 MB working-set guard.

## Packaging preflight for Windows DLL locks (2026-11-20)

Electron-builder can fail with `EPERM: operation not permitted, unlink
release/win-unpacked/dxcompiler.dll` when the packaged app from that folder is still running.
`npm run package` / `package:dir` now run `scripts/prepare-package.mjs` first:

- `tasklist` refuses the build with an actionable message if any `SimpleMail.exe` is running;
- otherwise it removes `release/win-unpacked` before electron-builder starts.

The guard was verified both ways: it blocked packaging while the release app was open, and it
allowed a clean rebuild after the app was closed.

## PST folder candidates and mail classes (2026-11-20)

The old scan counted only `IPM.Note*` as mail and the dialog selected only folders with
`mailCount > 0`. That hid mail folders whose contents were meeting requests, legacy
`IPM.Microsoft Mail.Note`/`IPM.Mail` messages, or whose stored `PR_CONTENT_COUNT` was stale. It also
selected Trash and Sync Issues by default.

Now:

- `isMailMessageClass` includes `IPM.Note*`, `IPM.Microsoft Mail.Note*`, `IPM.Mail*` and
  `IPM.Schedule.Meeting*`; `REPORT.*` NDR/receipt items remain unsupported.
- Folder container classes classify mail (`IPF.Note`, `IPF.Imap`, empty/legacy) versus
  calendar/contact/task/configuration containers. Non-mail folders are listed but disabled.
- Trash/Deleted Items and Sync Issues/Conflicts/Local/Server Failures are offered but unticked by
  default; users can select them.
- Folder iteration uses the real email-table row count, advances past placeholder rows, and records
  source row positions for paging. This prevents a stale `PR_CONTENT_COUNT` or a null row from
  making a healthy Inbox appear empty.
- If no folder named `Inbox` exists, the dialog says so instead of implying the importer hid it.

Real checks: `sales@thepcguys.pst` imported 854 messages across 11 folders with Inbox 695, 0
duplicates and 0 failures; `archive2.pst` contains no Inbox and shows only Sent/Sent Items.

## Reply quotes for HTML-only mail (2026-11-20)

`MessageDetail.text` was only populated for messages whose server supplied a text/plain part.
HTML-only messages therefore had no reply quote body, and the reply ended with the `On … wrote:`
header plus a lone `>`. Main-process details now expose a plain-text rendering of the sanitized
HTML when `text` is absent, and reply composition independently falls back through
`text → sanitized HTML → snippet` via `buildReplyQuote`.

The converter (`htmlToPlainText`) drops style/script/head content, keeps line breaks from
`<br>`/block/list elements, decodes entities and collapses blank lines. The demo welcome message
is HTML-only; the Electron E2E replies to it and asserts the quoted body is present.

## Archive cleanup visibility (2026-11-20)

Removing an imported archive already deleted its DB, WAL/SHM files and blob directory, but the
`unlink`/`rm` errors were swallowed. That could leave stale files after a Windows handle race with
no diagnostic. Cleanup failures are now logged as `archive cleanup failed` with the archive ID,
path and reason; `ENOENT` remains silent because missing files are expected after a prior removal.
The integration test creates WAL/SHM and blob fixtures and asserts every path is gone, plus a
failure-path test that a stale directory produces the warning.

## PST format scope (2026-11-20)

All real PST sources in use are Unicode. ANSI parsing remains supported by pst-extractor and the
format mapping, but it is not a routine verification target. When a scan reports ANSI, the import
dialog shows an amber warning to check counts/attachments before removing the original; the file
stays importable rather than being blocked.

## PST cancellation and archive inline images (2026-11-20)

Cancel now closes the active reader. If a worker request is pending, the worker is killed and its
pending promise is rejected immediately instead of waiting for the normal 300 s request timeout;
the import loop translates that rejection into `pst:cancelled`, so the UI clears "Importing…" and
returns to the folder selector. Summaries no longer read attachment bytes, which also removes the
25–31 MB video page as a cancellation blind spot.

Imported archive HTML can still contain `simplemail-img://cid/...` from older imports or PSTs that
omit attachment `contentId`. Opening an archived message now resolves those references from the
archive's content-addressed blobs (filename fallback) and emits data URLs before sanitization.
