# Sprint 05 report: Personal Entertainment Intelligence, Ecosystem Integration, Advanced Experiences and Production Readiness

**Deployment status: not authorised, not done.**
- Nothing was pushed to `claude/new-session-hzjnbk` on GitHub (the branch Railway deploys).
- Nothing was deployed.
- No production data was read, changed or migrated.
- No live Ecosystem Bridge connection was enabled.
- Every data result below comes from fictional or synthetic data.

The production version ("b867977, schema v24") is **as reported to me and not verified**.

Build base: `sprint04-complete` (a6bc88c, schema v33). Final tag: `sprint05-complete` (schema v35).
The sprint has 60+ local commits, touching 303 files (+28.3k / −0.9k lines).

## What was built
The full inventory is in `FEATURES.md`; the honest gaps are in `LIMITATIONS.md`.

### §1 Corrections
- **Offline sync (1.1):**
  - A replayed op now gets its *real* recorded outcome. "Duplicate" only ever means "already
    applied"; before, a rejected op was reported as duplicate and the device dropped the unsaved
    work.
  - Targets are pinned and versions checked. Unversioned edits become conflicts instead of
    overwriting.
  - Nothing is discarded silently: queued ops never expire, and discarding needs confirmation.
  - Export before clearing; sign-out protection (warn, export, then clear caches and the queue).
  - Sync receipts are backed up and never pruned.
- **Bridge permissions (1.2):**
  - Scope, status and relay are rechecked in the same transaction that claims an event for
    sending.
  - Revoking cancels queued events (shown as cancelled).
  - Revoked imports stop influencing anything; you choose whether to keep, hide or delete them.
- **Bridge reliability (1.3):**
  - Durable checkpoints are kept separate from pagination cursors.
  - Change-log feeds (v2) cover old edits, removals and reorders.
  - Every event gets a per-event acknowledgement (id, payload hash, outcome); a bare 2xx is no
    longer delivery.
  - Reused ids are detected.
- **Integration security (1.4):**
  - Outbound requests go only to an approved host over HTTPS, with DNS pinned and private or
    rebinding addresses refused.
  - No redirects, a 10 s timeout and a 64 KB cap.
- **Remaining limitations (1.5):** documented in `LIMITATIONS.md`.

### §2–§9 New experiences
- **Entertainment Time Machine (§2):** day/week/month/year/lifetime timelines built only from dates
  already stored in your records. Each entry is labelled recorded, derived (with how),
  correction, retrospective or "rating as of now". Periods before records begin are shown as
  unknown, not empty.
  - Compare periods, "this time in past years", taste evolution and franchise timelines.
  - An append-only history that records from now on and never back-fills.
- **Rating intelligence (§3):**
  - Distributions, criteria associations, first watch vs rewatch.
  - You vs the audience, one provider at a time. Only scores whose source is known are used
    (provenance live or file). Fixture and mock scores are excluded, and nothing is invented.
  - Forecasts on recommendations are labelled and never saved as ratings.
- **Drafts, tournaments and matchups (§4):**
  - Snake or linear drafts, with templates.
  - Single-elimination tournaments with an optional round-robin group stage, manual or random
    seeding, undo, a full log, and a stage-by-stage view on phones.
  - Matchups with labelled factors and an opinion disclaimer.
  - None of these ever writes your ratings, rankings or awards; applying a result is always a
    separate, previewed step.
- **Journal (§5):** private by default; a safe Markdown subset; links to any record; honest date
  precision; revisions; attachments. Only excerpts you approve one by one go to Ash HQ.
- **Profile (§6):**
  - Private by default; a revocable unlisted link (stored hashed); optional public `/u`.
  - A field-by-field public projection; noindex and no-store.
  - Tested by a browser with no cookies.
- **Ecosystem Bridge (§7):**
  - Ash HQ free-time windows can add an optional planner hint (nothing written to a calendar).
  - Specular HQ sees approved research and franchise context as suggestions, with no assignments,
    schedules or publishing. Its requests show as separate work items, never mixed into your
    data.
  - No relay between the two apps. Every integration is disabled until you authorise it, and
    both counterparts are synthetic mocks (`BRIDGE_STATUS.md`).
- **Unified Assistant (§8):** 12 new question kinds covering the Time Machine, ratings,
  tournaments, the journal and the bridge. It runs locally with no external AI service.
- **Anime and universe (§9):** a "You and this universe" panel, franchise insights, franchises to
  explore, and a spoiler-aware universe view.

### §10–§12 Platform and experience
- **iOS / web app (§10):**
  - A safe-area layout, a 5-item phone tab bar with a More sheet, and one-tap next episode.
  - Offline sync corrections.
  - Passkeys reviewed (challenge, origin and counter rules; password always kept).
  - **Not verified on Safari or a real device:** see `IOS_COMPATIBILITY_REPORT.md`.
- **Navigation, design, Home and search (§11):**
  - 10 departments; the Capture button docks in the top bar on desktop and in the tab centre on
    phones.
  - Home memories and milestones; saved layouts are versioned and never rearranged.
  - Styled error pages; search covers journal, tournaments and drafts.
  - Spoiler settings: "I finished this", adaptation reveal, show rated characters.
- **Imports, metadata and health (§12):**
  - Import fingerprints: the same file twice is a no-op, across 8 formats.
  - Metadata refresh never overwrites your corrections.
  - **Library health** runs 9 checks and never deletes anything. You can dismiss findings or
    reattach orphans, with undo.

### Bugs found and fixed during integration and verification
1. JSON backups dropped rows whose parent record was gone (a Sprint 04 bug). Those rows are now
   kept and listed in health.
2. Year-only release dates broke restore.
3. External ids lost their original "added" time on restore.
4. The inventory crashed on a pre-v35 library.
5. Restore wrote fake history entries; it now restores silently.
6. Recently Deleted entries could be restored onto re-used ids; this is now refused.
7. The public profile's robots check built a URL from the request's Host header (a server-side
   request forgery vector). It now calls loopback.
8. Recommendations refreshed automatically with `BACKGROUND_JOBS=off`.
9. The tournament prefill crashed (variable used before declaration).
10. `.gitignore` was hiding a source folder (`src/components/s5/data`).
11. The phone update card covered the tab bar.
12. The lifetime Time Machine returned a 500 error on an older-format taste snapshot.
13. A search cancelled mid-response crashed the command palette to the error page (intermittent).
14. On Devices, a conflict settled on this device stayed listed as waiting until a reload.
15. Taste DNA was wider than a 390 px phone screen, because screen-reader labels escaped its
    scroll box.
16. Identical toasts stacked over the bracket on phones.
17. Sync history labelled cancelled events "sent". The palette always showed ⌘K, even on non-Mac
    devices.
18. The planner treated a later start date as "today" and dropped time already past tonight from
    it (a Sprint 04 bug; the test only failed after 20:00). It is fixed, and a clock-pinned
    regression test was added.

## Verification (actually executed)

| Check | Result |
|---|---|
| TypeScript | 0 errors |
| Unit and integration (vitest) | **1,009 passed**, 0 failed (Sprint 04: 713) |
| End to end (Playwright Chromium, production build) | **89 passed, 0 failed, 1 skipped** (no WebKit), 90 tests in the final run on the final code. All of workflows **A–K** are covered (`TESTING_REPORT.md`). |
| Bridge contract tests | 62 / 62 |
| Production build | succeeds |
| `npm audit` | 0 vulnerabilities; no new runtime dependencies |
| Migration v24 → v35 direct, and stepped through every sprint's own code | row-by-row **identical**; direct and stepped results identical to each other |
| Migration v29 → v35 (56 uploads), v33 → v35 demo, v33 → v35 large (6,002 titles, 280,626 rows) | ALL PASS |
| Interrupted migrations (injected failures in 34 and 35; SIGKILL at 5 points) | the library is always left at a consistent earlier version and completes on the next start |
| Full backup → isolated restore (58 uploads byte-identical), logical round trips, rollback to Sprint 04 code, restore of the large library, UI access after restore | ALL PASS |
| Server performance (6,002 titles) | Sprint 05 views 0.1–182 ms; Library health 419 ms |
| Browser performance | new pages 51–529 ms to DOMContentLoaded on localhost |
| Screenshots | **348** (desktop 115, tablet 115, phone 118) plus 4 recordings, fictional demo data, 0 page errors, nothing left uncaptured; `SCREENSHOT_INDEX.md` |

**Not verified:**
- Your real data: no production backup, restore or rehearsal (no access; not authorised).
- Safari and WebKit, or any physical iPhone/iPad: phone checks are Chromium emulation.
- Real Ash HQ and Specular HQ: synthetic counterparts only.
- Live third-party providers.

## Documents (`docs/sprint05/`)
- **Core:** `README.md` (package), `REPORT.md`, `FEATURES.md`, `ARCHITECTURE.md`, `LIMITATIONS.md`.
- **Data:** `DATA_PRESERVATION_REPORT.md`, `MIGRATION_REPORT.md`, `BACKUP_RESTORE_REPORT.md`,
  `DEPLOYMENT_CHECKLIST.md`.
- **Quality:** `SECURITY_REVIEW.md`, `PERFORMANCE_REPORT.md`, `IOS_COMPATIBILITY_REPORT.md`,
  `TESTING_REPORT.md`, `USER_EXPERIENCE_REVIEW.md`, `SCREENSHOT_INDEX.md`.
- **Features:** `ENTERTAINMENT_TIME_MACHINE.md`, `RATING_INTELLIGENCE.md`,
  `DRAFTS_AND_TOURNAMENTS.md`, `JOURNAL.md`, `PROFILE_AND_SHARING.md`, `SPOILER_ARCHITECTURE.md`,
  `OFFLINE_SYNC.md`, `FEATURES_ASSISTANT.md`.
- **Bridge:** `ECOSYSTEM_BRIDGE_SPEC.md`, `INTEGRATION_ARCHITECTURE.md`, `API_CONTRACTS.md`,
  `PERMISSION_MATRIX.md`, `BRIDGE_STATUS.md`, `BRIDGE_SECURITY_REVIEW.md`,
  `COORDINATION_REQUIREMENTS.md`.
- **Setup:** `OWNER_SETUP_GUIDE.md`.
- **Verification outputs:** `verification/`.

## Before any deployment
Follow `DEPLOYMENT_CHECKLIST.md` in order. In short:
1. Start a maintenance window by stopping the app entirely: Railway start command
   `sleep infinity`. `DATA_FREEZE` alone is **not** a write lock.
2. Inside `railway ssh`:
   - confirm the deployed commit, the database location and the schema;
   - take the backup set with `scripts/rehearse/server-backup.sh`: a full backup, the inventory,
     checksums for uploads and existing backups, and a raw copy of the volume including every
     existing backup. It goes into `preserved/` on the persistent volume; nothing relies on `/tmp`.
3. Download it with `railway volume files download`, check it, and keep two encrypted, verified
   copies.
4. On your computer, run `scripts/rehearse/production-rehearsal.sh`. It is isolated (no Railway
   variables, no network, loopback servers) and covers:
   - restoring the backup;
   - direct and stepped v24 → v35 migration;
   - comparing every record;
   - checking uploads;
   - opening the Sprint 05 app;
   - a rollback to `b867977`, opened in the old app.
5. Present `SUMMARY.txt`. It holds no titles, notes or values.

The rollback order is fixed (section G): stop writes, preserve the migrated database, restore the
verified pre-migration database, and only then let the old version start. Both releases rotate
old automatic backups out of `backups/`; the backup set preserves every one of them first.

Then, and only with your **separate explicit approval**, push the branch. Approval of the backup
and rehearsal is not approval to deploy.
