# Email workflow review (2026-11-09, updated 2026-11-18)

Scope: every implemented mail workflow, judged on intuitive use, redundant steps, and missing
commonly-used actions. This review does not re-open the product spec; it records what is complete,
what was simplified, and what remains.

## Workflow coverage

| Workflow | State | Notes |
|---|---|---|
| Add account / OAuth | Complete | Google + Microsoft, desktop client secrets, DPAPI, loopback |
| Sync / folder tree | Complete | Newest-500 first paint, progressive older-mail backfill, IDLE refresh, canonical special-use mapping, stale-folder pruning, indented collapsible hierarchy |
| Folder/label CRUD | Complete | Create root/subfolder, rename, delete; system folders protected |
| Read a message | Complete | Sandboxed viewer, remote images blocked, attachments grouped |
| Compose / send | Complete | Plain text, To/Cc/Bcc, selectable signature templates, attachments, SMTP OAuth, Reply-To routing, cross-account-safe ownership, local + server draft save |
| Reply / Reply all / Forward | Complete | Reply-To precedence, own-Sent replies return to original recipients, Reply all prefills sender + To + Cc, Forward carries document attachments |
| Read/unread | Complete | Single + batch toggle, `u`; auto-mark-read on open |
| Star/unstar | Complete | Single + batch toggle, `s` |
| Mark all read in folder | Complete | Header action, server `STORE 1:* \Seen` |
| Move | Complete | Suggestions/reasons, filter, new-folder-and-move, MRU, undo |
| Archive / Delete | Complete | Move-based, undoable, batch |
| Junk | Complete | Report junk / Not junk, `$Junk`/`$NotJunk` keywords when supported, no Junk unread badge, confirmed Empty Junk |
| Empty Trash | Complete | Confirmed permanent delete of the Trash mailbox |
| Multi-select / batch | Complete | Explicit selection mode; actions at 2+; single action surface |
| Quick filters / sort | Complete | All/Unread/Starred/Attachments and Newest/Oldest/Sender/Subject for accounts and imported archives |
| Promotion grouping | Complete | AI/local promotion tags, sender groups across folders, bulk move/archive/delete/read |
| Conversation threads | Complete | Optional grouping, per-thread expand/collapse, cross-folder members, whole-thread selection and batch actions |
| Search | Complete | FTS grammar, scope selector, archive search |
| Recipient autocomplete | Complete | Recent cached senders/recipients in Compose To/Cc |
| Drafts | Complete | Save to Drafts, debounced server autosync, open/edit, replace on re-save, delete after send |
| Attachments | Complete | Document vs inline styling; save dialog; no auto-open |
| Move destination MRU | Complete | Last five successful destinations per account |
| Subscriptions / unsubscribe | Complete | Local aggregation, one-click/mailto/browser, per-row Move/Archive/Delete, grace-period follow-up with Report junk |
| Rules | Complete | Offers after three manual moves of one sender into one folder; inline edit, pause/delete; Junk/Trash never offer; dismissed offers stay dismissed |
| PST import/attach | Complete (real-file caveat) | Import, attach, search, remove; real files unverified here |
| LLM assistant | Complete (opt-in) | Summarize/reply/classify/draft; no tools; schema-validated |
| Offline cache / outbox | Partial | Actions queue offline; inspector supports retry/retry-all/cancel and shows conflict errors; no automatic conflict resolution |

## Changes made in the completion passes

1. **Reply all** with Cc prefill and self-exclusion; `a` shortcut.
2. **Star toggle** for a message or batch; `s` shortcut.
3. **Mark all read** in the current folder.
4. **Undo for Archive/Delete** by returning the move id from the action.
5. **Batch UI simplification:** one action surface (reading pane); checkboxes appear in selection
   mode; batch actions only at 2+ selected; create folder inside the move picker.
6. **Server-side drafts:** Save draft → Drafts folder; Edit draft; replace on re-save; delete after
   send. Local autosave continues.
7. **Forward attachments:** document attachments are carried by reference; inline styling images
   are not forwarded.
8. **Recipient autocomplete** from cached senders/recipients.
9. **Quick filters and sorting** in the list header, backed by SQLite.
10. **Conversation threading** (optional): grouped list rows plus a conversation strip.
11. **Move-destination MRU** shown as “Recent folders”.
12. Optimistic flag updates so read/star buttons respond immediately.
13. Debounced server-draft autosync with serialized saves and visible status.
14. Confirmed-rule management UI with explicit confirmation, pause/delete and sync application.
15. Offline-queue inspector with retry, retry-all, cancel and conflict errors.
16. Promotion tagging from AI Classify and a grouped Promotions smart view with cross-folder bulk actions.
17. **Automatic rule offers:** after three manual moves of the same sender into the same folder,
    an actionable toast offers to create the matching sender rule (one click, no navigation).
    Offers are skipped for Junk/Trash and for senders already covered by a rule or domain rule;
    dismissing the toast remembers the decision so later moves do not nag.
18. **Delivery receipts:** Compose can request an RFC 3461 DSN (`NOTIFY=SUCCESS,FAILURE,DELAY`,
    `RET=HDRS`) at the SMTP envelope level. Servers that do not advertise DSN ignore it, and the
    checkbox says so.
19. **Read-receipt wiring fixes:** the Compose checkbox now reaches `mail:send`, and the request is
    stored in the server-side draft so editing a draft keeps it.
20. **Toast lifetimes:** non-critical toasts clear on a timer (5 s info/success, 9 s error).
    Toasts with an action use a 12 s window instead of living forever; only explicitly sticky
    condition toasts (sign-in needed) remain until resolved.
21. **Junk workflow:** report/not-junk preserves `$Junk`/`$NotJunk` where the server supports
    keywords, hides the Junk unread badge, and adds confirmed Empty Junk with a count.
22. **Compose signatures:** plain-text templates with a default and a Compose selector.
23. **Inline rule editing:** match type, value and destination can be changed without delete/recreate.
24. **Subscription row actions:** Move/Archive/Delete all cached mail from a sender with confirmation
    and undo.
25. **Unsubscribe follow-up:** after the grace period, new mail from an unsubscribed sender adds a
    “Still mailing” badge and a Report junk action.
26. **In-app updates removed:** deploy a new package manually. Drag-and-drop is out of scope.
27. **Compose reply routing and assistant insertion:** Reply-To precedence, own-Sent replies target
    the original recipients, cross-account search replies stay on the owning account, assistant
    suggested replies open prefilled reply drafts above the quote, and edited drafts restore reply
    threading headers.

## Remaining gaps (prioritised)

### P1 — daily-use polish

1. **Address book / contact groups.** Autocomplete only uses cached mail history.
2. **Forward from PST archives** does not carry original attachments (account-bound send path).
3. **Context-menu moves.** The picker is the filing path; drag-and-drop is intentionally not required.

### P2 — power-user / spec “Should”

4. **Automatic outbox conflict resolution.** The inspector exposes retry/cancel and error text,
   but “folder renamed / message gone” still requires the user to decide.
5. **Attachment preview** before saving.
6. **PST local read/star** and embedded-message opening.

### P3 — later / deferred

7. **Rich-text/HTML compose** — explicitly deferred; plain text with signatures and MIME attachments is supported.
8. **Attached-PST search/indexing** — nice to have, deferred.
9. **PST upload to IMAP** — deferred.
10. **Tags** (deferred by request).
11. **Undo send / scheduled send.**
12. **Keyboard-shortcut help overlay.**

## Definition of “core complete”

The client covers the daily loop end-to-end: connect → sync → triage in batches → read safely →
search/filter/sort/thread → reply/reply-all/forward with attachments → save/reopen/send drafts →
file/star/read/manage folders with MRU destinations → clean Trash. Remaining work is power-user
polish (offline queue controls, previews, PST local actions), not the core
send/receive/organize loop.
