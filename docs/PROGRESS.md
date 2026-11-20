# SimpleMail — Progress

Updated: 2026-11-20. This file is the resumable checklist for the build.

## Environment (audited)

- Windows 11 x64, Node 23.11.0, npm 11.16.0, MSVC 2022, Python 3.13, npm registry reachable.
- Electron 45.2.3, better-sqlite3 13.0.3 rebuilt for the Electron ABI.
- Interactive desktop session available; Playwright Electron E2E runs here.
- Verified here: unit, integration, E2E, packaged app launch, NSIS build.
- Manually confirmed 2026-11-15: older-mail backfill and list pagination against Gmail and
  additional real IMAP accounts; real SMTP send/Sent copy/auth refresh; NSIS install, in-place
  upgrade and uninstall; and real locked/encrypted/corrupt/mid-import-removed PST failures.
- Not verified here: Microsoft/Google consent flows beyond the accounts already used, other real
  IMAP provider quirks, code signing, GitHub Actions runners, and SmartScreen/permission prompts
  (manual testing did not trigger them). Large real PST scan/import is now partially verified
  (see M6).

## Milestones

| # | Scope | Status | Evidence |
|---|---|---|---|
| M0 | Env audit, scaffold, strict TS, ESLint boundary rules, native rebuild, fixtures, test harness | **done** | `npm run verify`; `better-sqlite3` loads in dev and packaged app |
| M1 | `shared/` core: token state machine, PKCE URL builder, sanitization + XSS corpus, query grammar, IMAP builders/sync planner, PST mapping/planner, smart sorting, zod schemas | **done** | 115 unit/component tests; coverage 87% lines; lint boundary passes |
| M2 | Mock OAuth/IMAP/SMTP, auth flows, vault | **done** | OAuth integration (4), SASL payload assertion, vault round-trip + no-plaintext test |
| M3 | IMAP sync/cache, UIDVALIDITY, IDLE, actions, move + undo + fallback | **done** | MailService integration includes socket-drop reconnect and fallback polling |
| M4 | UI shell, virtualized list, sandboxed viewer, image policy, search | **done** | Component + E2E; viewer has no Node/bridge/scripts; CSP asserted |
| M5 | Compose, drafts, attachments, SMTP send | **done** | Send tested E2E + integration; To/Cc/Bcc, plain-text signatures, local + server draft autosave. Rich text is deferred by decision. |
| M6 | PST attach/import, archive.db, utility process | **done (partial)** | 9 PST integration tests with fake reader; real 1.6 GB Unicode scan, 6,205-message folder import at ~230 MB peak, and a packaged-app 854-message/11-folder import with Inbox 695 (0 failed, 0 duplicates); detach/locate done; attached indexing and upload deferred |
| M7 | LLM + smart sorting UI | **done** | LLM integration 5 tests; sorting unit/integration; inline rules, unsubscribe follow-up and per-sender subscription actions covered by component/integration tests |
| M8 | Hardening + performance | **done (partial)** | Source-scan invariants, security E2E, measured fixtures; per-budget fps/memory not profiled |
| M9 | Packaging, CI, report | **done** | NSIS built, packaged app launched; in-app updates removed in favour of manual deployment; GitHub Actions `windows-latest` run [44682453590](https://github.com/Code24x7-R/simplemail/actions/runs/44682453590) green across all five jobs |

## Working checks

```powershell
npm run verify       # lint + types + coverage + integration + build + E2E
npm run perf         # measured fixtures (search, classify, suggest)
npm run package      # NSIS installer in release/
```

## Blockers / limitations recorded

1. **Real provider OAuth** cannot be exercised without user-supplied client IDs and interactive
   consent (marked `unverified-environment`).
2. **Real PST files** are now partially verified: read-only scans of real 1.6 GB/1.8 GB Unicode
   PSTs and packaged-app imports of a 6,205-message folder and an 854-message/11-folder archive
   succeeded (0 failed, 0 duplicates; Inbox 695 opened). Real locked/encrypted/corrupt/
   mid-import-removed failures were confirmed on 2026-11-15. ANSI is accepted but flagged as
   less-tested; our real sources are Unicode. Real cancel/resume and archive inline-image
   rendering were verified on 2026-11-20. Logic is also covered by a deterministic fake reader.
3. **In-app updates were removed.** A new package is deployed manually. Electron fuses and the packaged smoke test remain. NSIS install/upgrade/uninstall is manually confirmed.
4. `mailto:` handler registration was not built (Should/optional).
5. **Visual design** was verified in the running app but not with a formal design review.
6. Message cache and imported archives are unencrypted at rest (documented decision).
7. Real-PST import measured at ~20 messages/sec (5,772 messages in 4 m 48 s).
8. IDLE reconnect/backoff and a 5-minute INBOX fallback poll are implemented; long-running
   real-provider reconnect cycles remain WIP (`UV-MAIL-03`). Corrupt-cache backup/recovery,
   cache-cap enforcement and stale-message reconciliation are automated. PST worker
   memory/heartbeat limits are automated and real hostile PST cases are manually confirmed.
9. Bulk move and PST import cancellation are implemented for PST; bulk-move cancel is not.
10. Generic IMAP/SMTP password accounts are verified against the local mock servers. Real SMTP
    send/Sent/auth-refresh is manually confirmed; other real IMAP providers, app-password
    policies and STARTTLS quirks remain `unverified-environment`. Certificates are always verified.
11. The complete human-verification register is `docs/UNVERIFIED.md` (OAuth consent,
    real PST files, NSIS install, real IMAP/SMTP quirks, perf measurements) plus the new
    tags / read-receipt / header-toggle / smart-view checks. The CI runner is now verified.
12. Local tags are implemented independently of folders/labels; AI Classify also adds the
    category as a removable tag. Read receipts (request + RFC 8098 MDN) and a full header
    toggle are implemented. Linked PSTs now expose a **Locate…** recovery path.
13. Background new-mail badge, taskbar flash and optional generated chime are implemented
    (`UX-08`); the real Windows overlay/audio behavior is in `UV-NOTIFY-01`.
