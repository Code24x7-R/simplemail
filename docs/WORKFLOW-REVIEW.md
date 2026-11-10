# Email workflow review (2026-11-09)

Scope: every implemented mail workflow, judged on intuitive use, redundant steps, and missing
commonly-used actions. This review does not re-open the product spec; it records what is complete,
what was simplified in this pass, and what remains.

## Workflow coverage

| Workflow | State | Notes |
|---|---|---|
| Add account / OAuth | Complete | Google + Microsoft, desktop client secrets, DPAPI, loopback |
| Sync / folder tree | Complete | Bounded initial sync, IDLE refresh, special-use mapping |
| Folder/label CRUD | Complete | Create root/subfolder, rename, delete; system folders protected |
| Read a message | Complete | Sandboxed viewer, remote images blocked, attachments grouped |
| Compose / send | Complete | Plain text, attachments, SMTP OAuth, local draft autosave |
| Reply / Reply all / Forward | Complete | Reply all now prefills sender+To+Cc and excludes the account |
| Read/unread | Complete | Single + batch toggle, `u`; auto-mark-read on open |
| Star/unstar | Complete | Single + batch toggle, `s` |
| Mark all read in folder | Complete | Header action, server `STORE 1:* \Seen` |
| Move | Complete | Picker with suggestions/reasons, filter, create-and-move, undo |
| Archive / Delete | Complete | Move-based, undoable, batch |
| Junk | Complete | Move to special-use Junk, batch |
| Empty Trash | Complete | Confirmed permanent delete of the Trash mailbox |
| Multi-select / batch | Complete | Explicit selection mode; batch actions only at 2+; single surface |
| Search | Complete | FTS grammar, scope selector, archive search |
| Attachments | Complete | Document vs inline styling; save dialog; no auto-open |
| Subscriptions / unsubscribe | Complete | Local aggregation, one-click/mailto/browser with confirmation |
| PST import/attach | Complete (real-file caveat) | Import, attach, search, remove; real files unverified here |
| LLM assistant | Complete (opt-in) | Summarize/reply/classify/draft; no tools; schema-validated |
| Offline cache / outbox | Partial | Actions queue offline; replay conflict handling and queue UI are thin |

## Changes made in this pass (intuitive-use simplifications)

1. **Reply all** added with Cc prefill and self-exclusion; `a` shortcut.
2. **Star toggle** for a message and a batch; `s` shortcut. One control instead of none/duplicated.
3. **Undo for Archive/Delete** by returning the move id from the action and reusing the existing
   undo path (Move already had it).
4. **Mark all read** in the current folder, with folder unread reset.
5. **Batch UI simplified**: one action surface (reading pane); the list only shows status/Exit;
   checkboxes hidden until selection mode; actions only at 2+ selected.
6. **Move picker can create the destination folder** and complete the move in one step.
7. Flag changes are optimistic, so read/star buttons flip immediately rather than after a sync.

## Remaining gaps (prioritised)

### P1 — commonly expected in a daily client

1. **Server-side drafts / Drafts folder integration.** Local autosave exists and reopening Compose
   restores it, but drafts are not listed in the Drafts folder, cannot be opened from the folder
   list, and are not synced to the server.
2. **Forward preserves original attachments.** Forward currently quotes the body only; the user
   must save and re-attach files.
3. **Address autocomplete / recent recipients.** Compose accepts free-text addresses with basic
   validation but offers no suggestions from history.
4. **Message list filtering/sorting.** Search covers most needs (`is:unread`, category tokens), but
   there is no quick unread/category filter control or sort switch in the list header.

### P2 — power-user / spec “Should”

5. **Conversation threading** (References/In-Reply-To grouping). Spec marks this *Should*.
6. **Confirmed sender/list rules UI** (SORT-14). The backend rule application exists; there is no
   create/manage UI.
7. **Offline queue inspector and conflict handling.** Queued actions are counted and replayed, but
   there is no list/retry/cancel UI and “folder renamed / message gone” conflicts are unhandled.
8. **Rich-text compose** and **draft sync** (spec *Should*).
9. **Attachment preview** (images/PDF) before saving.
10. **PST local read/star** in imported archives, plus detach/locate/index/upload flows.

### P3 — later / explicitly deferred

11. **Tags** (deferred by request; no schema/UI).
12. **Undo send / scheduled send.**
13. **Keyboard-shortcut help overlay.**
14. **Thread/message participant autocomplete in search** (e.g. `from:` suggestions).

## Definition of “core complete”

The client now covers the daily loop end-to-end: connect → sync → triage in batches → read safely →
search → reply/reply-all/forward → attach/send → file/star/read/manage folders → clean Trash. The
largest remaining daily-use gap is **drafts**, followed by **forwarding attachments** and
**recipient autocomplete**.
