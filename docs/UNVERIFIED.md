# SimpleMail — Unverified work register

Updated: 2026-11-20. This is the single list of items that are **not** proven by this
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
| UV-MAIL-04 | SMTP send, Sent copy, auth refresh mid-send (`MAIL-06`) | **manual-pass 2026-11-15.** User-confirmed against a real SMTP account: one send produced exactly one Sent copy, and a forced auth refresh mid-send still sent exactly once. |
| UV-UPD-01 | Install, upgrade in place, uninstall NSIS (`UPD-01`) | **manual-pass 2026-11-15.** SimpleMail 0.1.0 installed, upgraded in place and uninstalled on Windows 11; the `%APPDATA%\simplemail` profile was preserved across upgrade. |
| UV-PST-02 | Locked, encrypted, corrupt and mid-import removal PSTs (`PST-12`, `SEC-09`) | **manual-pass 2026-11-15.** User-confirmed real cases: locked, password-protected/corrupt and mid-import-removed PSTs produced actionable errors without a crash; failed imports stayed resumable. Out-of-disk remains unverified. |
| UV-MAIL-05 | Real IMAP older-mail backfill and list pagination (`MAIL-03`, `BACKFILL-01`) | **manual-pass 2026-11-15.** The reporting user confirmed in the running app, against Gmail and additional real IMAP accounts, that mail older than the previous newest-500 window (including pre-October 2026 mail) now appears and older pages load in the list. Automated coverage remains the 620-message mock-IMAP integration test and unit/component pagination tests. |
| UV-SEC-01A | Permission handlers deny camera, microphone, geolocation and notifications (`SEC-04`) | **automated-pass 2026-11-19.** Electron E2E asserts camera/microphone permission state `denied`, geolocation returns `PERMISSION_DENIED`, and `Notification.requestPermission()` returns `denied`. SmartScreen remains `UV-SEC-02`. |
| UV-LLM-01 | Adversarial prompt corpus against a real local model (`LLM-07`) | **automated-pass 2026-11-19.** Ran the opt-in real-model test against LM Studio `google/gemma-4-e4b` through the native endpoint with four injection emails. `summarize`, `suggestReply` and `classify` returned valid output with no canary, attacker address or first-person side-effect claim. The client exposes no tools. Reproduce with `SIMPLEMAIL_REAL_LLM_MODEL=… SIMPLEMAIL_REAL_LLM_ENDPOINT=… npx vitest run --config vitest.integration.config.ts tests/integration/llm-real.test.ts`. |
| UV-PST-03 | Linked (attach) PST after a restart or move (`PST-04`) | **automated-pass 2026-11-19.** Integration test attaches a PST, removes the source, closes/reopens the service, observes `available=false`, relocates to the moved file, then lists folders and opens messages. Real Outlook-locked files were manually confirmed under `UV-PST-02`. |
| UV-CI-01 | GitHub Actions Windows runner | **automated-pass 2026-11-19.** Run [44682453590](https://github.com/Code24x7-R/simplemail/actions/runs/44682453590) on commit `9d193f3`: `lint-and-types`, `unit-and-coverage`, `integration`, `e2e` and `package-smoke` all succeeded on `windows-latest`, including the packaged-app launch and NSIS installer build. |
| UV-AUTH-01 | Google OAuth consent, token exchange, Gmail IMAP (`AUTH-01`) | **manual-pass 2026-11-20.** Packaged SimpleMail on Windows 11: Google Desktop client ID and DPAPI-protected client secret are configured; four Gmail accounts are authorized and the Gmail IMAP folder tree, custom labels, Inbox and message list load. This confirms the stored OAuth client, token exchange and Gmail mail scope work against Google. |
| UV-NOTIFY-02 | Per-account new-mail badge after timed polling (`UX-10`) | **manual-pass 2026-11-20.** Sent one plain-text test message from one configured Gmail account to another, minimised SimpleMail, and waited for the timed poll. The taskbar title showed `SimpleMail (1 new)`; after restore, the recipient account row showed `1 new message`; opening that account cleared it. The message was then moved to the Gmail `Notes` label and back; both the recipient and Sent copies were deleted to Trash. Active focused-Inbox suppression remains covered by component tests. |
| UV-HDR-01 | Full internet-header toggle (`UX-07`) | **manual-pass 2026-11-20.** Opened a real Google alert message in the packaged app, expanded headers, and saw sorted `authentication-results`, `date`, `from`, `message-id`, `subject` and `to`. **Copy all** wrote the full header text to the Windows clipboard. This exposed and fixed a clipboard-write permission bug: `clipboard-sanitized-write` is now the only allowed renderer permission; camera, microphone, geolocation and notifications remain denied. |
| UV-TAG-01 | Local tags independent of folders/labels (`MAIL-18`) | **manual-pass 2026-11-20.** On a real Gmail message, added the local tag `sm-section2`, filtered the sidebar by it (showing the cached copies across folders), removed it, ran **Classify** through local LM Studio (tagged `notification`), then removed the category tag. The message stayed in Inbox and the Gmail folder/label set did not change. |
| UV-ARCH-01 | Imported-archive filters/sorting and attached-PST controls | **manual-pass 2026-11-20.** Packaged app imported only `sales@thepcguys.pst/Inbox` (695 messages, 0 duplicates, 0 failed, 4 unsupported NDRs). Filters changed counts/rows: All 695, Unread 253, Starred 0, Attachments 95. Sorting changed the first row: Newest 8/3/20, Oldest 8/5/19, Sender by sender, Subject by subject. Restarting the app kept the archive and Inbox 695 available. Attaching `archive2.pst` read-only showed 63 Sent Items and hid the filter/sort controls; Detach left the original file untouched. |

---

## 1. Blocking checks that need a real external environment

These are the highest-value open items. They cannot be automated here because they
require user consent, third-party servers, real mail files or an installed package.

| ID | Item | Why it is open | Exact verification |
|---|---|---|---|
| UV-AUTH-02 | Microsoft OAuth consent, tenant consent, IMAP/SMTP | No Microsoft app registration or tenant (`AUTH-09`) | Add the Mobile/desktop platform with the loopback redirect, sign in with a work/school and a personal account, confirm tenant setting and folder mapping. |
| UV-AUTH-03 | Google web-client misuse guidance | Regression path only tested against a mock | Deliberately use a Web application client ID and confirm the actionable “use a Desktop app client” message; then retry with the desktop client. |
| UV-AUTH-04 | Multiple Microsoft accounts and chooser | Google multi-account path manually verified 2026-11-20: four Gmail accounts appear separately and switching accounts loads different Gmail label sets. Mock tests cover duplicate detection, re-auth email matching and the shared credential form. No Microsoft app registration/accounts on this host (`AUTH-09`). | Add two Microsoft accounts in the packaged app, confirm the chooser, separate caches/folder sets, re-auth with the same email, and reject re-auth with a different email. |
| UV-MAIL-01 | Real Gmail label semantics (`MOVE` = label change) | **Partial 2026-11-20:** moved a controlled test message from Inbox to the real Gmail `Notes` label and back in SimpleMail; the message left Inbox and appeared under Notes. Gmail web was signed out on this host, so the independent web confirmation is still missing (`MAIL-05`, `SORT-05`). | Sign in to Gmail web for the same account, move a test message to a label, confirm it leaves Inbox and appears under that label, then undo. |
| UV-MAIL-02 | Real Outlook/Exchange Junk and `$Junk` keyword | Mock IMAP asserts the move and keyword flags; no Exchange mailbox (`SORT-06`). | Report Junk on a real message; confirm the provider's Junk folder, that `$Junk` is applied when permanent flags allow, and that no message is silently deleted. Then use Not junk and Empty Junk. |
| UV-MAIL-03 | IDLE socket drops and long reconnect cycles | **WIP 2026-11-15.** Mock socket drop only (`MAIL-04`). | Leave the app connected for >1 hour, toggle network/Wi-Fi, confirm reconnect backoff and resync; inspect logs for loops. |
| UV-PST-01 | Real PST import end-to-end | **Partial 2026-11-20:** the 1.6 GB Unicode `archive.pst` scans and imports a 6,205-message folder with 0 failed and 0 duplicates, peaking around 230 MB. A multi-folder import of `sales@thepcguys.pst` imported 854 messages across 11 folders (Inbox 695, Sent Items 30) with 0 duplicates and 0 failed, and an Inbox message opened. ANSI is out of normal scope: our PST sources are Unicode, and the import dialog flags ANSI as less-tested if one appears. Explicit cancel/resume remains open (`PST-10`). | Import a real Unicode PST; cancel/resume; confirm duplicates = 0 and inline images render. ANSI is accepted and flagged but is not part of routine verification. |
| UV-HTML-01 | Provider emails with class-based CSS, dark patterns, coloured buttons | Local render checked; other providers untested (`HTML-12`) | Open at least one Google, one Microsoft and one marketing newsletter; confirm readable contrast, no remote content until allowed, and links still work. |
| UV-IMG-01 | Per-sender image allowance against a real sender | Mock/redirect tests only (`HTML-05`) | Allow images for one sender, open a second message from that sender, confirm only the permitted host is contacted and the setting survives restart. |
| UV-SEC-02 | Unsigned installer SmartScreen wording | Permission handlers are now covered by Electron E2E (`UV-SEC-01A`); builds remain unsigned, and SmartScreen has not been triggered on this host. | Run the unsigned NSIS installer on a clean Windows profile and record the exact SmartScreen prompt/wording, including whether **More info → Run anyway** is available. |
| UV-PERF-01 | Scroll fps, cold start, 1 MB HTML, 100k sync memory, heap over 20 cycles | Automated fixtures re-measured 2026-11-19: suggestFolders 2.0 ms/100k, classify 5k 38.1 ms, index 100k 3.12 s, FTS search 1.7 ms. UI scroll/cold start/1 MB HTML/sync memory/heap still unmeasured (`PERF-01`, `PERF-05`). | Run `npm run perf` plus a manual 10k-row scroll and a 100k-message sync; record numbers. Do not claim improvements without measurements. |

## 2. New features added in this iteration — one manual check each

These are automated-pass for the implemented code paths, but need a short real-app
check because they cross the provider/UI boundary.

| ID | Feature | Automated evidence | Manual check |
|---|---|---|---|
| UV-TAG-02 | Tags survive UIDVALIDITY reset/re-sync | Keyed by `Message-ID` with a `folder:uid` fallback | Force a re-sync (or re-import into a fresh cache) and confirm tags remain. If a message has no Message-ID, confirm the fallback does not carry the tag to a different message. |
| UV-RCPT-01 | Request a read receipt from Compose | Raw MIME test asserts `Disposition-Notification-To` | Send to a real mailbox that honours MDN; confirm one request and no duplicate header. |
| UV-RCPT-02 | Return a read receipt (MDN) | Mock SMTP test asserts `multipart/report` and dedupe | Open a message that requests a receipt, click **Send receipt**, confirm exactly one MDN arrives at the sender and the banner changes to “sent”. Try **Don’t send** and Settings → Never. |
| UV-RCPT-03 | Request a delivery receipt (DSN) | Transport-mock unit test + DSN-capable mock SMTP integration test assert `RET=HDRS` and `NOTIFY=SUCCESS,FAILURE,DELAY` | Send to a provider that advertises DSN (e.g. a Postfix/Exchange test account). Confirm the server accepts the envelope parameters and a success DSN arrives as a new message. Gmail and Microsoft consumer mailboxes do not offer DSN, so an empty result there is expected, not a failure. |
| UV-SMART-01 | Promotions sender drill-down, filters, select-unread | Component test | Open Promotions, expand a sender, open a message from another folder, select unread senders and archive/delete them; confirm cross-folder moves and counts. |
| UV-SMART-02 | Subscriptions sort/filter and unsubscribe history | Component test + unsubscribe integration | Filter a sender, sort by unread, unsubscribe once, confirm the “Unsubscribed <date>” badge and that a second request is allowed only after confirmation. |
| UV-THREAD-01 | Per-thread expand/collapse and cross-folder batch actions | Threading unit tests, migration/repository cross-folder query, component tests for expand/collapse, whole-thread select and folder-grouped actions | With threading on, expand a real Gmail/IMAP conversation that has a reply in Sent or Archive; confirm the folder badge, select the collapsed conversation, archive/delete it, and undo. Confirm no message from the wrong folder moved. |
| UV-BCC-01 | Compose Bcc delivery and draft round-trip | Component test asserts the send/draft payload; MIME unit test asserts sent mail has no `Bcc:` header while drafts keep it; mock SMTP integration asserts the envelope includes Bcc recipients | Send through a real provider with one To, one Cc and one Bcc recipient; confirm the Bcc mailbox receives it, the To/Cc recipients do not see the Bcc address in headers, and saving/reopening a server draft restores the Bcc field. |
| UV-SIG-01 | Compose signature templates | Component test covers default application, switching and removal | Create two templates, set one as default, open Compose and switch to the other; confirm the old trailing signature is removed exactly once and send/reopen keeps the chosen text. |
| UV-RULE-02 | Edit an existing rule in place | Component test asserts `rules:update` and live list refresh | Edit a sender rule's match value and destination, save, run a sync with matching mail, then pause/delete it. Confirm the old rule no longer matches. |
| UV-SUBS-03 | Subscription row actions and follow-up | Component test covers row actions; integration test covers the follow-up grace period | For a real sender, use Move/Archive/Delete, confirm the count/undo, unsubscribe, wait for new mail past the configured grace period, then use Report junk. |
| UV-JUNK-01 | Junk keyword and Empty Junk | Integration test asserts move, `$Junk`/`$NotJunk`, restore and empty | Against a real provider, Report junk, inspect flags, Not junk, then Empty Junk and confirm the mailbox is cleared. |
| UV-NOTIFY-01 | Background taskbar badge and new-mail chime | Mock-IMAP integration asserts one-shot unread INBOX arrival detection; unit tests cover PNG badge generation and settings; component test covers the Settings controls | Minimise SimpleMail, deliver a message to INBOX from another account, and confirm the taskbar icon shows the count, the taskbar flashes, and the badge clears on restore. Enable **Play a chime**, repeat, and confirm the chime is audible with no external audio file; use **Test sound** in Settings. |
| UV-COMPOSE-01 | Reply routing and assistant reply insertion | Component tests cover Reply-To precedence, own-Sent replies, cross-account LLM ownership, assistant Insert, draft threading restore and subject-only local drafts; Electron E2E covers an HTML-only reply quote | **Partial 2026-11-20, packaged app + real Gmail:** an HTML-only Google Gemini message produced a 3,275-character quote after `wrote:`; **Reply all** on a GitHub CI message used `Reply-To` (`simplemail@noreply.github.com`), kept `ci_activity@noreply.github.com` in Cc and excluded the account; replying to an own Sent message targeted `bypenguinsit@gmail.com`. An **Everything** search opened a telstra message while another account was selected; Reply came from telstra and **Suggest reply → Insert** prefilled a reply above the quote. This exposed and fixed `runLlm` using the selected account instead of the message owner. No messages were sent. Only post-send threading remains. |

## 3. Requirements that are genuinely incomplete (not just unverified)

Do **not** mark these `manual-pass` or `obsolete`; they need code, not a user check.

| ID | Gap | Current state |
|---|---|---|
| GAP-1 | `SORT-02` context-menu moves | Move picker exists; context menu is not implemented. Drag-and-drop is intentionally out of scope. |
| GAP-2 | `SORT-08` “Not suspicious” dismissal memory | Banner is re-shown each open. |
| GAP-3 | `PST-07` embedded-message opening | Metadata only. |
| GAP-4 | `PST-11` local read/star/tag state for imported archives | Archives remain read-only. |
| GAP-5 | `UPD-02` `mailto:` handler | Not built; links open the OS default mail client. |
| GAP-6 | `PERF-02` full request-token cancellation scheme | Partial guards only. |

## 3.1 Deferred by decision

These are intentionally not in the current scope. Do not treat them as release blockers.

| ID | Deferred item | Reason |
|---|---|---|
| DEF-1 | `MAIL-07` rich-text/HTML compose | Plain-text compose with signatures and MIME attachments is the supported path for now. |
| DEF-2 | `PST-04` attached-PST search/indexing | Nice to have; attached archives are browsed in place and not indexed. |
| DEF-3 | `PST-13` upload archive to IMAP | Out of current scope. |
| DEF-4 | In-app updates | Removed; deploy a new package manually. |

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
