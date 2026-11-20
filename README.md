# SimpleMail

A calm, local-first Windows desktop email client for Google, Microsoft and standard
IMAP/SMTP accounts.
Built with Electron, React, TypeScript and SQLite. Mail is read over IMAP, sent over SMTP,
and rendered in a hardened, script-free viewer.

The full product/build specification is in [`docs/SimpleMail-build-spec.md`](docs/SimpleMail-build-spec.md).
The user manual is in [`manual.md`](manual.md) and opens in the app from **Help → SimpleMail Help**
(or F1).
Decisions and known limitations are recorded in [`docs/DECISIONS.md`](docs/DECISIONS.md).
Per-requirement evidence is in [`docs/EVIDENCE.md`](docs/EVIDENCE.md).

## What works

- Google / Microsoft OAuth2 (PKCE, loopback redirect) with encrypted token storage (`safeStorage`/DPAPI).
- IMAP sync (UIDVALIDITY, UIDNEXT, CONDSTORE-aware planning), folder special-use mapping, IDLE refresh,
  a 5-minute INBOX fallback poll for all accounts, and bounded IDLE reconnect/backoff.
- Reading pane with a sandboxed, CSP-locked iframe, blocked remote images, suspicious-sender checks.
- Local FTS5 search with `from:`, `to:`, `subject:`, `has:attachment`, `is:unread`, `is:subscription`,
  `is:promo`, `before:`, `after:`, `in:archive`, `list:`; scope selector for this account,
  this archive, all archives, or everything.
- Compose / reply / reply-all / forward, To/Cc/Bcc recipients, selectable plain-text signature templates, attachments, local draft autosave, SMTP OAuth2 or password sending.
- Read/unread and star toggles for one message or a batch, Mark all read, and Undo for archive/delete moves.
- Add Google/Microsoft by OAuth, including multiple mailboxes from the same provider (personal, work, subscriptions), or any standard IMAP/SMTP mailbox with a password/app password over SSL/TLS or STARTTLS; both servers are checked before the account is saved.
- Adding a Google/Microsoft account opens a credential form for that provider's shared OAuth client ID and secret before the browser sign-in, then shows live progress through approval, token exchange and the first folder sync; the provider account chooser is forced for each add/re-auth, and re-selecting an already-connected mailbox refreshes it instead of creating a duplicate.
- Server-side drafts with debounced autosync (save/edit/delete after send), forward with document attachments, recent-recipient autocomplete.
- Confirmed sender/domain rules in Settings with inline edit, pause/delete and explicit move confirmation.
- Quick list filters (unread/starred/attachments) and sorting (newest/oldest/sender/subject) for accounts and imported archives, optional conversation threads with inline expand/collapse, cross-folder members and whole-thread batch actions, and recent move folders.
- Promotion tagging and a Promotions smart view grouped by sender, with cross-folder bulk move, archive, delete and read toggles.
- Compose drafts are scoped to their account; switching accounts closes compose and never reuses another account’s reply context.
- Offline queue inspector with retry, retry-all, conflict messages and cancel.
- Folder trees and up to 24 message windows (target + filter + sort) are cached in the renderer;
  revisiting a folder or account paints the last window immediately while SQLite refreshes it.
  Repeat full syncs are coalesced, while **Sync now** always forces a refresh.
- Safe provider styling: colour/background declarations from email `<style>` blocks are filtered and
  inlined, low-contrast text is corrected, and truncated sender addresses show a full-address tooltip.
- Document attachments separated from inline styling images (logos/backgrounds collapse behind a toggle).
- Selection mode (Select button or Ctrl/Shift-click) reveals checkboxes; batch actions for move, archive, delete, junk/not-junk and a read/unread toggle appear once two or more messages are selected (in the reading pane only). The reading pane also has a single-message read/unread toggle. Checking a row does not open or mark it read. Move can create a new folder and move into it.
- Create, rename and delete folders/labels (system folders protected); local tags are separate from folders/labels.
- Junk workflow sets/clears `$Junk`/`$NotJunk` keywords when supported, offers **Not junk**, hides the Junk unread badge, and has a confirmed **Empty Junk** action. Empty Trash permanently deletes the Trash mailbox after confirmation.
- Smart move picker with local suggestions and reasons, undoable moves.
- Local classification (receipts, lists, promotions, alerts), subscriptions view with per-sender move/archive/delete, unsubscribe, and a grace-period follow-up when a sender keeps mailing.
- Read-only Outlook PST attach and import (own `archive.db`, resumable, cancellable, deduplicated).
- Optional assistant (summarize, suggest reply, classify, draft) supporting LM Studio’s native API and OpenAI-compatible endpoints, off by default.
- Background new-mail alerts while minimised or unfocused: a taskbar icon counter badge and flash, plus an optional generated WebAudio chime. Both are configured in Settings; returning to SimpleMail clears the badge. Each configured account also shows a red new-mail count in the sidebar, cleared by opening that account (or its Inbox).
- In-app user manual generated from `manual.md`, opened with F1, the sidebar Help button, the Help menu or About. External help links open through the normal browser confirmation.

## Quick start (development)

```powershell
npm ci
npm run dev
```

The app ships with **no OAuth client IDs**. The Add Google/Microsoft account form collects them
(or edit them in Settings → Accounts; see [`docs/provider-setup.md`](docs/provider-setup.md)). To exercise the whole UI without
credentials, launch demo mode:

```powershell
$env:SIMPLEMAIL_DEMO='1'; npm run dev
```

Demo mode starts local mock IMAP/SMTP servers in-process with seeded fixtures. It never
contacts the network.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Electron + Vite dev server (regenerates the in-app Help) |
| `npm run build` | Build main, preload, renderer and Help into `out/` |
| `npm run build:help` | Regenerate `out/help/index.html` from `manual.md` |
| `npm run verify` | lint → typecheck → unit+coverage → integration → build → E2E |
| `npm run test:unit` | Vitest unit and component tests |
| `npm run test:coverage` | Unit tests with coverage gates |
| `npm run test:integration` | Protocol-level integration tests (mock IMAP/SMTP/OAuth/LLM) |
| `npm run test:e2e` | Playwright Electron journeys (demo account) |
| `npm run perf` | Measured performance fixtures |
| `npm run check:package` | Assert every runtime dependency is inside the built asar |
| `npm run package` | NSIS installer into `release/` |
| `npm run electron:build` | Alias for `package`; uses `build/icon.ico` |

`package` and `package:dir` run a preflight that refuses to build while any `SimpleMail.exe` is
running, then removes `release/win-unpacked` before electron-builder starts. This avoids Windows
`EPERM: unlink ... dxcompiler.dll` when a packaged app is still loading DLLs from that folder.

## Profile and logs

User data lives in `%APPDATA%\simplemail` (override with `SIMPLEMAIL_PROFILE`). Logs:
`%APPDATA%\simplemail\logs\main.log`; imported archives: `%APPDATA%\simplemail\archives\`.

## Test profile

Every test run uses an isolated profile via `SIMPLEMAIL_PROFILE`. The E2E suite and demo mode
use only generated fixtures — never real accounts, real mail, real PST files, or real LLM calls.

## Security posture

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, narrow contextBridge API.
- Every IPC payload is zod-validated and the sender frame must be the app origin.
- Message HTML goes through one pipeline (`cheerio` allowlists → safe CSS hoisting → DOMPurify) and is injected into
  a sandboxed iframe (`sandbox="allow-popups"`, no scripts, no same-origin) with a strict CSP.
- Remote images are blocked by default and fetched only through `simplemail-img:` with the
  SSRF guard (HTTPS, public addresses only, no cookies/referrer, size and time limits).
- OAuth tokens, mailbox passwords, and OAuth client secrets use Windows DPAPI via Electron
  `safeStorage`; if unavailable, they stay in memory for the session.
- The message cache and imported archives are **not encrypted at rest** — disclosed in the UI.

## Known gaps

See `docs/EVIDENCE.md` for every requirement ID. Deferred by decision: rich-text/HTML
compose (plain text with signatures is the supported path), attached-PST search indexing,
PST upload to IMAP, and `mailto:` app registration. Context-menu moves remain a gap;
drag-and-drop is intentionally out of scope. In-app updates were removed: deploy a new
package manually. Real-provider, real-PST, and CI-runner behavior is marked
`unverified-environment`. Delivery receipts require a server that advertises SMTP DSN;
Gmail and Microsoft consumer mailboxes do not, so the checkbox is a no-op there.
