# SimpleMail — Progress

Updated: 2026-11-08. This file is the resumable checklist for the build.

## Environment (audited)

- Windows 11 x64, Node 23.11.0, npm 11.16.0, MSVC 2022, Python 3.13, npm registry reachable.
- Electron 45.2.3, better-sqlite3 13.0.3 rebuilt for the Electron ABI.
- Interactive desktop session available; Playwright Electron E2E runs here.
- Verified here: unit, integration, E2E, packaged app launch, NSIS build.
- Manually confirmed 2026-11-15: older-mail backfill and list pagination against Gmail and
  additional real IMAP accounts (the reporting user confirmed pre-October 2026 mail appears).
- Not verified here: real Google/Microsoft consent flows beyond the backfill account,
  real SMTP send flows, other real IMAP provider quirks, real Outlook PST
  files, real update feed, code signing, GitHub Actions runners, install/upgrade of the NSIS
  package (built, not installed).

## Milestones

| # | Scope | Status | Evidence |
|---|---|---|---|
| M0 | Env audit, scaffold, strict TS, ESLint boundary rules, native rebuild, fixtures, test harness | **done** | `npm run verify`; `better-sqlite3` loads in dev and packaged app |
| M1 | `shared/` core: token state machine, PKCE URL builder, sanitization + XSS corpus, query grammar, IMAP builders/sync planner, PST mapping/planner, smart sorting, zod schemas | **done** | 115 unit/component tests; coverage 87% lines; lint boundary passes |
| M2 | Mock OAuth/IMAP/SMTP, auth flows, vault | **done** | OAuth integration (4), SASL payload assertion, vault round-trip + no-plaintext test |
| M3 | IMAP sync/cache, UIDVALIDITY, IDLE, actions, move + undo + fallback | **done** | MailService integration includes socket-drop reconnect and fallback polling |
| M4 | UI shell, virtualized list, sandboxed viewer, image policy, search | **done** | Component + E2E; viewer has no Node/bridge/scripts; CSP asserted |
| M5 | Compose, drafts, attachments, SMTP send | **done (partial)** | Send tested E2E + integration; local draft autosave; rich text/server draft sync not built |
| M6 | PST attach/import, archive.db, utility process | **done (partial)** | 9 PST integration tests with fake reader; real-file parsing unverified; detach/index/upload missing |
| M7 | LLM + smart sorting UI | **done (partial)** | LLM integration 5 tests; sorting unit/integration; rules/follow-up/bulk subscription actions missing |
| M8 | Hardening + performance | **done (partial)** | Source-scan invariants, security E2E, measured fixtures; per-budget fps/memory not profiled |
| M9 | Packaging, updater, CI, report | **done (partial)** | NSIS built, packaged app launched; updater not tested against a feed; CI file committed but unrun |

## Working checks

```powershell
npm run verify       # lint + types + coverage + integration + build + E2E
npm run perf         # measured fixtures (search, classify, suggest)
npm run package      # NSIS installer in release/
```

## Blockers / limitations recorded

1. **Real provider OAuth** cannot be exercised without user-supplied client IDs and interactive
   consent (marked `unverified-environment`).
2. **Real PST files** are now partially verified: a read-only scan of a real 23 MB Unicode
   PST (5,791 items) confirmed format detection, counts, search-folder skipping and partial-read
   warnings. Importing that file end-to-end and large-file streaming still need a user run.
   Logic is also covered by a deterministic fake reader.
3. **Updater** behaviour against a real feed is untested. Publishing is disabled (`publish: null`); update-restart draft protection and Electron fuses are implemented and packaged.
4. `mailto:` handler registration was not built (Should/optional).
5. **Visual design** was verified in the running app but not with a formal design review.
6. Message cache and imported archives are unencrypted at rest (documented decision).
7. Real-PST import measured at ~20 messages/sec (5,772 messages in 4 m 48 s).
8. IDLE reconnect/backoff and a 5-minute INBOX fallback poll are implemented; real-provider socket
   drops and long-running reconnect behavior remain `unverified-environment`. Corrupt-cache
   backup/recovery, cache-cap enforcement and stale-message reconciliation are now automated.
   PST worker memory/heartbeat limits are automated; real hostile PST files remain unverified.
9. Bulk move and PST import cancellation are implemented for PST; bulk-move cancel is not.
10. Generic IMAP/SMTP password accounts are verified against the local mock servers; real
    third-party provider hosts, app-password policies and STARTTLS quirks remain
    `unverified-environment`. Real provider certificates are always verified.
11. The complete human-verification register is `docs/UNVERIFIED.md` (OAuth consent,
    real PST files, updater feed, NSIS install, real IMAP/SMTP quirks, CI runner, perf
    measurements) plus the new tags / read-receipt / header-toggle / smart-view checks.
12. Local tags are implemented independently of folders/labels; AI Classify also adds the
    category as a removable tag. Read receipts (request + RFC 8098 MDN) and a full header
    toggle are implemented. Linked PSTs now expose a **Locate…** recovery path.
