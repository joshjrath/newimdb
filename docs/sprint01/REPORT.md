# Sprint 01: Foundation & global experience transformation

**Status: built and verified on isolated copies. NOT deployed; production untouched.**
Railway deploys automatically from `claude/new-session-hzjnbk`, so none of this work has been pushed. It is committed locally and delivered as a git bundle and source ZIP, awaiting your approval.

## 0. Before starting

| Check | Result |
|---|---|
| Production version | The branch head on GitHub was `b867977` (Sprint 00). Production is whatever Railway last built from it. I can't reach Railway from here, so the running commit isn't confirmed. `GET /api/backup/inventory` reports it as `deployment.commit`. |
| Freeze status | `DATA_FREEZE` defaults to on in code. Whether Railway overrides it is unverified; Data health now shows it. |
| Verified production backup | **Not confirmed.** The Sprint 00 steps 1–3 (download a full `.tar`, verify it, store it off the volume) haven't been confirmed as done. |
| Source checkpoint | Local tag `sprint01-start` on `b867977`; `pre-transformation-v1` on `7832ca6` (local only: the git proxy refuses tags). |
| Dev database | A fictional demo library (17 titles) copied to scratch space. It was never near production. |
| Baseline | Schema v24, with inventory fingerprints recorded before any change. |

**All verification used fictional data.** Nothing here proves preservation of *your* records. The deploy procedure in §11 performs that check on a copy of production before anything changes.

## 1. Implementation summary

### A. Data integrity
- **One non-destructive merge routine** (`src/lib/repo/safeMerge.ts`) for duplicates and anime franchise folding.
  - It moves everything: episodes one by one (filling gaps, combining marks), reviews, lists, rankings, tiers, boards, release-year ranks, watchlist, arcs, aliases, rewatches, import records, tags, companions and genre choices.
  - Differing values stay on the kept title. The other value is recorded in `merge_log` with a full snapshot of the removed entry, and can be switched in (and back) from Data health.
  - A preview runs the merge and rolls it back.
- **Duplicates:** only groups linked by a shared id are "certain" and eligible for automatic merging. Name/year matches are suggestions, previewed and merged one at a time.
- **Franchise grouping** uses the same routine. A film's own rating becomes a movie part; lists and rankings follow the series.
- **Clean-up** can no longer delete episodes or seasons you've marked (watched, skipped, rated, filler, favourite, solo/together, dated), or seasons a folded title points at.
- **Automatic status** never overrides a status you picked, even at 100%.
- **JSON backup v2:** now complete (lists, boards, arcs, views, locks, aliases, all people, dismissals, import history, job switches). Restore keeps every relationship; v1 files still restore.
- **Background jobs:** a switch and status line for each. Destructive ones stay frozen.
- **Security:**
  - Fixed the login open redirect (`/\evil.com`). Covered by unit and e2e tests.
  - The login throttle now keys on the proxy-added address, with a global backstop.
  - `/api/health` disk figures are owner-only.
  - Added "sign out everywhere else".
  - The error page no longer says "send this to Claude".
  - `npm audit fix`: non-breaking updates applied.

### B. Multi-media architecture
A capability registry covers seven kinds (`docs/architecture/MEDIA_KINDS.md`). Movie, TV and anime are live; game, book, manga and comic are described but hidden until they have real storage. There are no placeholder departments.

### C. Design system and visual transformation
- **Tokens, glass surfaces and editorial serif type** (`docs/architecture/DESIGN_SYSTEM.md`).
- **Adaptive artwork theming:**
  - The browser samples the poster and applies contrast protection (≥ 4.5:1).
  - Results are cached server-side.
  - The category colour is the fallback theme.
  - Semantic colours stay fixed.

### D. Shell, navigation and Home
- **Department rail:** Home, Library, Discover, Calendar, Collections, Rankings, Insights, Studio.
- **Top bar:** global search (⌘K / Ctrl+K / "/") and quick add.
- **Phone bottom bar:** Home, Library, Search, Discover, More.
- **Routes:** all existing URLs are unchanged.
- **Home** is a real page built from library data:
  - continue watching, with one-tap episode logging and undo;
  - on air, coming up, and on this day;
  - picks and recently watched;
  - a year snapshot that falls back to last year early in January.

### E. Libraries and title hubs
- **Libraries:** every filter, sort, selection, bulk action, tag, genre and companion filter is intact. Added:
  - an active-filter summary with one-tap removal;
  - a "More filters" fold;
  - a quick-actions sheet on every card.
  - Poster wall, big posters and list layouts remain.
- **Title hub:**
  - artwork backdrop and adaptive accent;
  - inline rating, status, watch date and where, with undo.
  - The episode heatmap and its editing are untouched.

### F. Departments
- **Insights** has time ranges (30/90 days, this year, last year, all time) with a plain-language summary.
- **Studio → Data health** is new: merge history and conflicts, duplicates, jobs, devices.
- **Rankings, Collections, Calendar, Discover and Settings** were re-dressed by the design system, not restructured (see §9).

### G. Phones
- 44px touch targets.
- No hover-only controls.
- Sheets open from the bottom.
- Panels shrink instead of clipping; jobs display as cards.

## 2. Data integrity report

| Risk from the audit | Fixed by | Test |
|---|---|---|
| Destructive duplicate merging | certain-only automatic merging; safe merge; preview | `duplicates.test.ts`, `safeMerge.test.ts` |
| Episode assessments/relationships lost in merges | per-episode merge plus relationship moves; conflicts recorded | `safeMerge.test.ts` |
| Destructive franchise grouping | folding through the safe merge | `safeMerge.test.ts` (franchise case) |
| Clean-up deleting flagged episodes | `PERSONAL_ASSESSMENT` guard; aliased seasons protected | `cleanup.test.ts` |
| Incomplete JSON backup | v2 sections | `jsonBackup.test.ts` (fingerprint-identical round trip) |
| Relationship-breaking restore | links captured and re-linked | `jsonBackup.test.ts` (links made after the backup survive) |
| Ambiguous provider matching | name-only matches never auto-merge; `media_external_id` index | `duplicates.test.ts` |
| Auto status overwriting manual choices | manual check comes first | `status.test.ts` |
| Background jobs modifying personal records | freeze plus per-job switches | `freeze.test.ts` |

Conflicts are never silently discarded. They're visible and reversible in Studio → Data health.

## 3. Migration report
- **Migration 25** is additive:
  - 4 new tables, 2 indexes;
  - a backfill into a new table;
  - no existing table or column touched.
- **Recovery:** an automatic snapshot is taken first. The reverse SQL is in RECOVERY.md §9.
- **Tested on an isolated v24 copy** (fictional):
  - schema 24 → 25;
  - integrity `ok`, 0 foreign-key violations;
  - 7 provider ids backfilled;
  - **personal records IDENTICAL**: every fingerprint matched, not just counts.
- **Snapshot check:** the automatic pre-migration snapshot is identical to the original.
- **Permanent regression test:** `tests/migration25.test.ts` builds a real v24 library, migrates it and compares fingerprints.

## 4. Before/after data comparison

Run on fictional copies with `scripts/inventory.ts --compare`:

| Comparison | Result |
|---|---|
| v24 baseline vs migrated v25 | Personal records identical |
| v24 baseline vs auto-snapshot | Personal records identical |
| JSON v2 export → restore into an empty library | Personal records identical (test) |
| JSON v2 merge-restore over the same library | Personal records identical (test) |

## 5. Backup and recovery verification (fictional copy)
- **Full backup:** `scripts/full-backup.ts` on the migrated v25 copy, then `scripts/verify-backup.ts --into <empty> --against inventory-after.json`:
  - all 37 tables byte-identical;
  - personal records identical;
  - **ALL CHECKS PASSED**.
- **Production:** no production backup has been verified in this sprint (see §0).

## 6. Architecture changes
- **New modules:**
  - `src/lib/repo/safeMerge.ts`, `src/lib/jobs.ts`, `src/lib/media/kinds.ts`, `src/lib/nav.ts`;
  - `src/lib/palette.ts`, `src/lib/posterSrc.ts`, `src/lib/safeRedirect.ts`;
  - `src/lib/repo/home.ts`, `src/lib/repo/periods.ts`.
- **New routes:**
  - API: `/api/merges`, `/api/merges/[id]`, `/api/jobs`, `/api/palette`, `/api/auth/sessions`;
  - pages: `/` (Home), `/studio/health`.
- **Changed:**
  - `duplicates.ts`, `franchise.ts`, `episodeSync.ts`, `episodes/repair.ts`, `autoStatus.ts`, `backup.ts`, `rewatches.ts`;
  - `inventory.ts` (new domains `mergeHistory` and `jobSettings`; solo count fixed; new volatile tables);
  - `episodes/sync.ts` (jobs through `runJob`), `auth.ts`, the login page.
- **Dependency added:** `@fontsource-variable/fraunces`.

## 7. Screenshots
`screenshots/compare/*.jpg` in the export: before (`sprint01-start`) next to after, for 13 pages × desktop, tablet and phone. Raw images are in `screenshots/before` and `screenshots/after`.
- Both versions ran on the same fictional library. Its **poster artwork is synthetic** (generated abstract images), because the demo data has none.
- There were no browser errors on either version.

## 8. Test results
- **Unit/integration (vitest):** all pass (see `test-results.txt`).
- **End-to-end (Playwright against a production build):** 12/12 pass. Covers:
  - auth and leak checks, cross-origin refusal;
  - Studio editing; episode rating in the grid; anime structure;
  - phone no-horizontal-scroll on 13 pages;
  - the open redirect;
  - home episode logging with exact undo;
  - inline rating with undo;
  - the command palette;
  - Data health.
- **Other:** `tsc --noEmit` clean; `next build` succeeds.
- **Found and fixed during QA:**
  - a server-render crash (`posterSrc` imported from a client module);
  - a long-standing half-star display bug in the editable star input (4.5 looked like 5).

## 9. Limitations (honest)
- **Verification scope:** everything was verified on fictional data only. Production preservation is checked during the deploy (§11).
- **Departments restyled, not restructured:** Rankings, Collections, Calendar, Discover and Settings keep their layouts.
- **No department pages yet** for Queue, Together, Diary, Services or Assistant. They're hidden, not faked.
- **No new media kinds:** games, books, manga and comics need the `media` table rebuild (Sprint 02, with your approval).
- **Artwork theming** only appears for titles with posters. The palette is computed in your browser on first view.
- **Job status** is kept in memory since the server last started.
- **Home performance:** Home computes show sections for TV and anime on each load, like the library page does. That's fine for thousands of titles, but not profiled on a very large library.
- **`npm audit`:** 2 advisories remain (postcss via next). The fix is a major Next.js upgrade (16), deferred as a breaking change.
- **Tags:** git tags (`sprint01-start`, `sprint01-complete`) exist only locally and in the bundle, because the proxy refuses tags.
- **Freeze:** destructive automation stays frozen. Lifting it is a separate decision after deploy.

## 10. Stable checkpoint
The local tag `sprint01-complete` marks the final commit. It's included in `specular-sprint01.bundle`.

## 11. Proposed safe deploy and rollback

**Precondition: you approve.** Then:

1. **Back up production first (Sprint 00 §2).** Download the full `.tar`, run `npm run backup:verify -- <tar> --against <inventory.json>`, and store it off Railway. Also save `GET /api/backup/inventory` as `before.json`.
2. **Rehearse on a copy of your data.**
   - Restore that `.tar` into an empty folder.
   - Run this commit on it with `DATA_DIR=<folder> DATA_FREEZE=on`.
   - Open Home, a few title pages and Data health.
   - Run `node scripts/inventory.ts <folder>/watch.db --compare before.json`. It **must** say "Personal records: IDENTICAL". If it doesn't, stop.
3. **Deploy.** Push `claude/new-session-hzjnbk`; Railway builds and deploys. The app copies the database to `backups/…before-schema-25.db`, then applies migration 25. Keep `DATA_FREEZE` unset or `on`.
4. **Verify live.** Save `/api/backup/inventory` as `after.json` and compare it with `before.json`. It must be identical. Then spot-check your real titles.
5. **Wait before unfreezing.** Leave the freeze on. Review Data health; lifting the freeze (job by job) is a separate approval.

**Rollback** (any step fails):
- **Code only:** in Railway, redeploy the previous deployment (`b867977`). The v25 tables are ignored by the old code, because it only runs migrations up to 24 and never touches unknown tables.
- **Data:** stop the app and restore `backups/…before-schema-25.db`, or the Sprint 00 `.tar` (RECOVERY.md §3), then verify with `--compare before.json`.
