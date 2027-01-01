# Sprint 02: Complete entertainment ecosystem

**Status: built and verified on isolated copies of FICTIONAL data. NOT deployed; production untouched.**
Railway deploys automatically from `claude/new-session-hzjnbk`, so nothing from Sprint 01 or Sprint 02 has
been pushed. Everything is committed locally (tags `sprint02-*`), delivered as a git bundle and a ZIP, and
waits for your explicit approval. The pre-deploy checklist is in §9.

## 0. Starting point and constraints kept

| Item | State |
|---|---|
| Source checkpoint | `41f34f1` (Sprint 01 verified), tagged `sprint02-start`. `pre-transformation-v1` (Sprint 00 recovery checkpoint) is preserved. |
| Production | Not contacted. Its running version and freeze setting are **unconfirmed** from here (§9 step 1–2). |
| Data used | A fictional demo library (the Sprint 01 v24 baseline plus fictional games, books, manga, comics). No real records were used, invented or changed. |
| Freeze | `DATA_FREEZE` still defaults to on; destructive jobs stay frozen. |
| Ratings | The 0.5–5 scale and stored values are untouched; nothing is converted or reinterpreted. |
| Dependencies | No major upgrade, no forced update (see `SECURITY_ADVISORIES.md`). |
| External providers | Only search words are sent; no keys created, nothing purchased or registered. |

**Because all checks used fictional data, this report does not claim your production data is preserved.**
§9 performs that check on a copy of production before anything changes.

## 1. What was built, by milestone

### A. Safety
- **Fail-closed migrations.** The app copies the database and *verifies* the copy (integrity, version,
  tables, row counts) before any schema change. If the copy can't be made or verified, it stops
  without modifying the database. A database from a newer version is refused.
- **Safe table rebuild (v26).** `media` and `ranking_item` are rebuilt to allow the new kinds, keeping
  every id, index and trigger, inside one transaction with a before/after digest of every table.
  Tested including a process killed mid-rebuild.
- **Backup v3.** Every new record with stable references; merge restore never overwrites titles changed
  after the backup (unless you tick the box) and keeps the library's own newer records; v1/v2 still read.
- **Fingerprints** cover external ids and every new model (62 record kinds).
- **Conflict resolution** completed for merges; **merges across format families are refused** — a book
  and its film adaptation are related works, never duplicates.
- **Jobs.** `EPISODE_SYNC=off` now stops only the episode sync (**semantic change**, see §9);
  `BACKGROUND_JOBS=off` stops all. Each run records status, retries and the last error; Data health shows it.
- **Security advisories** reviewed: 2 remain (next → bundled postcss), fixable only by Next 16 (major).
  Deferred with the build-time-only exposure explained.

### B. Architecture
- The capability registry is the source of truth; all seven kinds are available and every screen asks it.
- Repositories per area (`src/lib/repo/eco/*`), one validated action API (`POST /api/eco`), provider
  adapters with cache/rate limit/retry/timeout/attribution/states. See `docs/architecture/ECOSYSTEM.md`.

### C. Departments
- **Games:** statuses in game words (Playing, Want to play…), playthroughs (replays), a session timer
  that survives reloads, hand-logged sessions, **playtime (recorded) kept separate from completion %
  (set by you)**, outcomes (main story, 100%, paused, abandoned), milestones/DLC/achievements with
  spoiler hiding, platforms, **ownership vs subscription** access linked to services.
- **Books:** works vs editions (hardcover, paperback, ebook, audiobook), page slider (minutes for
  audiobooks) with % of the edition, reading sessions, rereads as new runs, goals.
- **Manga & comics:** volumes, chapters, issues, collected editions with their issues, continuities
  (relaunch numbering kept separate), uncertain reading order flagged, chapter grid with bulk marking
  and undo, per-unit half-star ratings and favourites, shelves, next unread.

### D. Ratings
- Overall rating unchanged (0.5–5). Optional criteria (built-in per kind plus your own, weighted) give a
  labelled *criteria average* that never overrides it. **Rating Studio** manages criteria and scores.
- Characters: favourite, rating, role per title, spoiler-safe by first appearance.
- Rankings for every format plus boards for characters, seasons, episodes, arcs, chapters/issues,
  franchises and playthroughs. (Head-to-head is reserved for Sprint 03, not built.)

### E. Home, Library, Discover, search
- Home: continue watching / playing / reading, running timers, a hero built from what you touched last.
- Library: all seven formats, kind-specific filters (completion, platform, reading state), saved filters,
  bulk edits for every kind, progress on cards in each kind's own unit.
- Add flow and catalogue browse for games/books/manga/comics with per-provider states; universal search
  across all formats.

### F. Calendar and Queue
- Calendar: month, week, agenda, timeline. **Official releases** (with precision: "sometime in Q2 2027",
  delays keep the previous date), **your plans**, and **what you actually did** are separate layers.
  Plans can be dragged to another day or moved with an accessible "Move to date" form. ICS export
  (private notes only on request).
- Queue: priority lanes with drag reorder plus keyboard/select alternatives, "What should I do tonight?",
  backlog intelligence (nearly done, stalled, long planned), travel planner.

### G. Collections, Together, Diary, Services
- Smart collections (rule builder) and manual ones with covers, favourites and notes; franchise/universe
  hubs with your order, user vs provider relations and corrections (hide provider links, remove yours).
- Together: private spaces; **shared progress and shared ratings kept separate from personal ones**;
  old watched-with history imported only per title after a preview, keeping original timestamps.
- Diary: one view over every dated record (nothing stored twice, no double counting), date corrections
  keep the original timestamp and can be reverted.
- Services: subscriptions with cost per currency (never summed across currencies), renewals as reminders,
  ownership vs access, availability with "verified on" dates. **The app never buys, cancels or renews.**

### H. Insights, polish, spoilers, undo
- Insights per format in its own units; recorded vs estimated time labelled; goals from recorded activity.
- Spoiler shield and blurred synopses; reduced motion; mobile layouts for every new page.
- Exact undo everywhere data is removed or overwritten (the action returns *before*; restore puts it back
  with the same uid and timestamps).

## 2. Verification

| Check | Result |
|---|---|
| Type check (`tsc`) | clean |
| Unit/integration tests (vitest) | **48 files, 286 tests, all pass** |
| Production build (`next build`) | passes, no warnings |
| e2e, Sprint 01 suite (`e2e/app.test.mjs`) | 12/12 pass |
| e2e, per-format acceptance (`e2e/ecosystem.test.mjs`) | 13/13 pass: for each of the 7 formats: add (catalogue or manual) → hub → progress → session → status → rate & review → collection → queue → schedule → ranking; plus diary history, all department pages, backup v3 → restore into a new library with identical counts and ratings, phone layout |
| Migration v24 → v27 (direct) on a copy | **Personal records IDENTICAL**; `+7 externalIds` (new kind of record); list/list_item differ only by new columns with neutral defaults (old columns byte-identical) |
| Migration v24 → v25 (Sprint 01 code) → v27 (Sprint 02) on a copy | **IDENTICAL**; a verified snapshot was taken before each step |
| Original baseline file | checksum unchanged after both runs |
| Full `.tar` backup + verify (migrated copy; ecosystem demo with all 7 formats) | ALL CHECKS PASSED: manifest, integrity, 0 FK violations, 72 tables byte-identical, fingerprints identical, images present |

All of the above used fictional data.

## 2b. Found and fixed during screenshot review

- Home "Recently watched" listed titles you only planned (every new entry gets an activity time when
  created, a Sprint 00 behaviour). Now "Recent activity" shows only real activity (watched episodes,
  sessions, read units, watch dates, ratings, finished/dropped), in each kind's words. No stored value changed.
- "Next issue" jumped to a relaunch's #1 after #3 of the original run; it now stays in the continuity you're reading.
- The catalogue labelled sample-mode providers "Live" and said "no matches from the providers that
  answered" when none could answer. Both corrected; linked searches (`?q=`) now run on arrival.

## 3. Screenshots

In the archive under `screenshots/`: every department and the four new hubs at desktop (1440×900),
tablet (834×1112) and phone (iPhone 13) sizes, key interactions, and — separately — the catalogue in
its real **provider-unavailable** state and with **sample data** clearly labelled. Every image shows
fictional demo data. `manifest.json` lists each file with its route and description.

## 4. Known limitations

- No catalogue provider was reachable from the development sandbox; live responses were tested only by
  recorded shapes. IGDB and Comic Vine need keys you would add yourself.
- Character spoiler checks for TV/anime use the number of watched episodes (approximate).
- Plans move between days, not to time slots in week view. Timeline bars truncate long titles.
- Re-adding a franchise member or space item through Undo may change its position.
- Removing a service has no undo (titles linked to it become unlinked; the access records remain).
- Streaming availability is manual.
- Next.js 16 upgrade (to clear the postcss advisory) is deferred to a planned sprint item.

## 5. Security and performance notes

- Every new page and route is owner-only (the same guard as Sprint 01); `/api/eco` validates each
  action's input with zod and returns 400 for anything unknown.
- Provider keys are only read from the environment; they never reach the database, backups or exports.
- The export archive contains source, docs, tests and fictional screenshots only: no `.env`, no
  database, no credentials.
- The Home page hydrates in about 250 ms on the demo library; the diary and queue read from indexed queries.

## 6. Rollback notes

See `docs/recovery/RECOVERY.md` §10. In short: restore the verified `auto-before-schema-26` snapshot (or
the pre-deploy backup) instead of running old code on a migrated database, because Sprint 01 pages don't
understand game/book/manga/comic titles.

## 7. Stable checkpoint

Local tag `sprint02-complete` on the final commit, included in `specular-sprint02.bundle`.

## 8. Approval needed for

1. Pushing `claude/new-session-hzjnbk` (this deploys Sprint 01 + Sprint 02 to Railway).
2. The production migration (v24 → v27), only after the checklist below passes.
3. Later, separately: lifting the freeze for any destructive job.

## 9. Pre-deploy checklist (none of this has been done; it needs you)

1. **Confirm the production version:** `GET /api/backup/inventory` → `deployment.commit`; Railway's
   current deployment. Expected: `b867977` (Sprint 00), schema v24.
2. **Confirm the freeze:** Railway variables must not set `DATA_FREEZE=off`. **Because `EPISODE_SYNC=off`
   no longer stops every job, also set `BACKGROUND_JOBS=off`** for the deploy window.
3. **Fresh production backup:** download the full `.tar`, then
   `npm run backup:verify -- <tar> --against <inventory.json>`; store it off Railway. Save
   `/api/backup/inventory` as `before.json`. If the backup can't be verified, stop here.
4. **Restore into isolation:** extract the `.tar` into an empty folder on another machine/volume.
5. **Test the whole migration path on that copy:** run the Sprint 01 commit (`sprint01-complete`) on
   it (v24 → v25), then this commit (v25 → v27), with `DATA_DIR=<copy> DATA_FREEZE=on BACKGROUND_JOBS=off`.
   Also test the direct path v24 → v27 on a second copy.
6. **Compare records:** `node scripts/inventory.ts <copy>/watch.db --compare before.json` must say
   "Personal records: IDENTICAL" for both paths. Any difference stops the deploy.
7. **Verify the restored app:** open Home, the Library, several of your real titles, Data health,
   the Diary, and download a JSON backup v3 from the copy.
8. **Recovery path ready and tested:** the verified `.tar` plus the automatic `auto-before-schema-*.db`
   snapshots; practise restoring the `.tar` once (RECOVERY.md §3).
9. **Explicit approval** from you, then push and watch the first boot: the app snapshots, verifies,
   migrates; compare `/api/backup/inventory` with `before.json` again on the live system.
