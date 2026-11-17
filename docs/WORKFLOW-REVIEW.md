# Email workflow review (2026-11-09)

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
| Compose / send | Complete | Plain text, attachments, SMTP OAuth, local + server draft save |
| Reply / Reply all / Forward | Complete | Reply all prefills sender + To + Cc; Forward carries document attachments |
| Read/unread | Complete | Single + batch toggle, `u`; auto-mark-read on open |
| Star/unstar | Complete | Single + batch toggle, `s` |
| Mark all read in folder | Complete | Header action, server `STORE 1:* \Seen` |
| Move | Complete | Suggestions/reasons, filter, new-folder-and-move, MRU, undo |
| Archive / Delete | Complete | Move-based, undoable, batch |
| Junk | Complete | Move to special-use Junk, batch |
| Empty Trash | Complete | Confirmed permanent delete of the Trash mailbox |
| Multi-select / batch | Complete | Explicit selection mode; actions at 2+; single action surface |
| Quick filters / sort | Complete | All/Unread/Starred/Attachments; Newest/Oldest/Sender/Subject |
| Promotion grouping | Complete | AI/local promotion tags, sender groups across folders, bulk move/archive/delete/read |
| Conversation threads | Basic | Optional grouping + conversation strip; same-folder only |
| Search | Complete | FTS grammar, scope selector, archive search |
| Recipient autocomplete | Complete | Recent cached senders/recipients in Compose To/Cc |
| Drafts | Complete | Save to Drafts, debounced server autosync, open/edit, replace on re-save, delete after send |
| Attachments | Complete | Document vs inline styling; save dialog; no auto-open |
| Move destination MRU | Complete | Last five successful destinations per account |
| Subscriptions / unsubscribe | Complete | Local aggregation, one-click/mailto/browser with confirmation |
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

## Remaining gaps (prioritised)

### P1 — daily-use polish

1. **Automatic rule offers.** Rules can be created manually, but the app does not yet prompt after three matching moves, blocks, or unsubscribes.
2. **Address book / contact groups.** Autocomplete only uses cached mail history.
3. **Thread controls.** No per-thread collapse/expand, cross-folder threading, or bulk actions on a
   collapsed thread.
4. **Filters/sort inside imported archives.** Quick filters and sorting apply to server accounts
   only.
5. **Forward from PST archives** does not carry original attachments (account-bound send path).

### P2 — power-user / spec “Should”

6. **Automatic rule offers** (SORT-14 follow-up). Rules UI/application exists; triggering an offer from repeated moves or unsubscribe is still missing.
7. **Automatic outbox conflict resolution.** The inspector exposes retry/cancel and error text,
   but “folder renamed / message gone” still requires the user to decide.
8. **Rich-text compose** and automatic draft sync.
9. **Attachment preview** before saving.
10. **PST local read/star**, detach/locate/index/upload flows.

### P3 — later / deferred

11. **Tags** (deferred by request).
12. **Undo send / scheduled send.**
13. **Keyboard-shortcut help overlay.**

## Definition of “core complete”

The client covers the daily loop end-to-end: connect → sync → triage in batches → read safely →
search/filter/sort/thread → reply/reply-all/forward with attachments → save/reopen/send drafts →
file/star/read/manage folders with MRU destinations → clean Trash. Remaining work is power-user
polish (rules UI, offline queue controls, rich text, previews, PST local actions), not the core
send/receive/organize loop.
