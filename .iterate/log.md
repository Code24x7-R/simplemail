date | id | bug/feature | tier | area | cause | req-ids | rung | evidence | notes
2026-11-08 | PST-BTREE-01 | bug | L | pst | input-validation | PST-02,PST-12 | 3 | automated-pass | real damaged PST unavailable; behavior simulated at adapter boundary
2026-11-08 | BUILD-ICON-01 | feature | S | build | - | - | 4 | manual-pass | icons from public/; exe+installer via build/icon.ico, dev window icon, renderer favicon
2026-11-08 | PST-SCAN-02 | bug | L | pst | input-validation | PST-02,PST-12 | 4 | automated-pass | real Unicode PST read-only scan: format+counts correct, 2 search folders skipped, warnings empty
2026-11-08 | PST-IMPORT-01 | bug | L | pst | async-stale | PST-05,PST-10 | 4 | automated-pass | real 5772-msg import 4m48s 0 failed; timeouts 300s w/ op name, opening phase, message-based %, real byte sizes, 20msg/s estimate
2026-11-08 | PST-ARCHIVE-01 | bug | M | pst-ui | ui-state | PST-11 | 3 | automated-pass | archives:changed on create+done, auto-expand newest archive, lowercase %APPDATA%\simplemail pinned
2026-11-08 | PST-ARCHIVE-02 | bug | M | pst | input-validation | PST-09,PST-11 | 4 | automated-pass | summaries carried DB path as archiveId; now row id; multi-archive test; real copied profile message opens
2026-11-08 | PST-REMOVE-01 | feature | M | pst-ui | - | PST-09,PST-11 | 4 | automated-pass | sidebar remove/detach action + consequence modal; deletes local archive only; E2E on copied profile verified DB removal and original PST intact
2026-11-08 | SEARCH-SCOPE-01 | feature | M | search | - | MAIL-09,PST-11 | 4 | automated-pass | scope selector this-account/this-archive/all-archives/everything; per-archive FTS; real copied-profile search 22 results and message opens
2026-11-08 | ATTACH-INLINE-01 | feature | M | mail | - | MAIL-08,PST-07,PST-09 | 4 | automated-pass | classifier + metadata kind, paperclip doc-only, reading-pane inline toggle, archive metadata migration; real archive 1 PDF + 8 inline, MyAnalytics 16 inline
