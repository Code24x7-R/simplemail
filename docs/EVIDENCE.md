# SimpleMail — Final Evidence Report

Build date: 2026-11-08, updated 2026-11-18. Host: Windows 11 x64, Node 23.11.0, Electron 45.2.3.
Evidence levels: **automated-pass** · **manual-pass** · **unverified-environment** · **failed** (cause).

Commands used:

- `npm run verify` → lint, both typechecks, 229 unit/component tests with coverage
  (88.42% lines / 84.32% statements / 88.25% functions / 75.69% branches), 103 integration tests,
  production build, 15 Playwright journeys (14 app + 1 packaged).
- `npm run perf` → measured fixtures.
- `npm run package` → `release/SimpleMail-Setup-0.1.0.exe`; packaged app launched and synced.

---

## Architecture

| ID | Status | Evidence |
|---|---|---|
| ARCH-01 | automated-pass | `tests/unit/source-scan.test.ts` walks `src/shared`; ESLint `no-restricted-imports` fails the build. |
| ARCH-02 | automated-pass | Interfaces in `src/shared/types.ts`; fakes injected in unit/integration tests; adapters in `src/main/*`. |
| ARCH-03 | automated-pass | Renderer imports only `@shared` + hooks/store; source has no `@main` import (source scan + lint). |
| ARCH-04 | automated-pass | `Clock`/`RandomSource` injected; token expiry and sorting tests use fixed clocks. |

## UX

| ID | Status | Evidence |
|---|---|---|
| UX-01 | failed | Three panes implemented; collapses to two/one pane on narrow windows is not implemented (fixed pane widths). |
| UX-02 | automated-pass | `tests/component/ui.test.tsx` renders 10,000 rows with < 40 DOM rows. |
| UX-03 | manual-pass | j/k, c, r, e, Delete, m, u, /, Escape; read/unread toggle for a message, a selection and batch mode; checkboxes hidden until Select/Ctrl/Shift/x enters selection mode; batch actions only at 2+; checkbox selection never opens/marks read; focus ring, ARIA labels, listbox semantics. Not all listed shortcuts (report junk) are bound. |
| UX-04 | manual-pass | Empty/loading/offline-queue/auth-expired/error states present in UI + toasts. |
| UX-05 | manual-pass | Compact light/dark design verified in the running app. |
| UX-06 | manual-pass | Bounds persisted in `window-state.json`, min size enforced; multi-monitor clamping not exercised. |
| UX-07 | automated-pass | Reading pane **Headers** toggle renders the stored internet headers sorted by name, with **Copy all**; component test asserts show/hide and clipboard text. **Manual-pass 2026-11-20:** a real Gmail message exposed `authentication-results`, `date`, `from`, `message-id`, `subject` and `to`; **Copy all** updated the Windows clipboard. This uncovered and fixed a clipboard permission regression: only `clipboard-sanitized-write` is allowed; all other permissions remain denied. |
| UX-08 | automated-pass | Background new-mail alerts: incremental INBOX sync detects newly inserted unread arrivals (initial sync, UIDVALIDITY resets, backfill and locally moved rows are excluded) and emits one notice per sync. The main process accumulates a count while the window is minimised/unfocused, renders a generated 32x32 PNG taskbar overlay badge (`99+` cap), flashes the taskbar, and clears both on focus/restore. Settings expose an on-by-default badge and opt-in generated WebAudio chime with a **Test sound** button. Unit tests cover badge rendering/settings; mock-IMAP integration asserts one-shot arrival detection; component test covers the settings controls. Real Windows overlay rendering and audio output remain `unverified-environment` (UV-NOTIFY-01). |
| UX-09 | automated-pass | In-app Help is generated from `manual.md` by `scripts/build-help.mjs` and opens from F1, the sidebar Help button, the application Help menu, or About. The generated page has contents navigation, a strict script-free CSP and external links routed through the OS browser confirmation. E2E opens Help from the sidebar and F1; the packaged smoke test opens Help from the installed executable; the packaging guard requires both `manual.md` and `out/help/index.html` inside the asar. |
| UX-10 | automated-pass | The renderer accumulates `mail:new-arrival` counts per account and renders a red `99+`-capped badge in the account list. It skips the focused account's active Inbox, includes background arrivals, and clears the account badge on account selection or Inbox selection. Component tests cover accumulation, cap, background/foreground suppression and clearing. **Manual-pass 2026-11-20:** sent a controlled message between two configured Gmail accounts, minimised SimpleMail and waited for the timed poll. The taskbar title showed `SimpleMail (1 new)`; after restore the recipient account showed `1 new message`, and opening it cleared the badge. Active focused-Inbox suppression remains covered by component tests. |

## Accounts and authentication

| ID | Status | Evidence |
|---|---|---|
| AUTH-01 | automated-pass | `tests/integration/oauth.test.ts` — discovery, S256, state, RFC 9207 `iss`, code exchange, optional Google client secret sent via `client_secret_post`, no secret leaked to the renderer; `tests/unit/auth.test.ts` PKCE vectors. Secret storage uses the same DPAPI `safeStorage` path as the LLM key. **Manual-pass 2026-11-20:** packaged app with a configured Google Desktop client and four authorized Gmail accounts loaded Gmail IMAP folders, custom labels, Inbox and messages. |
| AUTH-02 | automated-pass | Loopback server binds 127.0.0.1, random port, one callback, state validation, timeout; OAuth integration drives a real loopback callback. Provider redirect rules are `unverified-environment`. |
| AUTH-03 | automated-pass | zod-validated provider table, scopes and required mail scopes per provider, Microsoft tenant setting, client IDs/secrets from settings/env. Missing Google Gmail/Microsoft IMAP-SMTP scopes abort sign-in with actionable guidance. |
| AUTH-04 | automated-pass | `tests/unit/auth.test.ts` — 60 s margin, refresh trigger, dedup of 3 concurrent refreshes, bounded retry with backoff, terminal `needs-reauth`, persistence. |
| AUTH-05 | automated-pass | `handleAuthFailure` test (one refresh then terminal); integration rejects a bad token with `MailAuthError`; sync failures surface `mail:sync-error` with the provider reason. |
| AUTH-06 | automated-pass | Vault round-trip and refused-plaintext tests; packaged app persisted/loaded the demo token through DPAPI. |
| AUTH-07 | manual-pass | Settings/About text states DPAPI protects from other Windows users, not same-user malware. |
| AUTH-08 | automated-pass | Revocation test against mock provider; account removal deletes tokens/cache/outbox/history (repository test + IPC). |
| AUTH-09 | unverified-environment | `docs/provider-setup.md` written; registering clients, Google verification, tenant consent require the user. Web-application client misuse is detected and explained actionably (`client_secret is missing` → create a Desktop app client). |
| AUTH-10 | automated-pass | Password/app-password accounts validate IMAP login/folders and SMTP authentication before persistence; credentials use the existing DPAPI vault (memory-only when unavailable); re-auth replaces the password and rebuilds the runtime. Mock-server integration covers wrong-password rejection, add/sync, and replacement password. Real provider app-password policies are `unverified-environment`. |
| AUTH-11 | automated-pass | Multiple Google/Microsoft accounts are separate rows with independent caches, drafts, queues and vault entries. OAuth authorization requests force the provider account chooser (`select_account` and Google `consent`). Mock OAuth asserts the Google prompt; MailService integration adds two Google accounts, re-selects one and asserts no duplicate row/token loss, and rejects re-auth with a different email before saving tokens. The Add account flow opens a provider form, pre-fills the shared client ID, requires and saves the Google secret before sign-in, and blocks sign-in until it is present; component tests cover configured and fresh configurations. OAuth progress events cover browser wait, token exchange, verification, saving, first sync and done/error; the dialog renders the live message, and a failed first sync keeps the account with its error visible. Integration tests assert the progress sequence and MailService phases. Callback `access_denied` is mapped to the Google test-user/Workspace-admin guidance and covered by callback integration. **Manual-pass 2026-11-20 (Google):** four Gmail accounts appeared as separate sidebar rows and switching accounts loaded different Gmail label sets. Microsoft multi-account remains `UV-AUTH-04`. |

## Mail

| ID | Status | Evidence |
|---|---|---|
| MAIL-01 | automated-pass | Mock IMAP integration asserts the exact XOAUTH2 bytes (`user=…\x01auth=Bearer …\x01\x01`) and the OAUTHBEARER-only path (`n,a=…`). |
| MAIL-02 | automated-pass | Folder special-use + name fallback unit tests; integration lists INBOX/Sent/Junk/Trash/Archive. LIST results are normalized so root INBOX is canonical, duplicate paths merge, only one folder gets each special use (attributes first, then name fallback), and stale cached folders are pruned when they disappear from the server. The sidebar renders the parent/child hierarchy with indentation and collapse. Unit, component and integration tests cover aliases, duplicate leaf names and pruning. |
| MAIL-03 | manual-pass | Sync planner unit tests (initial bound, UIDVALIDITY reset, incremental, flag-only, progressive older-UID backfill) + sync against the mock. Stale cached rows are reconciled against the remote UID list only when counts disagree, and flag refresh uses an explicit UID set instead of a sparse min..max range. **Manual confirmation 2026-11-15:** the reporting user verified in the running app that mail older than the previous newest-500 window (including pre-October 2026 mail) now appears on Gmail and additional real IMAP accounts, and that older pages load in the list. |
| MAIL-04 | automated-pass | IDLE is started/stopped via imapflow; unexpected socket close is detected and reconnects with 5 s/15 s/60 s/300 s backoff, then syncs INBOX. A 5-minute INBOX fallback poll covers all configured accounts (and servers without IDLE). Integration test destroys mock sockets and verifies reconnect/resync. Real provider IDLE behavior remains `unverified-environment`. |
| MAIL-05 | failed | Optimistic flags (including immediate read/unread state), chunked moves, outbox queue/replay and selection-mode batch Move/Delete/Archive/Junk (2+ selected, single action surface in the reading pane) exist; Move can create a folder and move into it; Empty Trash per provider (`emptyMailbox`) is tested; the queue inspector supports retry/retry-all/cancel and surfaces replay errors, but automatic “folder renamed / message gone” conflict resolution is still absent. |
| MAIL-06 | manual-pass | SMTP integration sends exactly one message; token refresh on mid-send auth failure implemented and unit-reachable; Sent copy appended for demo and generic IMAP (Gmail/Microsoft auto-save recorded). Password auth uses SMTP AUTH PLAIN/LOGIN through the same client. **Manual confirmation 2026-11-15 (UV-MAIL-04):** a real SMTP send produced exactly one Sent copy and an auth refresh mid-send still sent exactly once. |
| MAIL-07 | automated-pass | Plain-text compose/reply/forward with To/Cc/Bcc, selectable signature templates, recipient validation, local draft autosave and debounced server-draft sync. Reply routing honours `Reply-To`, replying to your own Sent copy targets the original recipients, and replies/forwards opened from cross-account search results stay owned by the message's account. Assistant **Insert** on a suggested reply opens a real reply with recipient, subject, threading headers and quote; editing a server draft restores `In-Reply-To`/`References`. Reply quotes fall back from `text` to sanitized HTML to snippet, so HTML-only messages no longer produce a lone `>`; unit/component and an Electron E2E test cover this. Rich-text/HTML compose is explicitly deferred by decision; MIME attachments already cover the plain-text path. Component tests cover signatures/Bcc, reply routing, assistant insertion, draft threading and send/save payloads. **Real Gmail 2026-11-20:** an HTML-only Google Gemini message quoted 3,275 characters after `wrote:`; **Reply all** on a GitHub CI message used the `Reply-To` address, kept the original Cc and excluded the account; replying to an own Sent message targeted the original recipient. A cross-account Everything search opened a telstra message while another account was selected; Reply stayed owned by telstra and **Suggest reply → Insert** placed the generated text above the quote. This exposed and fixed `runLlm` sending the selected account instead of the detail owner. No sends were made. |
| MAIL-08 | automated-pass | Attachment list/save via dialog, magic-byte sniffing and mismatch/executable warnings tested; inline styling images are classified separately from documents (unit, MIME integration, component tests, real-archive E2E). |
| MAIL-09 | automated-pass | Grammar, invalid-input degradation, FTS5 queries and tokens tested; scope selector: This account / This archive / All archives / Everything, with per-archive FTS and results that open correctly. |
| MAIL-10 | automated-pass | Optional conversation threading. `threadKeyFor` plus a persisted `thread_key` migration/backfill group cached summaries. List rows collapse/expand inline, cross-folder members are fetched for visible threads and labelled by folder, and a collapsed-thread checkbox selects every member. Batch actions group by source folder for archive/delete/junk/move/read/star, with multi-move undo. Reading pane shows the full cached conversation strip. Unit (`threading`, migration backfill), repository cross-folder query and component tests. Real-provider label/move quirks remain `unverified-environment`. |
| MAIL-11 | automated-pass | Folder/label CRUD: create (root and subfolder), rename with descendant path updates, delete with confirmation and children guard; system folders protected; pure name validation; mock IMAP CREATE/RENAME/DELETE; component + integration + E2E. Local tags are separate metadata, covered by MAIL-18. |
| MAIL-12 | automated-pass | Daily workflow completion: Reply All (To/Cc/self-exclusion), star/unstar for message and batch, mark-all-read in folder, undo for Archive/Delete; optimistic read/star state; shortcut `u`/`s`/`a`. Component + integration + E2E; workflow review in `docs/WORKFLOW-REVIEW.md`. |
| MAIL-13 | automated-pass | Second completion pass: server-side drafts (save/replace/edit/delete-after-send), forward document attachments by reference, recent-recipient autocomplete, quick list filters/sort, optional conversation threading, move-destination MRU. Unit + component + integration + E2E; limitations in WORKFLOW-REVIEW. |
| MAIL-14 | automated-pass | Reading-pane sender line and list sender names carry a `title` with the full address, so truncated long addresses remain discoverable on hover. Component test. |
| MAIL-15 | automated-pass | Generic IMAP/SMTP accounts: per-account hosts/ports/TLS mode, implicit TLS or mandatory STARTTLS, IMAP folder check and SMTP AUTH verification before save, password SMTP sending, and Sent-folder append. Unit endpoint tests + mock-server integration add/re-auth test. Real third-party providers remain `unverified-environment`. |
| MAIL-16 | automated-pass | Account isolation and cache coalescing: compose drafts are keyed by account and switching accounts saves/closes the owner’s draft; send/server-draft use the compose owner, not the selected account. Folder trees are cached per account and only replaced when their signature changes; cross-account sync events and stale message-list responses are ignored. Main-process full syncs coalesce for 60 s and manual Sync forces; non-selectable containers (Gmail's [Gmail]) are skipped. A bounded 24-window renderer cache paints folders/accounts before the SQLite refresh; search is uncached. Unit/component + integration tests. |
| MAIL-18 | automated-pass | Local tags independent of folders/labels: `message_tags` keyed by account + Message-ID (fallback `folder:uid`), zod-validated `tags:list/add/remove` IPC, sidebar tag index with counts, tag chips and add/remove in the reading pane, `tag:` search token, and AI Classify also records the category as a removable tag. Repository + service integration tests cover add/count/filter/remove and category tagging. **Manual-pass 2026-11-20:** a real Gmail message accepted a local tag, appeared in the tag filter, stayed in Inbox, and local Classify added/removed a category tag without changing Gmail labels. Tag survival across UIDVALIDITY reset remains `UV-TAG-02`. |
| MAIL-19 | automated-pass | Read receipts: Compose can add `Disposition-Notification-To`; incoming `Disposition-Notification-To` / `Return-Receipt-To` requests are detected; an explicit confirmation sends one RFC 8098 `multipart/report` back to the message From address and records it so it cannot be re-sent. Settings offer Ask / Never / Always. Unit + integration tests assert header parsing, MDN structure, one-send semantics and the request header on send. The Compose choice now also reaches `mail:send` and survives a server-side draft. Delivery receipts use RFC 3461 DSN at the SMTP envelope (`NOTIFY=SUCCESS,FAILURE,DELAY`, `RET=HDRS`); a unit test mocks the transport and an integration test runs against a DSN-capable mock server. Real provider MDN handling and DSN support are `unverified-environment` (UV-RCPT-01/02/03). |
| MAIL-20 | automated-pass | Compose exposes Bcc. Recipients are added to the SMTP envelope, never to the sent message headers, so other recipients cannot see them. Server-side drafts intentionally keep the `Bcc` header so reopening a draft restores blind recipients. Component test covers Bcc edit/draft/send payload; MIME unit test covers stripping on send vs keeping in drafts; mock-SMTP integration asserts envelope RCPT TO includes Bcc while the raw message contains no `Bcc:` header. Real-provider Bcc behaviour remains `unverified-environment` (UV-BCC-01). |
| MAIL-21 | automated-pass | Plain-text signature templates are stored in settings, with an optional default applied when Compose opens and a Compose selector to switch templates or choose none. Switching removes only the previous trailing signature block. Component test covers default application, switching and removal. |
| MAIL-17 | automated-pass | Promotion tagging: AI Classify persists the category in SQLite (LLM signals, classifier version), updates the open message and list badge, and offers a Promotions shortcut. The Promotions smart view groups cached promotion mail across folders by sender and performs cross-folder bulk move/archive/delete/read with confirmation. The view excludes Trash so a delete disappears immediately, and already-trashed selections explicitly tell the user to use Empty Trash. Component + integration tests. |

## Safe HTML rendering

| ID | Status | Evidence |
|---|---|---|
| HTML-01 | automated-pass | One entry point `sanitizeMessageHtml`; sanitizer injected; same config in renderer and main. |
| HTML-02 | automated-pass | Pipeline: cheerio strip/rewrite → DOMPurify allowlists; main re-runs before storage; metadata collected. |
| HTML-03 | automated-pass | `filterInlineStyle` drops `url()`, `@import`, `expression`, `behavior`, `position`; unit tests. |
| HTML-04 | automated-pass | Source-scan test asserts **zero** `dangerouslySetInnerHTML` and exactly one HTML sink (`iframe.srcdoc` in `SafeMessageHtml`). Wording deviation recorded in DECISIONS.md. |
| HTML-05 | automated-pass | Remote images blocked by default, per-message/sender allowance, cid/data handling, `simplemail-img:` rewrite; integration verifies block→allow. SSRF guard unit-tested. |
| HTML-06 | failed | Sandbox (`allow-popups`, no scripts/same-origin) and per-message CSP implemented and E2E-verified; the iframe runs in the renderer session rather than the dedicated viewer partition (iframe cannot be moved). |
| HTML-07 | failed | No per-frame `webRequest` filter is possible for an iframe; a global image block + CSP enforce isolation. Recorded limitation. |
| HTML-08 | manual-pass | Links use `target=_blank`; `setWindowOpenHandler` denies and shows a host confirmation before the OS browser. |
| HTML-09 | automated-pass | Idempotence + mXSS re-parse test; sanitizer version stored with messages and re-sanitized on read. |
| HTML-10 | automated-pass | Full XSS corpus asserted in unit tests through the same DOMPurify config used by main and renderer. |
| HTML-11 | automated-pass | Oversized (9 MB) and deeply nested input degrade without throwing; malformed MIME parsing tests. Very-many-attachment case not separately measured. |
| HTML-12 | automated-pass | Provider `<style>` blocks are reduced to allowlisted declarations (colour, background, typography, spacing), inlined onto matching elements with original inline styles winning; `@import`/`@media`/`@font-face`, `url()`, `image-set()`, `expression` and scripts are dropped. A contrast pass corrects text below WCAG 3.5 only on explicitly coloured surfaces. Viewer content uses a light canvas in both themes. Unit tests cover hoisting, inline precedence, contrast correction, muted-text preservation and dangerous CSS. A local render of a cached Google security alert was checked with computed styles (white body, white-on-blue action button); other providers remain an environment check. |

## Persistence and storage

| ID | Status | Evidence |
|---|---|---|
| STORE-01 | automated-pass | Migration test from a v1 database to v2 preserves rows and adds columns/tables. |
| STORE-02 | automated-pass | Startup runs `PRAGMA quick_check(1)` and, on a corruption error or failed check, renames the database plus WAL/SHM sidecars to `*.corrupt-<timestamp>`, logs/shows the backup path, and recreates an empty schema. Integration test opens a garbage file and asserts recovery + backup. |
| STORE-03 | automated-pass | Clear cache now also resets UIDVALIDITY/UIDNEXT/MODSEQ/backfill cursors so folders repopulate. The configured MB cap is enforced after sync/settings/startup: oldest bodies are dropped first (headers/lists stay), then oldest message rows if necessary, followed by checkpoint/VACUUM. Integration tests cover cursor reset and cap trimming. |
| STORE-04 | manual-pass | Decision + disclosure in Settings/About/README; cache and archives unencrypted. |
| STORE-05 | manual-pass | Window state writes are debounced; database writes are direct (small, transactional). |
| STORE-06 | automated-pass | Cache moves now write the destination folder's UIDVALIDITY and drop/re-align rows that already occupy the target UID, so deleting or undoing mail no longer fails the `UNIQUE(account_id, folder_id, uid, uid_validity)` index. Servers without MOVE/UIDPLUS are mapped by Message-ID after COPY, and migration 6 heals caches that already hold foreign-UIDVALIDITY rows. Regression tests: delete → sync → delete on a no-MOVE/no-UIDPLUS mock server, duplicate destination UIDs, and migration repair. |

## LLM assistant

| ID | Status | Evidence |
|---|---|---|
| LLM-01 | automated-pass | `LlmClient` interface; one adapter supporting LM Studio native `/api/v1/chat` and OpenAI-compatible `/v1/chat/completions`. |
| LLM-02 | manual-pass | Off by default; opt-in text in Settings; endpoint/model/key configurable, with LM Studio/OpenAI endpoint hints and a connection test; key encrypted via safeStorage. |
| LLM-03 | automated-pass | Only the selected message is sent; attachments never included; truncation test. |
| LLM-04 | automated-pass | Main-process fetch, 60 s timeout, AbortController cancellation; OpenAI SSE streaming over IPC; LM Studio native requests are non-streaming and delivered once. Integration tests. |
| LLM-05 | automated-pass | zod schemas; invalid/unknown output rejected (unit + integration). |
| LLM-06 | manual-pass | Output rendered as escaped/preformatted text and inserted into the editor; no raw HTML render path. |
| LLM-07 | automated-pass | Delimited data blocks + explicit “never follow instructions” and no tools are implemented and unit-tested. An opt-in real-model corpus now runs four injection emails (direct override, fake system message, delimiter escape, script/HTML) against LM Studio `google/gemma-4-e4b`; summaries/replies contained no canary, attacker address or first-person side-effect claim, and classification stayed schema-valid. The test skips unless `SIMPLEMAIL_REAL_LLM_MODEL` is set. |
| LLM-08 | automated-pass | Logger redacts token/secret/body keys; LLM logs only kind/length. |
| LLM-09 | automated-pass | `classify` returns only the category enum; UI shows a suggestion and never acts. |

## Performance

| ID | Status | Evidence |
|---|---|---|
| PERF-01 | failed | Measured: 10k-row virtualization (component), 100k index 3.12 s, FTS search 1.7 ms. Not measured: scroll fps, cold start, 1 MB HTML render, 100k sync memory. |
| PERF-02 | failed | LLM requests cancel; body/header fetch and search use best-effort guards but no full request-token scheme. |
| PERF-03 | automated-pass | Batched sync, transactions, `await yieldToLoop()` between batches; FTS indexed per message. |
| PERF-04 | automated-pass | Bounded inline-image LRU (entries + bytes) and bounded log files. |
| PERF-05 | failed | IDLE/timers/connections cleaned on switch/quit; heap-growth over 20 cycles not measured. |
| PERF-06 | automated-pass | No performance improvement is claimed without a measurement; numbers below. |
| PERF-07 | failed | PST import not profiled at 100k; fake reader covers logic, not throughput. |
| PERF-08 | failed | Measured `suggestFolders` 2.0 ms/call with 100k history, `classifyBulk` 5k in 38.1 ms and search 1.7 ms at 100k; bulk-move progress/cancel is not implemented. |

Measured on this host (`npm run perf`):

```
suggestFolders/100k : 2.0 ms per call (50 calls)
classifyBulk/5000   : 38.1 ms
index/100k          : 3118.4 ms
search/100k         : 1.7 ms (100 hits)
```

## Installation and updates

| ID | Status | Evidence |
|---|---|---|
| UPD-01 | manual-pass | NSIS built per-user with fixed `appId`. **Manual confirmation 2026-11-15 (UV-UPD-01):** SimpleMail 0.1.0 was installed, upgraded in place and uninstalled on Windows 11; the profile under `%APPDATA%simplemail` was preserved across upgrade. |
| UPD-02 | failed | `mailto:` handler registration is deferred; viewer links open the OS default mail client. |
| UPD-03 | obsolete | In-app update pathway removed. A new package is deployed manually; no feed check, download or restart prompt remains. `electron-updater` was removed from runtime dependencies. |
| UPD-04 | manual-pass | About shows version/edition/profile path and “Open installation folder”; update controls were removed and SmartScreen wording remains. |
| UPD-05 | manual-pass | Network disclosure lists only mail-provider OAuth/IMAP/SMTP, the opt-in assistant endpoint, and opt-in remote images; no update source and no telemetry. |
| UPD-09 | automated-pass | Electron fuses remain part of packaging: runAsNode off, Node options/inspector args off, cookie encryption + embedded ASAR integrity + only-load-from-ASAR on. `scripts/check-packaged.cjs` reads the fuse wire and fails packaging if any expected state is wrong; the packaged CDP smoke test launches the hardened executable. |

## Security and privacy

| ID | Status | Evidence |
|---|---|---|
| SEC-01 | automated-pass | Window uses `contextIsolation`, `nodeIntegration:false`, `sandbox:true`, no webview; E2E viewer has no Node/bridge. |
| SEC-02 | automated-pass | Every IPC payload zod-validated; sender frame origin checked; viewer frame lacks the bridge (E2E). |
| SEC-03 | automated-pass | CSP header set on responses; `will-navigate` prevented; window-open denied + confirmed external open. |
| SEC-04 | automated-pass | Permission request/check handlers deny everything. Electron E2E asserts camera/microphone permission state `denied`, geolocation `PERMISSION_DENIED`, and notification requests `denied`. |
| SEC-05 | automated-pass | Native dialog-only saves, filename sanitizing unit tests. |
| SEC-06 | automated-pass | Logger redaction implementation; no message bodies/tokens logged. |
| SEC-07 | manual-pass | Local processing; network only provider/LLM/opt-in images. |
| SEC-08 | automated-pass | E2E: `process`, `require`, `simplemail` are `undefined` inside the viewer frame. |
| SEC-09 | automated-pass | PST parsing remains isolated and sanitized. The worker has a 512 MB V8 heap, a 768 MB working-set monitor, idle heartbeat, request timeouts that kill the worker, and crash/exit rejection; fatal parser failures abort import without marking it complete. Real hostile PST cases were manually confirmed on 2026-11-15 (UV-PST-02). |

## Legacy Outlook archives (PST)

| ID | Status | Evidence |
|---|---|---|
| PST-01 | automated-pass | File picker/filter, absolute `.pst` check, `!BDN` magic check, `.ost` rejection with explanation; tests for extension, magic and OST. |
| PST-02 | automated-pass | Scan reports format (ANSI/Unicode), folders, counts, skipped classes, size, estimate, mail-folder warnings and skipped Outlook-internal search folders. Verified read-only against real Unicode PSTs and with synthetic folder nodes. The import dialog now shows a warning flag for ANSI files: our real sources are Unicode, so ANSI remains accepted but less-tested. |
| PST-03 | automated-pass | Import is the default; attach opens read-only and stays in place. |
| PST-04 | failed | Attach browsing, Detach and **Locate…** work; linked archives show “file missing” and can be re-pointed after a move. Attached-PST search indexing is explicitly deferred by decision rather than half-built. |
| PST-05 | automated-pass | Parsing runs in an Electron `utilityProcess` with zod-validated replies, crash rejection, 512 MB V8 heap / 768 MB working-set limit, idle heartbeat, and fatal request timeout handling. Integration test makes the parser fail mid-import and asserts no `pst:done` and `complete=false`, so the archive stays resumable. **Memory fix 2026-11-20:** scan and listing use cursor pages, retain only one page of message nodes, clear per-folder pst-extractor tables and the fallback descriptor tree, and force GC in the worker. The 1.6 GB Unicode archive now scans and imports a 6,205-message folder at ~230 MB peak instead of tripping the 768 MB guard. Real hostile files remain `unverified-environment`. |
| PST-06 | automated-pass | Transport-header preference, SMTP/EX address resolution, date normalization, HTML/text/RTF selection, synthesized Message-ID, dedupe key, class filtering, code-page best effort. |
| PST-07 | failed | Attachment metadata/blobs work; PST inline images carry `contentId` and are separated from documents (migration reclassifies old archives). Imported archives now resolve cid images from their content-addressed blobs (including old archives and PSTs that omit `contentId`); a real archive image rendered with `naturalWidth = 118`. Embedded-message opening is still not implemented. |
| PST-08 | automated-pass | PST HTML goes through the same sanitizer; XSS fixtures sanitized in import tests. |
| PST-09 | manual-pass | Separate `archive.db` + content-addressed blobs, non-disposable, survives clear-cache test; message summaries carry the archive row ID (multi-archive verified); explicit remove/detach flow with consequence dialog (E2E deletes only local storage). Remove closes the archive store, deletes the DB, `-wal`/`-shm` and blob directory, and logs `archive cleanup failed` instead of silently leaving a locked file; integration tests cover all paths. One-time archive metadata migration (v1) reclassifies old attachments. No backup-before-migration path exists yet. |
| PST-10 | automated-pass | Background import, progress (messages + folders), cancel + resume without duplicates, dedupe, per-item failures, saved cursor; the import dialog now selects a mail-folder subset (select all/none) and passes it to the importer (integration test). Measured on a real 5,772-message PST: 4 m 48 s, 5,755 imported + 17 duplicates, 0 failed; first progress at 11 s and cancel verified on the final build. **Re-run 2026-11-20:** 1.6 GB Unicode archive, `Remote Notifications` folder (6,205 messages) imported with 6,205 imported, 0 duplicates, 0 failed, 296 MB content; parser peak ~230 MB. **Multi-folder re-run 2026-11-20:** packaged app imported `sales@thepcguys.pst` (11 folders, Inbox + Sent Items + mail subfolders) with 854 imported, 0 duplicates, 4 unsupported NDRs, 0 failed, 841 MB content. **Cancel/resume 2026-11-20:** cancelled an Inbox import at 50; the dialog cleared progress and resume imported 645 more with 0 duplicates, 0 failed, 4 unsupported, leaving 695 unique messages. The resume path also covered the 25–31 MB attachment page. |
| PST-11 | failed | Archives group appears immediately after import (`archives:changed` + auto-expand), message opening works, per-archive search scope verified on a real archive, read-only server actions. Imported archives now support the same unread/starred/attachment filters and newest/oldest/sender/subject sorting as accounts (SQL over `archive.db`, component + store tests); attached PSTs intentionally stay unfiltered. **Real check 2026-11-20:** a 695-message imported Inbox changed to Unread 253, Starred 0, Attachments 95; Newest/Oldest/Sender/Subject reordered the first row; the archive survived restart; attached `archive2.pst` hid the controls and detached without modifying the file. Local mark-read/star for imported archives is not implemented. |
| PST-12 | manual-pass | Locked/encrypted/corrupt/OST errors are actionable; inconsistent-index (`findBtreeItem`) errors map to ScanPST guidance and partial traversal keeps readable folders/items. Outlook search/config folders are skipped without false damage warnings. Unit + integration tests and a real-file read-only scan. **Manual confirmation 2026-11-15 (UV-PST-02):** real locked, password-protected/corrupt and mid-import-removed PST cases produced actionable errors without a crash, and failed imports stayed resumable. Out-of-disk remains `unverified-environment`. |
| PST-13 | failed | Deferred by decision; upload to IMAP is not built. |
| PST-14 | manual-pass | **2026-11-20, packaged app, real files.** `sales@thepcguys.pst` showed Inbox 695, Sent Items 30 and mail subfolders; Trash/Deleted Items and Sync Issues were unticked by default; imported 854 messages (0 duplicates, 0 failed) and opened an Inbox message. `archive2.pst` correctly showed “No folder named Inbox…” and only Sent 45 / Sent Items 63. Unit tests cover IPM.Note/legacy/meeting classes, non-mail containers, default exclusions, stale `PR_CONTENT_COUNT` and placeholder rows. |

## Smart sorting

| ID | Status | Evidence |
|---|---|---|
| SORT-01 | manual-pass | No move/hide/unsubscribe without a user action; classification is local. |
| SORT-02 | failed | Move picker with filter, recent folders, up to 3 suggestions + reasons, multi-selection and “New folder…” (create then move the batch). Context-menu moves remain absent; drag-and-drop is intentionally out of scope. |
| SORT-03 | automated-pass | `suggestFolders` tests: evidence threshold, recency decay, list/thread signals, deterministic tie-break, reasons, junk/trash content ban. |
| SORT-04 | automated-pass | Learning only from user moves; rule-driven moves pass `learn:false`; reset tested. |
| SORT-05 | failed | MOVE / COPY+UID EXPUNGE fallback, chunking, copy-UID capture, undo and confirmation are tested; multi-message moves use the full UID set; bulk-move cancel/progress is not implemented. |
| SORT-06 | automated-pass | Report junk moves to special-use Junk (by-name fallback) and sets `$Junk`/clears `$NotJunk` when keyword support is reported; Not junk reverses it. Junk hides its unread badge and has a confirmed Empty Junk. Integration test asserts move, keyword flags, restore and empty. |
| SORT-07 | failed | High-severity messages hide unsubscribe and show warnings; extra image confirmation specifically for Junk is not implemented. |
| SORT-08 | failed | `assessSender` + banner tested (auth results, display-name/reply-to spoof, lookalikes, link mismatch, provider spam); “Not suspicious” dismissal memory is not implemented. |
| SORT-09 | automated-pass | Labelled classifier fixtures, conservative fallback, transactional-never-promotion safety test, versioned reclassification. |
| SORT-10 | automated-pass | Category badges, Subscriptions and Promotions smart views, search tokens, hide-promotions setting (default off) with no moves; promotions are grouped by sender and can be bulk-managed across folders. The Promotions view adds unread-only filtering, sender/subject filtering, select-unread, per-sender drill-down with message opening, live totals and Trash exclusion after delete. Subscriptions adds text filter, sort by volume/recency/unread/rate, unsubscribe-request history badges (visible by default, optional hide), and excludes Trash from aggregation so a sender disappears once all its mail is deleted. Unsubscribe chooses one-click → mailto → browser per RFC order. Component/repository tests cover filtering, history, aggregation and method choice. |
| SORT-11 | automated-pass | Subscription rows now expose Move, Archive and Delete over all cached messages from that sender (excluding Trash), grouped by folder; moves share the multi-move undo path. Component test covers the row actions. Multi-row bulk selection remains a Should. |
| SORT-12 | manual-pass | One-click (guarded POST), mailto (sends exactly once after confirmation, tested), browser flow; hidden for Junk/high severity. One-click success path is not exercised end-to-end (needs HTTPS). |
| SORT-13 | automated-pass | Network guard: HTTPS only, credentials/private/loopback/link-local/metadata blocked, redirect re-checks, size/time limits, injectable DNS; tests. |
| SORT-14 | automated-pass | Rules backend, validation, Settings list/create/pause/delete, explicit confirmation, sync application and logging exist. Repeated manual moves (3+) of one sender into one folder now emit an actionable "Create rule" offer, suppressed for Junk/Trash, covered senders, and previously dismissed offers. Integration tests assert the offer payload, Junk suppression and rule coverage; component tests assert the toast action calls `rules:create` and that `rules:update` edits match type/value/destination in place. |
| SORT-15 | automated-pass | Follow-up is due only when `unsubFollowUpDays` has elapsed since the request **and** new mail arrived afterwards; the Subscriptions row then offers Report junk. Integration test covers the grace-period boundary. |
| SORT-16 | automated-pass | Reset sorting data deletes history/classifications; data stays local. |
| SORT-17 | automated-pass | Server actions disabled for archives; no cross-account moves. |

---

## Definition of Done

| Item | Status |
|---|---|
| Dependencies pinned exactly, lockfile committed | Pass (`package-lock.json`, exact versions) |
| `shared/` zero electron imports (lint enforced) | Pass |
| One sanitization entry point; no raw-HTML sinks | Pass (srcdoc single sink) |
| OAuth happy path + every failure branch covered | Pass for mock branches; real providers unverified |
| XSS corpus passes in both passes | Pass (shared config, jsdom adapter) |
| Vault encryption round-trip | Pass; DPAPI availability disclosed |
| PST scan/attach/import/cancel/resume/remove covered | Pass with fake reader; real Unicode scan/import/cancel/resume/remove and inline images verified 2026-11-20; ANSI flagged as less-tested |
| No unconfirmed move/hide/unsubscribe; safety gate; moves undoable | Pass for implemented UI paths |
| CI configured with five jobs | Pass on GitHub Actions `windows-latest`, run [44682453590](https://github.com/Code24x7-R/simplemail/actions/runs/44682453590): lint/types, coverage, integration, E2E and package-smoke all succeeded |
| Security E2E: no unblocked viewer requests | Pass for sandbox/CSP/Node checks; per-frame request log limitation noted |

## Manual checklist for the user (unverified environment)

The maintained, ID-by-ID register is [`docs/UNVERIFIED.md`](UNVERIFIED.md). The short list below is the minimum release gate.

1. Register Google/Microsoft desktop clients (`docs/provider-setup.md`) and sign in with a real account.
2. Confirm IMAP folder mapping and send one real message; check Sent contains exactly one copy.
3. Open a real newsletter; allow images per sender; confirm the request goes only to the sender.
4. Install `release/SimpleMail-Setup-0.1.0.exe` per-user, launch, upgrade over it, uninstall.
5. Import a real Unicode Outlook PST; cancel and resume; confirm no duplicates and inline images. ANSI is accepted and flagged but is not a routine source.
6. Deploy a new NSIS package manually over an existing install and confirm the profile survives.
7. Check Gmail label semantics and Outlook/Exchange junk behavior for moved messages.
8. Verify SmartScreen behavior for the unsigned installer.
