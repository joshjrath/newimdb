# Data preservation and recovery

Sprint 00 checkpoint, written before the Entertainment OS transformation. **Your personal data is the priority.** Read this file before any change that touches the database.

## 1. The checkpoint

| | |
|---|---|
| Git tag | `pre-transformation-v1` (annotated). This cloud session may only push its working branch, so create the tag on GitHub yourself: Releases → Draft a new release → tag `pre-transformation-v1`, target commit `7832ca6` → Publish. |
| Commit | `7832ca6576cc9fac532f095d47224c6d11368a27`: "Phone revamp…", 2026-12-30 |
| Branch | `claude/new-session-hzjnbk` (the only branch; Railway deploys from it) |
| Database schema | **version 24** (`MIGRATIONS` in `src/lib/db.ts`, 24 entries; `schema_version` table) |
| Tables | 33 (listed in `inventory.json` of any full backup) |
| Runtime | Node ≥ 22.18, Next.js 15.5, better-sqlite3 13 (SQLite, WAL mode, foreign keys on) |

The tag marks the last stable release before the transformation. The data-preservation work (freeze, full backup, inventory, verifier) was committed **after** the tag, on top of it.

### Deployment configuration (Railway)
- **Build/start:** Railway's defaults: `npm run build`, then `npm start`. There is no Dockerfile or railway.json.
- **Volume:** one Railway volume. The app uses `RAILWAY_VOLUME_MOUNT_PATH` as its data folder, unless `DATA_DIR` is set.
- **What's in the volume:**
  - `watch.db` (+ `-wal`/`-shm`) is the whole library.
  - `uploads/` holds your uploaded images.
  - `cache/posters/` holds cached remote posters.
  - `cache/imdb*` holds IMDb dataset caches.
  - `backups/` holds the app's own snapshots, which are inside the same volume, so they are not an off-site backup.
- **Environment variables** (names only; values live in Railway → Variables):

  | Variable | Purpose |
  |---|---|
  | `OWNER_PASSWORD` or `OWNER_PASSWORD_HASH` | Sign-in |
  | `COOKIE_SECURE` | Optional |
  | `DATA_DIR`, `DATABASE_FILE` | Optional overrides |
  | `TMDB_READ_TOKEN`, `TMDB_API_KEY`, `YOUTUBE_API_KEY` | Providers |
  | `WATCH_REGION`, `PROVIDER_TIMEOUT_MS`, `ANILIST_PAUSE_MS` | Tuning |
  | `EPISODE_SYNC` | `off` stops *all* background jobs |
  | `DATA_FREEZE` | New; see §4 |
- **Railway sets these itself:** `RAILWAY_VOLUME_MOUNT_PATH`, `RAILWAY_GIT_COMMIT_SHA`, `RAILWAY_GIT_BRANCH`.

## 2. Taking a full production backup

The JSON export (`/api/backup`) is **not** a full backup: it leaves out lists, ranking boards, arcs, the episode-view choice, dismissed recommendations and people with no titles. Use the full backup instead.

**Full backup** (Studio → Import & backup → **Download full backup (.tar)**, or `GET /api/backup/full`) gives one `.tar` with:

| File | Contents |
|---|---|
| `watch.db` | Consistent snapshot made with SQLite's **online backup API** (never a raw file copy). Every table. |
| `uploads/` | Every uploaded image |
| `cache/posters/` | Cached poster copies. Leave them out with `?posterCache=0`. |
| `inventory.json` | Counts and fingerprints of every table and every kind of personal record (§5) |
| `checks.json` | `PRAGMA integrity_check` and `foreign_key_check` on the snapshot |
| `MANIFEST.sha256` | SHA-256 of every file; check with `sha256sum -c MANIFEST.sha256` |
| `RESTORE.txt` | How to restore |

How it's built:
- It is only available to the signed-in owner.
- It reads the live database but never writes to it.
- The file is built in the server's temp folder, not on the volume, and deleted after download.
- The response header `X-Backup-SHA256` carries the archive's checksum, and `X-Backup-Integrity` reports `ok` or `FAILED`.

**From the server's shell** (e.g. `railway ssh`): `npm run backup:full -- --out /tmp/bk`. This does the same thing and prints the checksum and integrity result.

**Data inventory** (Studio → Import & backup → **Data inventory**, or `GET /api/backup/inventory`) gives:
- read-only counts, fingerprints and integrity of the live database;
- whether the freeze is on;
- which commit Railway is running.

### Storing it
1. Download the full backup **and** the data inventory at the same time.
2. Keep at least two copies off Railway, for example your computer plus an encrypted cloud folder or USB drive.
3. The archive is **not encrypted** and holds your whole library, so store it somewhere private. For an encrypted copy:
   - Windows: `7z a -p -mhe=on backup.7z backup.tar` (7-Zip)
   - Mac: an encrypted disk image (Disk Utility → New Image → AES-256)
4. Never overwrite the first checkpoint backup. Give each later one its own dated name.

## 3. Verifying and restoring

### Verify a backup (safe: always uses a new, empty folder)
```bash
node scripts/verify-backup.ts specular-watch-full-<time>.tar --against watch-inventory-<date>.json
# or: npm run backup:verify -- <tar> --against <inventory.json>
```
The verifier checks:
1. archive checksums;
2. that the database opens;
3. `integrity_check` and `foreign_key_check`;
4. every personal fingerprint against the inventory inside the backup;
5. every personal fingerprint against the production inventory you downloaded, if given;
6. that every uploaded image the library uses is present and is a real image.

It exits 1 if anything fails.

### Run the app on a restored copy (test environment)
```bash
DATA_DIR=/path/to/restored OWNER_PASSWORD=<any 12+ chars> npm run build && npm start
```

### Restore production (only with your explicit approval)
1. Take a fresh full backup of the current production state first, even if it's broken. Never restore without one.
2. Verify the backup you're restoring (above).
3. In Railway, stop the service: scale to 0 or remove the start command temporarily. The database must not be open while it's replaced.
4. On the volume (via `railway ssh` or a temporary service with the volume attached), move the current `watch.db`, `watch.db-wal` and `watch.db-shm` into a dated folder. Don't delete them.
5. Copy the backup's `watch.db` and `uploads/` (and `cache/posters/` if you want) into the volume root.
6. Start the service. Download a data inventory and compare it: `node scripts/inventory.ts <restored watch.db> --compare <inventory from the backup>`.

### Return the code to the checkpoint
- **Redeploy `pre-transformation-v1`** (Railway → Deployments → redeploy that commit), or `git checkout pre-transformation-v1`.
- **Schema newer than v24:** if a later migration has already raised the database above v24, the old code will run, because migrations only add, but anything new won't be visible. To return the *data* as well, restore the checkpoint backup as above.
- **Freeze:** the checkpoint commit predates the freeze. Running it re-enables the destructive automation (§4), so restore a backup afterwards if that's a concern.

## 4. Destructive automation: frozen

`src/lib/freeze.ts` is **on by default**. Setting `DATA_FREEZE=off` in Railway lifts it; don't, until the transformation is finished.

**Held back:**

| Automation | Where | What it could do |
|---|---|---|
| Duplicate auto-merge | startup, every 15 min, after IMDb/Letterboxd imports, after category moves | merges titles; can drop episode ratings, list items, arcs, aliases, rankings; title+year±1 can merge different films |
| Anime franchise grouping | every 15 min, after category moves | folds films/OVAs/seasons into a series and deletes the folded entry |
| Placeholder-season and leftover-episode clean-up | every 15 min, per-show sync, IMDb import | deletes seasons and episodes (including filler/favourite/solo flags) |
| Placeholder-season removal inside episode sync | episode sync | deletes seasons |
| One-off "inflated show" repair | first background run | deletes seasons and episodes |
| Background automatic status | every 15 min, per-show sync | rewrites status (completed/watching/on hold/dropped) and sets unknown air dates to `TBA` |
| Automatic category moves | every 15 min | changes a title's type (TV/Movie → Anime) |
| Automatic filler marking | every 15 min | sets filler flags on episodes |

**Still running** (they don't touch personal records):
- episode sync adding new episodes and refreshing episode titles and air dates;
- posters, IMDb ratings, keyword genres, recommendations and the anime catalogue;
- release tracking;
- everything you do yourself: rating, editing, merging duplicates by hand, imports. Imports still add titles but no longer auto-merge.

**One automatic status update remains:** status still updates when *you* mark an episode, because that follows your own action.

**How the freeze was verified:**
- `tests/freeze.test.ts` covers it.
- A rehearsal on a copy with a planted duplicate: with the freeze on, both copies survived startup and the first background run; with `DATA_FREEZE=off`, the same database was merged within seconds.

## 5. Inventory and fingerprints

`src/lib/backup/inventory.ts` makes two kinds of fingerprint.

- **`tables`** holds every table's row count and a SHA-256 of all its rows in primary-key order. It proves a byte-identical copy.
  - The cache and log tables (`session`, `audit_event`, `release_cache`, `recommendation`, `anime_catalog`, `app_flag`, `release`) are marked `volatile`. They change on their own and aren't personal.
- **`personal`** holds 22 kinds of personal record, each keyed by stable identifiers (the title's `uid`, the season's kind and number, the episode number, list, tag and person names) and never by row ids, so it survives a migration that renumbers ids. The kinds are:
  - titles and external ids, reviews, seasons, episode assessments, watch history;
  - lists and list items, rankings, ranking boards and board entries, release ranks;
  - tags and title tags, genres and title genres, arcs, people and title people;
  - aliases, import records, release watchlist, dismissed recommendations.
- **`perTitle`** holds one fingerprint per title across all its personal records, so a mismatch names the exact titles.

Compare: `node scripts/inventory.ts <db> --compare <before.json>`. The tests prove three things:
- a single changed episode rating, with **identical counts**, is detected and the title named;
- renumbered ids don't cause false alarms;
- a backup round-trips exactly.

## 6. Development rules (every sprint)
- Never develop or test against the production database. Use a copy (a restored backup) or the demo data (`scripts/seed.mjs`).
- Never delete, reset, reseed or recreate production data, and never replace it with demo or test data.
- Never resolve conflicting personal records automatically by discarding one.
- Never change existing rating values or historical dates without your explicit authorisation.
- Never run an unverified destructive migration. Migrations stay forward-only and additive. Shipped migrations are never edited.
- Never overwrite the original checkpoint (tag `pre-transformation-v1` and the first full backup).

## 7. Before any production migration (checklist)
1. **Fresh backup:** take a fresh full backup and data inventory of production, and verify the backup with `verify-backup.ts`.
2. **Test on a copy:** restore that backup into a separate folder and run the new code against it.
   - Start the copy with `EPISODE_SYNC=off`, so no background job runs during the test.
   - Metadata jobs legitimately add new episodes and fill in missing posters and ids. Left running, they would show up as differences in the `seasons` and `titles` fingerprints.
   - Over time, comparing production with the checkpoint will show those same metadata changes for shows still airing. Explain each one rather than ignoring it.
3. **Compare:** run `node scripts/inventory.ts <migrated copy> --compare <production inventory>`.
   - Every personal fingerprint must match.
   - If something is meant to change, it must be listed in advance in the migration notes, with the expected before and after.
4. **Spot-check by hand:** relationships, identifiers, ratings, dates and history, on a few titles from the `titlesChanged` output.
5. **Document** every schema change: tables and columns added, and any data transformation.
6. **Rehearse rollback:** keep the pre-migration backup, and confirm the old code still runs on the migrated copy (or document why not).
7. **Records added since the backup:** take the final backup immediately before deploying. The verifier's `--against` report shows records added since.
8. **Your explicit approval** before the production deploy that migrates or replaces data.

## 8. Known limits
- **Browser-only settings aren't on the server**, so no backup includes them:
  - remembered library filters (cookie);
  - tier size, release-ranking layout, episode-grid view and share-studio presets (localStorage).
  - They're cosmetic. Re-set them after a restore.
- **API keys and the sign-in password** live in Railway's variables, not the volume. Record them separately, e.g. in a password manager.
- **Remote posters:** only the cached copies are backed up; the originals live at TMDB and AniList.
- **The app's own snapshots are on the same volume.** If the volume is lost, they go with it. The downloaded full backup is the off-site copy.
- **Railway's own volume backups**, if your plan offers them, are an extra layer but not a replacement: they stay inside Railway.

## 9. Sprint 01 changes that affect recovery

**Schema v25 (additive only).** It adds four tables:
- `merge_log`: every merge and fold, with a full JSON snapshot of the removed entry and its conflicts.
- `media_external_id`: provider ids, backfilled from the existing columns. Those columns are unchanged.
- `job_setting`: per-job switches.
- `artwork_palette`: cached colours, volatile.

The app copies the database to `backups/…-auto-before-schema-25.db` before migrating. To reverse without that copy, stop the app and run:
`DROP TABLE merge_log; DROP TABLE media_external_id; DROP TABLE job_setting; DROP TABLE artwork_palette; UPDATE schema_version SET version = 24;`.
This is safe because no existing table or column was changed. Tested in `tests/migration25.test.ts` and on an isolated copy (see `docs/sprint01/REPORT.md`).

**JSON backup v2.** The download now also includes:
- lists with their items in order;
- ranking boards;
- arcs, episode view and locked fields;
- folded-title aliases;
- everyone you watch with, including people with no titles yet;
- dismissed recommendations;
- import history;
- job switches.

Merge restore carries every existing link to a replaced title across, including lists, boards, rankings, rewatches, import records and merge history. It no longer drops what the backup doesn't describe. v1 files still restore. The full `.tar` backup stays the recovery method of record.

**Freeze and job switches.** The freeze still defaults to on. Each job now has its own switch and status in Studio → Data health. Destructive jobs never run while the freeze is on, whatever their switch says.

**What changed in the destructive jobs** (they stay frozen until you approve lifting the freeze):
- **Duplicates** merge automatically only when they share an id (IMDb/TMDB/Letterboxd). Name-only matches are suggestions you preview and merge one at a time.
- **Merges and folds** move every relationship. Differing values are kept on the surviving title and recorded for review, never discarded.
- **Clean-up** never deletes an episode or season you marked (watched, skipped, rated, filler, favourite, solo/together, dated) or one that a folded title points at.
- **Automatic status** never overrides a status you picked, even at 100%.

## 10. Sprint 02 changes that affect recovery

**Migrations now fail closed.** Before any schema change the app copies the database
(`backups/…-auto-before-schema-N.db`) and *verifies the copy* (integrity check, schema version,
table list and row counts). If the copy can't be made or doesn't verify (e.g. the disk is full),
the app refuses to start on the old schema with "Not updating the library from schema N… Nothing
was changed" — the database is left exactly as it was. Free space (or fix permissions) and start
again. A database from a *newer* app version is refused instead of being modified.

**Schema v26 (table rebuild, identity preserving).** `media` and `ranking_item` are rebuilt to
widen their CHECK constraints to games, books, manga and comics. The rebuild runs in one
transaction with foreign keys checked, keeps every row id, index and trigger, and compares a
digest of every table before and after; any difference rolls it back. Tested, including a process
killed mid-rebuild (`tests/migrationSafety.test.ts`).

**Schema v27 (additive).** New tables for the ecosystem (editions, access, runs, sessions,
milestones, reading units/marks, collected issues, rating criteria and scores, characters,
board entries, franchises, relations, queue, plans, release events, spaces and shared marks,
services, availability, saved filters, goals, settings, history corrections, job status,
provider cache), new columns with defaults on `arc`, `ranking_board`, `list` and `list_item`,
and triggers that keep `media_external_id` in step with the id columns.

**Rolling back the code after v26/v27.** The Sprint 01 code can read a v27 database (it ignores
the new tables), but it must not see game/book/manga/comic titles: its pages assume the three
screen kinds. The safe rollback is to restore the verified `auto-before-schema-26` copy (or the
pre-deploy backup) rather than running old code on a migrated database. Anything logged after the
migration would then need re-entering; take a JSON backup (v3) first so it can be merged back.

**JSON backup v3.** Adds every new record with stable references (titles by uid, units by
title/kind/continuity/number, episodes by title/season position/number). Restore rules:
- older v1/v2 files still restore;
- *merge* restore never silently overwrites a title you changed after the backup was made — those
  are skipped and reported unless you tick "replace them too";
- when a title is rebuilt from the backup, the library's own records for it (sessions, marks,
  plans…) that the backup lacks are put back afterwards;
- *replace* only clears standalone records (services, spaces, characters, franchises, plans,
  goals, settings, criteria, saved filters, history corrections) when the backup contains its own copy.

**Background job switches (semantic change).** `BACKGROUND_JOBS=off` stops the whole scheduler.
`EPISODE_SYNC=off` now stops **only** the episode-title sync; it no longer stops every job. If you
relied on `EPISODE_SYNC=off` to keep all automation off, set `BACKGROUND_JOBS=off` as well before
deploying. The data freeze (`DATA_FREEZE`, on unless set to `off`) still blocks every destructive
job, even when run by hand.

**Catalogue providers.** Games (IGDB), books (Open Library), manga (AniList) and comics (Comic Vine)
are searched only with the words you type; IGDB and Comic Vine need keys
(`IGDB_CLIENT_ID`/`IGDB_CLIENT_SECRET`, `COMICVINE_API_KEY`) and say so when missing. Sample
results exist only with `CATALOG_FIXTURES=1` and are labelled "Sample data (not live)".
