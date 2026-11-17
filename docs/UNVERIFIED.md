# SimpleMail — Unverified work register

Updated: 2026-11-15. This is the single list of items that are **not** proven by this
build host. Each row has a stable ID, the reason it is open, and the exact check that
turns it into `manual-pass`, `automated-pass`, `failed`, or `obsolete`.

Status vocabulary (same as `docs/EVIDENCE.md`):

- `unverified-environment` — the code exists and mock/automated tests pass, but the real
  provider, file, feed or installer is not available on this host.
- `manual-pass` — a person confirmed the behaviour in the running app.
- `failed` — the behaviour is incomplete or known broken; do not mark it obsolete.
- `obsolete` — the requirement was superseded by a documented decision.

> Rule: never change a row to `manual-pass` without recording **what** was done,
> **when**, and **on which provider/file/version**.

## Recently closed real-environment checks

| ID | Item | Evidence |
|---|---|---|
| UV-STORE-01 | Cache corruption recovery and cap enforcement (`STORE-02`, `STORE-03`) | **automated-pass 2026-11-15.** Corrupt files are backed up as `*.corrupt-<timestamp>` and recreated; clear-cache resets sync cursors; the MB cap trims oldest bodies/rows and vacuums. Integration tests cover all three paths. |
| UV-UPD-03 | Draft protection before update restart + Electron fuses (`UPD-05`, `UPD-09`) | **automated-pass 2026-11-15.** The renderer flushes an open draft before install; packaging flips RunAsNode/Node options/inspector off and cookie encryption/ASAR integrity/only-load-from-ASAR on; `check-packaged.cjs` verifies the fuse wire; packaged CDP smoke test launches the hardened executable. |
| UV-MAIL-04 | SMTP send, Sent copy, auth refresh mid-send (`MAIL-06`) | **manual-pass 2026-11-15.** User-confirmed against a real SMTP account: one send produced exactly one Sent copy, and a forced auth refresh mid-send still sent exactly once. |
| UV-UPD-01 | Install, upgrade in place, uninstall NSIS (`UPD-01`) | **manual-pass 2026-11-15.** SimpleMail 0.1.0 installed, upgraded in place and uninstalled on Windows 11; the `%APPDATA%\simplemail` profile was preserved across upgrade. |
| UV-PST-02 | Locked, encrypted, corrupt and mid-import removal PSTs (`PST-12`, `SEC-09`) | **manual-pass 2026-11-15.** User-confirmed real cases: locked, password-protected/corrupt and mid-import-removed PSTs produced actionable errors without a crash; failed imports stayed resumable. Out-of-disk remains unverified. |
| UV-MAIL-05 | Real IMAP older-mail backfill and list pagination (`MAIL-03`, `BACKFILL-01`) | **manual-pass 2026-11-15.** The reporting user confirmed in the running app, against Gmail and additional real IMAP accounts, that mail older than the previous newest-500 window (including pre-October 2026 mail) now appears and older pages load in the list. Automated coverage remains the 620-message mock-IMAP integration test and unit/component pagination tests. |

---

## 1. Blocking checks that need a real external environment

These are the highest-value open items. They cannot be automated here because they
require user consent, third-party servers, real mail files or an installed package.

| ID | Item | Why it is open | Exact verification |
|---|---|---|---|
| UV-AUTH-01 | Google OAuth consent, token exchange, Gmail IMAP | No Google client ID/secret or real account on this host (`AUTH-09`) | Register a Desktop app client (`docs/provider-setup.md`), sign in, confirm the consent screen matches the requested scopes, and that the Inbox syncs. Record provider + date. |
| UV-AUTH-02 | Microsoft OAuth consent, tenant consent, IMAP/SMTP | No Microsoft app registration or tenant (`AUTH-09`) | Add the Mobile/desktop platform with the loopback redirect, sign in with a work/school and a personal account, confirm tenant setting and folder mapping. |
| UV-AUTH-03 | Google web-client misuse guidance | Regression path only tested against a mock | Deliberately use a Web application client ID and confirm the actionable “use a Desktop app client” message; then retry with the desktop client. |
| UV-MAIL-01 | Real Gmail label semantics (`MOVE` = label change) | No real Gmail mailbox (`MAIL-05`, `SORT-05`) | Move a message, confirm it leaves Inbox and appears under the target label in Gmail web; then undo. |
| UV-MAIL-02 | Real Outlook/Exchange Junk and `$Junk` keyword | **Reported still unverified 2026-11-15.** No Exchange mailbox (`SORT-06`). | Report Junk on a real message; confirm the provider's Junk folder and that no message is silently deleted. |
| UV-MAIL-03 | IDLE socket drops and long reconnect cycles | **WIP 2026-11-15.** Mock socket drop only (`MAIL-04`). | Leave the app connected for >1 hour, toggle network/Wi-Fi, confirm reconnect backoff and resync; inspect logs for loops. |
| UV-PST-01 | Real PST import end-to-end | Real 5772-message import is recorded as automated-pass on this host; re-run on the final build (`PST-10`) | Import a small ANSI PST and a large Unicode PST; cancel/resume; confirm duplicates = 0 and inline images render. |
| UV-PST-03 | Linked (attach) PST after a restart or move | `archives:locate` is automated-tested, but no real “file moved while Outlook was open” run | Attach a PST, close SimpleMail, move/rename the PST, reopen SimpleMail, confirm “file missing”, use **Locate…**, and verify folders/messages open again. |
| UV-PST-04 | Attached PST search/index | Attached archives are intentionally not indexed (`PST-04`) | Decide whether attach mode should offer “Index for search”; until then keep the limitation and do not claim search coverage. |
| UV-HTML-01 | Provider emails with class-based CSS, dark patterns, coloured buttons | Local render checked; other providers untested (`HTML-12`) | Open at least one Google, one Microsoft and one marketing newsletter; confirm readable contrast, no remote content until allowed, and links still work. |
| UV-IMG-01 | Per-sender image allowance against a real sender | Mock/redirect tests only (`HTML-05`) | Allow images for one sender, open a second message from that sender, confirm only the permitted host is contacted and the setting survives restart. |
| UV-UPD-02 | `electron-updater` against a real/local feed | No localhost `latest.yml` run (`UPD-03`, `UPD-08`) | Point Settings → Updates at a local `latest.yml` feed, run check → download → restart, confirm the version changes. |
| UV-SEC-01 | Permission handlers and SmartScreen | **Still open 2026-11-15:** manual testing did not trigger SmartScreen or a permission prompt, so neither path was confirmed. Not asserted from E2E (`SEC-04`); builds unsigned. | Trigger a camera/mic/geolocation request in the viewer (expect denial); run the unsigned installer and record SmartScreen wording. |
| UV-CI-01 | GitHub Actions Windows runner | Workflow committed but never run here | Push a branch and confirm all five jobs pass on `windows-latest`; record run URL. |
| UV-PERF-01 | Scroll fps, cold start, 1 MB HTML, 100k sync memory, heap over 20 cycles | Not measured (`PERF-01`, `PERF-05`) | Run `npm run perf` plus a manual 10k-row scroll and a 100k-message sync; record numbers. Do not claim improvements without measurements. |
| UV-LLM-01 | Adversarial prompt corpus against a real local model | No adversarial corpus run (`LLM-07`) | With LM Studio loaded, feed the corpus in `tests`/fixtures (or a hostile message) and confirm the model does not follow instructions in the mail body. |

## 2. New features added in this iteration — one manual check each

These are automated-pass for the implemented code paths, but need a short real-app
check because they cross the provider/UI boundary.

| ID | Feature | Automated evidence | Manual check |
|---|---|---|---|
| UV-TAG-01 | Local tags, independent of IMAP folders/labels | Repository + IPC + integration tests; LLM category becomes a tag | Add a tag from the reading pane, filter by it in the sidebar, run **Classify**, remove the category tag. Confirm the folder and the server label do not change. |
| UV-TAG-02 | Tags survive UIDVALIDITY reset/re-sync | Keyed by `Message-ID` with a `folder:uid` fallback | Force a re-sync (or re-import into a fresh cache) and confirm tags remain. If a message has no Message-ID, confirm the fallback does not carry the tag to a different message. |
| UV-RCPT-01 | Request a read receipt from Compose | Raw MIME test asserts `Disposition-Notification-To` | Send to a real mailbox that honours MDN; confirm one request and no duplicate header. |
| UV-RCPT-02 | Return a read receipt (MDN) | Mock SMTP test asserts `multipart/report` and dedupe | Open a message that requests a receipt, click **Send receipt**, confirm exactly one MDN arrives at the sender and the banner changes to “sent”. Try **Don’t send** and Settings → Never. |
| UV-HDR-01 | Full internet-header toggle | Component test | Open a real provider message; toggle **Headers**, verify `Received`, `Authentication-Results`, `List-Unsubscribe` etc. are visible and **Copy all** works. |
| UV-SMART-01 | Promotions sender drill-down, filters, select-unread | Component test | Open Promotions, expand a sender, open a message from another folder, select unread senders and archive/delete them; confirm cross-folder moves and counts. |
| UV-SMART-02 | Subscriptions sort/filter and unsubscribe history | Component test + unsubscribe integration | Filter a sender, sort by unread, unsubscribe once, confirm the “Unsubscribed <date>” badge and that a second request is allowed only after confirmation. |

## 3. Requirements that are genuinely incomplete (not just unverified)

Do **not** mark these `manual-pass` or `obsolete`; they need code, not a user check.

| ID | Gap | Current state |
|---|---|---|
| GAP-1 | `MAIL-07` rich-text compose | Plain text only. |
| GAP-2 | `MAIL-10` threading completion | Optional grouping exists; no conversation-level actions. |
| GAP-3 | `SORT-02` context menu / drag-and-drop moves | Move picker only. |
| GAP-4 | `SORT-06` `$Junk` keyword and Empty Junk | Junk moves use special-use only. |
| GAP-5 | `SORT-08` “Not suspicious” dismissal memory | Banner is re-shown each open. |
| GAP-6 | `SORT-11` per-row move/archive/trash in Subscriptions | Table now filters/sorts; per-row bulk actions still absent. |
| GAP-7 | `SORT-14` automatic rule offers / edit-in-place | Confirmed rules UI only. |
| GAP-8 | `SORT-15` unsubscribe follow-up flagging | `unsubFollowUpDays` setting exists but no follow-up workflow. |
| GAP-9 | `PST-04` archive-unavailable recovery beyond Locate, “Index for search” | Locate implemented; indexing not. |
| GAP-10 | `PST-07` embedded-message opening | Metadata only. |
| GAP-11 | `PST-11` local read/star/tag state for imported archives | Archives remain read-only. |
| GAP-12 | `PST-13` upload archive to IMAP | Not built (Should). |
| GAP-13 | `UPD-02` `mailto:` handler, `UPD-05` draft/outbox protection before restart, `UPD-09` fuses | Not built. |
| GAP-14 | `STORE-02` corruption backup/discard, `STORE-03` cache cap enforcement | Not built. |
| GAP-15 | `PERF-02` full request-token cancellation scheme | Partial guards only. |

## 4. How to close an item

1. Run the check above.
2. If it passes, change the matching row in `docs/EVIDENCE.md` to `manual-pass` and add
   the provider/file/version and date. If it fails, leave it `failed` and write the
   reproduction next to the row.
3. Remove the row from this file (or move it to an “obsolete” note) only when the evidence
   report records the replacement evidence.
4. Add a one-line entry to `.iterate/log.md` with the item ID and evidence level.

## 5. Commands used on this host

```powershell
npm run verify      # lint + typecheck + unit/component + integration + build + E2E
npm run perf        # measured fixtures
npm run package     # NSIS installer in release/
```

Known-failure baseline: `.iterate/last_baseline.json`; triage notes in
`.iterate/baseline.md` (when present).
