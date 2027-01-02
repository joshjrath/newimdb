# Sprint 05 testing report

Each item below is marked with one of three labels:
- **Executed:** actually run in this sandbox, with output in `verification/`.
- **Code review:** read and reasoned about, not executed.
- **Proposed:** not possible here (for example, a real iPhone) and listed for later.

## Totals (all executed, final code)

| Suite | Result | Output |
|---|---|---|
| TypeScript (`tsc --noEmit`) | 0 errors | `verification/tsc.txt` |
| Unit and integration (vitest) | **1,009 / 1,009 passed**, 103 files (Sprint 04 report: 713) | `verification/vitest-full.txt` |
| Bridge contract tests (s4-bridge, s5-bridge, s5-bridge-net) | 62 / 62 passed | `verification/bridge-contract-tests.txt` |
| End to end (Playwright Chromium, production build) | **89 passed, 0 failed, 1 skipped** (90 total, final run on the final code, including the new Workflow C test) | `verification/e2e-results.txt` |
| Production build (`next build`) | exit 0 | — |
| `npm audit` | 0 vulnerabilities | `verification/npm-audit.txt` |
| Migration rehearsals (10 kinds) | all passed | `verification/migration-*.txt`, `MIGRATION_REPORT.md` |
| Backup and restore (full with uploads, logical, rollback, UI access) | all passed | `verification/restore-*.txt`, `BACKUP_RESTORE_REPORT.md` |
| Performance (server and browser) | measured | `verification/perf-*.json`, `PERFORMANCE_REPORT.md` |
| Route crawl (78 routes, 3 viewports) | 0 failing | `USER_EXPERIENCE_REVIEW.md` |

The one skipped e2e test is "WebKit engine (only if a Playwright WebKit build is installed)". WebKit
isn't installed in this environment, and installing it was not allowed. **No Safari or WebKit
testing happened.** The phone-sized runs are Chromium emulation (viewport, touch, user agent) and
are labelled that way everywhere.

## Required workflows (§15)

| Workflow | Where | What is asserted | Status |
|---|---|---|---|
| **A** Offline activity | `e2e/s5-sync.test.mjs` A1–A4; `tests/s5-sync*.test.ts` | A1: an interrupted sync (server applied, reply lost) is retried and results in exactly one record. A2: two devices conflict; the conflict stays until you resolve it. A3: an expired session keeps the queue. A4: sign-out warns you, offers an export, then clears the device. | Executed |
| **B** Time Machine | `e2e/s5-history.test.mjs`; `tests/s5-history.test.ts` | Complete a title and change its rating: the current rating is exact, the change shows at its real time, and nothing is invented before the first record. | Executed |
| **C** Anime franchise | `e2e/s5-workflows.test.mjs` (new, full path); `e2e/s5-profile.test.mjs` C/C2 (journal UI and excerpt approval) | Explore the franchise, record progress, see a spoiler-safe character (the episode-10 character never appears in HTML), rate it, add a moment and a linked journal entry; check on a phone-sized (Chromium) viewport. | Executed |
| **D** Tournament | `e2e/s5-play.test.mjs` (desktop and 390 × 844); `tests/s5-play.test.ts` | Character draft, then a tournament, winners, undo, reload; history intact; a hidden character is never offered; stage view on a phone. | Executed |
| **E** Profile | `e2e/s5-profile.test.mjs` E0–E6 | Share selectively through an unlisted link. A browser with no cookies sees only what was shared. Direct URLs and guessed tokens are refused. Revoking works immediately. noindex. | Executed |
| **F** Ash HQ leisure planning | `tests/s5-bridge.test.ts`; `e2e/s5-bridge.test.mjs` F | A short window suggests an episode, a long one a film; nothing is written to a calendar; revoking stops it at once; time zones are handled. Synthetic counterpart only. | Executed |
| **G** Specular HQ research | same, G | Suggestions only: no assignment, schedule or publishing; no personal data. | Executed |
| **H** Bridge interruption and historical changes | `tests/s5-bridge.test.ts` §1.3 | Interrupt and resume from the durable checkpoint; old edits, removals and reorders arrive as changes; reused ids are detected. | Executed (unit/integration level) |
| **I** Permission revocation | `tests/s5-bridge.test.ts` §1.2; `e2e/s5-bridge.test.mjs` I | Revoking cancels queued events; they're shown as cancelled and never sent. | Executed |
| **J** Data restoration | `tests/s5-data-backup.test.ts`; `scripts/rehearse/*` | A full archive restores uploads byte for byte; logical round trips keep fingerprints identical; a second restore is a no-op; Recently Deleted is kept safe; rolling back to Sprint 04 code works. | Executed |
| **K** iOS compatibility | `e2e/s5-mobile.test.mjs` (375, 390, 430, 820 and 1180 widths); `e2e/s4-device.test.mjs` | Layouts have no sideways scroll, and Workflow K (add, mark an episode, rate, capture) works on a phone viewport. **Chromium emulation only.** | Executed (emulation); **Proposed:** real iPhone/iPad Safari via the checklist in `IOS_COMPATIBILITY_REPORT.md` |

## Intentional changes to existing tests
No existing test was removed, skipped or weakened. Four assertions changed because the behaviour
was deliberately corrected:

1. `e2e/s4-device.test.mjs`: replaying a **rejected** op now returns `rejected` with the same
   message, not `duplicate`. This is the §1.1 bug fix: "duplicate" used to make a device mark
   unsaved work as synced.
2. `e2e/s4-device.test.mjs` and `e2e/s4-workflows.test.mjs`: the offline chip's wording changed
   from "1 waiting" to "1 saved on this device" / "1 not yet on the server". Each change has a
   comment in the test.
3. `tests/s4-bridge.test.ts`: the Specular HQ scope list gained `research_request` and
   `content_context` (new §7 imports), and the fake counterpart now returns the per-event
   acknowledgement. A bare 2xx no longer counts as delivery (§1.3).
4. `tests/sprint04Records.test.ts`: the fixture builder moved to `tests/helpers/sprint04Library.ts`
   so Sprint 05 tests can reuse it. It still has 7 tests and the same assertions.

5. `tests/s4-remed-planner.test.ts`: **one test added, none changed.** Two of its assertions
   failed when run after 20:00. This exposed a real planner bug (a later start date lost time
   already past today), which is now fixed. The new test pins the clock to 21:30, and it fails on
   the old code.

## New suites this sprint
The counts are vitest test cases:
- **Sync:**
  - `s5-sync`: 21
  - `s5-sync-queue`: 12
  - `s5-sync-sw`: 6 (runs the real `sw.js` in a sandbox)
  - `s5-sync-auth`: 15 (passkeys and sessions)
- **Bridge:** `s5-bridge` 32 and `s5-bridge-net` 7 (SSRF, DNS rebinding, redirects, timeout, size)
- **Time Machine and intelligence:**
  - `s5-history`: 15
  - `s5-intel`: 10
  - `s5-assistant`: 21
- **Play:** `s5-play`: 32
- **Journal and profile:**
  - `s5-journal`: 13
  - `s5-journal-xss`: 31
  - `s5-profile`: 9
- **Data:**
  - `s5-data-backup`: 13
  - `s5-data-imports`: 13
  - `s5-data-health`: 5
- **UX:**
  - `s5-ux-home`: 12
  - `s5-ux-search`: 9
  - `s5-ux-spoilers`: 15
  - `s5-ux-universe`: 4

## Not executed
These are code review only, or proposed:
- **Safari and WebKit:** iOS storage eviction, the WebAuthn sheet, Web Push on an installed web
  app, the share sheet, safe areas on a notched device. Manual checklist in
  `IOS_COMPATIBILITY_REPORT.md`.
- **Real Ash HQ and Specular HQ:** those apps aren't available. Every bridge test uses synthetic
  counterparts (`BRIDGE_STATUS.md`).
- **Real production data:** no production backup, restore or rehearsal was performed (no Railway
  access, and it wasn't authorised). The exact procedure is in `DEPLOYMENT_CHECKLIST.md`.
- **Load from several concurrent users:** not applicable to an owner-only app; not tested.

## Production procedure dress rehearsal (synthetic library)
`verification/dress-rehearsal-*.txt`. The synthetic v24 volume held uploads, 9 existing backups
and a poster cache.

**Server side**
- `server-backup.sh` ran with the `b867977` checkout's own scripts. It wrote its set to
  `<volume>/preserved/` and read it back; every existing volume file was byte-identical afterwards.
- STOP guards tested: wrong commit, app running, volume not a separate disk, and a damaged
  download (caught by rehearsal step 1).
- Every `railway ssh` command in the checklist ran verbatim on a volume on its own filesystem:
  - maintenance check;
  - tool upload check;
  - backup;
  - preserved-set check;
  - manual migration: IDENTICAL, with rotated-out backups accounted for;
  - rollback restore: IDENTICAL;
  - old-code check.

**Your computer**
- `production-rehearsal.sh --set`: **22/22 steps PASS**, including:
  - the code-identity check;
  - every existing backup verified;
  - direct and stepped migration;
  - the rollback opened in the `b867977` app.

**Backup rotation**
- After rollback, three routine `b867977` snapshots pruned `backups/` from 8 to 6 files, including
  a before-schema copy.
- The preserved copies stayed intact.

This is not production verification.

## How to run
```bash
npx tsc --noEmit
npx vitest run
npm run build && node --test --test-concurrency=1 e2e/*.test.mjs
bash scripts/rehearse/run-all.sh          # migration and restore rehearsals on synthetic copies
PERF_DB=<copy>/watch.db npx vitest run -c vitest.perf.config.ts
```
