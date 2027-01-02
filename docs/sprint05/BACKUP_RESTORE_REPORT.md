# Sprint 05 backup and restore report (schema v35)

**Scope.** Every check in this report ran on **isolated copies of fictional data**:
- the Sprint 01 v24 baseline;
- the Sprint 03 v29 copy (with 56 uploaded images);
- the Sprint 04 demo (v33);
- the 6,002-title synthetic library;
- the Sprint 05 demo (`scripts/demo/sprint05.seed.ts`, with 58 generated uploads).

Nothing here was run against production. No production data was read, and no production claim is
made. The owner's real backup, restore and migration rehearsal is in `DEPLOYMENT_CHECKLIST.md`.

## What a backup contains

There are two kinds of backup. Both cover every personal table in v35.

| | Full backup (`npm run backup:full`, Studio → Backup → Full) | Logical backup (Studio → Import & backup → Export, JSON v3) |
|---|---|---|
| Database | SQLite online backup: an exact copy of every table, volatile ones included | Every personal record, by stable reference (uids and composite keys), never by internal id |
| Uploads | `uploads/` inside the tar, each file listed in `MANIFEST.sha256` | Not included. Copy `uploads/` alongside; the inventory checks every referenced file |
| Proof | `inventory.json`, `checks.json`, `MANIFEST.sha256`, `RESTORE.txt` | Fingerprints via `npm run inventory` before and after |
| Restores to | A new folder (`npm run backup:verify`) | "Replace" into an empty library, or "Merge" into an existing one |

### Sprint 05 tables in logical backups (backup v3 `ecosystem.tables`)

All 23 new personal tables are covered:

| Area | Tables |
|---|---|
| Time Machine | `history_event`, `taste_snapshot` |
| Rating intelligence | `external_rating`, `rating_reflection` |
| Drafts | `draft`, `draft_participant`, `draft_pick` |
| Tournaments | `tournament`, `tournament_entrant`, `tournament_match`, `tournament_log` |
| Matchups | `matchup` |
| Journal | `journal_entry`, `journal_revision`, `journal_attachment`, `journal_link`, `journal_prompt_dismissal` |
| Profile | `profile`, `profile_item`, `profile_link` |
| Bridge | `bridge_change` |
| Library health | `health_dismissal` |
| Offline sync | `sync_receipt` |

New columns on older tables are also carried:
- `bridge_connection`: `allowed_host`, `retention`, `last_sync_at`, `last_error`
- `bridge_cursor`: `snapshot_complete`
- `bridge_event`: `scope`, `ack`, `next_attempt_at`
- `bridge_record`: `scope`, `authorized`
- `sync_receipt`: `resolved_at`, `resolution`, `media_id`

### How references stay correct after a restore

Internal ids can change in a restore, so links are written in a form that survives:

- **Plain links** use the uid of their target:
  - a draft's `copied_from` and a tournament's `draft_id` point at a draft uid;
  - a tournament's `champion_id` points at the entrant (tournament uid and seed);
  - match entrants, log winners, picks and participants use (draft uid, position);
  - journal revisions and attachments point at their entry uid.
- **Links to any kind of record** (kind plus id) use that record's stable reference. This covers:
  - `history_event.subject_id`
  - `journal_link`
  - `profile_item`
  - `draft_pick`
  - `tournament_entrant`

  Each kind has its own reference:
  - media, characters, franchises, lore, moments and memories use their uid;
  - boards use name and creation time;
  - Awards use the ceremony uid;
  - challenges and goals use (metric, period, period key);
  - genres use their name;
  - lists use name and creation time;
  - reviews use the title uid.
- **Ids inside JSON** are handled by `src/lib/backup/jsonRefs.ts`:
  - entrant ids in `tournament_log.detail` (`from`, `to`, `previousWinner`, `champion`, `order[]`, `matches[]`) are stored by seed;
  - story positions in `matchup.factors` (`aPos`, `bPos`, and each factor's `position`) are stored by title uid, (title, segment position, episode number) and (title, kind, continuity, number).
- **Plain ids that may point nowhere by design** (`tournament_log.match_id` after a redraw deletes the match) are handled as follows:
  - they keep their old id when no row has it;
  - otherwise they get the negated id;
  - they are never set to NULL, which would change their meaning;
  - they are never attached to another row.
- **Titles rebuilt by a merge restore** get new ids. Afterwards, rows that point at titles by plain id are re-resolved in place from the library's own stable references (`repointEco`). This covers:
  - history (`media_id`, `subject_id`)
  - draft picks
  - tournament entrants
  - sync receipts
  - matchup story positions
- **A Sprint 04 backup restored with "replace" into a Sprint 05 library** keeps the tables that backup does not cover (it has no Sprint 05 tables). Their links to rebuilt titles and characters are then re-pointed. An older backup never empties newer records.
- **Orphaned records are kept, never dropped.** An example is the rating of a boss whose game item was deleted. This fixes a Sprint 04 data-loss bug in which export silently dropped them. The orphan restores with its old id when free, otherwise with the negated id, and it shows in Library health for reattach or keep.
- **History whose subject is gone** keeps the row. Only the dead link becomes NULL, and the meaning stays in its before/after JSON.

### Recently deleted (undo snapshots)

Deleted records, including deleted journal entries and attachments, live in `undo_entry` as exact
row snapshots by internal id. They are kept 14 days; this is the existing Sprint 04 retention.

| Path | What happens |
|---|---|
| Migration | Preserved exactly, fingerprinted (`recoverableDeletes`, with a SHA-256 of each snapshot) |
| Full backup / restore | Preserved exactly (the database is copied), and restorable as before |
| Logical backup (new in Sprint 05) | Carried verbatim (`recentlyDeleted`), added on restore without replacing an existing entry. Because their ids belong to the old library, they stay **listed and intact but are not put back automatically** |
| After a restore that rebuilt ids (any replace, or a merge that replaced titles) | Entries deleted *before* that restore stay listed and intact but are not put back automatically, because the ids they hold may now belong to other records. Entries deleted afterwards undo normally |

The refusal says so plainly and changes nothing.

Restore bookkeeping is stored under `app_setting` keys `backup.*`:
- `backup.lastRebuildRestoreAt`
- `backup.restoredUndoTokens`

It is never exported or fingerprinted.

### Uploads

- **Columns scanned.** The inventory checks every column named `*url*`, `*image*`, `*avatar*`, `*banner*`, `*cover*`, `*poster*`, `*backdrop*` or `*attachment*` in every non-volatile table. That includes `journal_attachment.url`, `profile.avatar_url` and `profile.banner_url`.
- **What it records.** It lists which files are used, with a SHA-256 of each file, and any referenced file that is missing.
- **Comparisons.** `compareInventories` fails when a file goes missing or its checksum changes.
- **Verification.** `scripts/verify-backup.ts` prints a PASS/FAIL line for upload checksums, plus a note listing files that were already missing at backup time.

### Volatile tables (not fingerprinted as personal), and what recovery needs

| Table | What it is | After a restore |
|---|---|---|
| `session` | Sign-in sessions | Sign in again |
| `webauthn_challenge` | One-time passkey challenges (minutes) | None. Passkey credentials themselves are backed up |
| `push_subscription` | Per-device push endpoints and secrets | Turn notifications on again on each device |
| `bridge_nonce` | Replay-protection nonces (short-lived) | None |
| `audit_event` | Security and audit log | In full backups; not in logical backups |
| `undo_entry` | Recently deleted | See above: preserved in full backups and migrations, carried verbatim in logical backups |
| `notification` | In-app notifications (regenerated) | None |
| `job_run` | Background job run log | None |
| `release_cache`, `release`, `provider_cache`, `availability`, `anime_catalog`, `artwork_palette` | Provider and catalog caches | Refilled by background jobs (when they're turned on) |
| `recommendation`, `assistant_proposal` | Derived suggestions | Regenerated. Dismissals (`recommendation_dismissed`) are personal and backed up |
| `app_flag` | Runtime flags | None |
| `search_index*` | FTS5 search index (derived) | Rebuilt automatically |

What this means in practice:
- **Bridge connection tokens** are never exported (only their hashes exist).
- **Connections made before Sprint 05** have no `allowed_host`. They show "host not approved" until re-authorised, and nothing is sent in the meantime.
- **Profile links** keep working after a restore, because only their SHA-256 is stored and it is backed up.

`sync_receipt` is **no longer volatile**. A restored library still knows every offline operation
it applied, so a device that resends one gets "duplicate", never a second activity. Both a test
and the SYNC worker's `tests/s5-sync.test.ts` check this. Receipts are never pruned.

## Rehearsal results (actually executed)

These are the last full run, with `scripts/rehearse/run-all.sh` on the final merged code.

The outputs are in `docs/sprint05/verification/`.

| Rehearsal | Result | File |
|---|---|---|
| Full backup → restore, v35 demo with 58 uploads: verify-backup, row-by-row compare of all 147 tables, SHA-256 of every upload | ALL PASS | `restore-full-v35-demo-uploads.txt` |
| UI access on that restored copy: `next start` on port 3260, owner sign-in, title, character, journal, tournament and draft pages plus 8 Studio/collection pages, 58/58 uploads byte-identical, upload private before sign-in (401), unlisted profile link opens (200), revoked one stays revoked (404) | ALL PASS | `restore-ui-access-v35-demo.txt` |
| Logical JSON round trip of the v35 demo into a new library: 145 personal kinds identical, 31 per-title fingerprints, 58 uploads, Recently deleted verbatim, second merge changes nothing | ALL PASS | `restore-logical-v35-demo.txt` |
| UI access on the logically restored copy (port 3261) | ALL PASS | `restore-ui-access-v35-demo-logical.txt` |
| Logical round trip of the migrated v29 library (56 uploads) | ALL PASS (after two fixes, below) | `restore-logical-v29-migrated.txt` |
| Large library (6,002 titles, v35): full backup 34.4 MB in 1.9 s, verify-backup, all 147 tables row-by-row identical | ALL PASS | `restore-full-large-v35.txt` |
| Large library logical round trip: 65.6 MB JSON, export 4.4 s, replace 3.8 s, 145 kinds and 6,002 titles identical, 500 Recently deleted entries verbatim | ALL PASS | `restore-logical-large-v35.txt` |
| Rollback drill: v33 full backup → migrate to v35 → restore the pre-migration backup → open with `sprint04-complete` code → still v33, all 125 tables row-by-row identical | ALL PASS | `restore-rollback-v33.txt` |

### Problems the rehearsals found, and the fixes

1. **A backup could not be restored if a title had a year-only release date** (for example `"2022"`, stored by an older import). The backup schema used the stricter form validation and rejected it. This was a data-preservation bug. The backup schema now accepts `YYYY`, `YYYY-MM` and `YYYY-MM-DD`. Test: `tests/s5-data-backup.test.ts`.
2. **External ids lost their original "added" time in a logical restore.** They are now restored, for rows the restore itself created only.
3. **Inventory could not read a pre-v35 library's sync receipts.** The new columns were assumed to exist. It now reads them as NULL before v35, so migrations prove that receipts survive.
4. **A restore recorded Time Machine events** for the records it re-created (for example, "rewatch logged"). That fabricated history. Restores now run with history recording suppressed (`withoutHistory` in `src/lib/s5/history/record.ts`). The backup's own history rows are restored as they were.
5. **Orphaned ratings and other orphaned rows were dropped from logical backups.** This was a Sprint 04 bug, found while adding Sprint 05 coverage. They are now kept.

## Tests

In `tests/s5-data-backup.test.ts` (13 tests):
- coverage of every v35 table and column;
- a replace round trip with identical fingerprints and relationship checks;
- merge twice with every title rebuilt;
- older backups never empty newer tables;
- restored receipts block re-apply;
- upload checksums and missing files;
- the full tar;
- ids inside JSON;
- Recently deleted, both behaviours;
- year-only dates and external id times.

`tests/sprint04Records.test.ts` now passes. Its fixture moved to `tests/helpers/sprint04Library.ts`, unchanged.

## Known limits

- **Logical backups don't contain the upload files.** Copy `uploads/` yourself, or use a full backup.
- **Recently deleted entries are still pruned after 14 days.** This is by design; a full backup taken in time keeps them.
- **Pre-Sprint 05 bridge connections need re-authorising.** They have no approved host (see above).

## Production procedure: corrections after owner review
These findings were applied to `DEPLOYMENT_CHECKLIST.md` and `scripts/rehearse/`. The whole
procedure was dress-rehearsed on a **synthetic** library; see `verification/dress-rehearsal-*.txt`.

**Database location and inventory**
- Inventory commands now pass the database path explicitly. `inventory` has no default.
- The checklist resolves the real location the way the app does: `DATABASE_FILE`, else
  `DATA_DIR`, else the Railway volume, else `/data`, else `./data`.
- It stops if the database is outside the data folder, where production's backup script would
  miss uploads.

**Isolation**
- Every rehearsal child process gets a minimal environment, with `DATA_DIR` and `DATABASE_FILE`
  both set to the isolated copy.
- They refuse to run when `RAILWAY_*` or `DATABASE_FILE` is present, or when a path is inside
  `/data`, `DATA_DIR` or `./data`.
- All outbound network is blocked (`no-network.mjs`). Tested: HTTPS, raw sockets and DNS are
  blocked; loopback works.
- Test servers listen on 127.0.0.1 only.
- Reports hide row values by default.

**Rollback order**
1. Stop writes.
2. Preserve the migrated files.
3. Restore the verified pre-migration database and check the inventory is IDENTICAL.
4. Switch the code back to `b867977` while still stopped.
5. Only then start it.

Tested: `b867977` opens a v35 database without refusing, so this order matters.

**Write lock**
- `DATA_FREEZE` pauses automations only.
- The maintenance window now stops the app entirely: start command `sleep infinity`, with a
  process check.

**Backups rotation (new finding; corrected after the second review)**
- Both releases rotate `backups/`:
  - Production `b867977` keeps 4 automatic copies plus the new one, **and does not exempt
    before-schema copies**.
  - Sprint 05 keeps 5 and never removes before-schema copies.
- `server-backup.sh` preserves every existing backup:
  - it lists each with its SHA-256 (`backups.sha256`);
  - it puts all of them in `volume-raw.tar` inside `<volume>/preserved/backup-<time>/`, a folder
    neither release touches;
  - the set is also downloaded into two verified copies off Railway.
- `check-preserved.sh` accounts for every listed backup later: still in `backups/` unchanged, or
  kept in `volume-raw.tar`.
- The rehearsal verifies each preserved backup's checksum and SQLite quick check.

**No reliance on `/tmp`**
- Backup sets, tools and rollback folders all live on the persistent volume under `preserved/`.
- Files are downloaded with `railway volume files download` and verified against `SHA256SUMS`.

## JSON backup: exact restore (fix from the real-data rehearsal)

The production rehearsal (step 17, JSON round trip on a migrated copy of the real library) found that a
JSON backup restored into an empty library was not identical. Fixed in `src/lib/repo/backup.ts` and
`src/lib/repo/rankings.ts`; older backups still restore as before.

| Found | Cause | Now |
|---|---|---|
| 2 top-list entries dropped | the restore re-filtered the top list: a finished show back to "watching" (new season) was not accepted | every saved entry restored at its recorded position |
| 235 rule-added genre links missing | the backup left out keywords, and links were recalculated | rule-added links carried and restored verbatim; keywords and the title's other stored columns carried in `record` |
| 119 "set manually" status marks lost | `status_manual_at` not carried | carried |
| season times reset, 3 season positions renumbered | not carried | position, created and updated times carried |
| episode provider references and assessment times reset | not carried | carried (an assessment row with default values is kept too) |

Verified on the real data: after the fix, every column of every title-related table matches the source
(internal ids aside), and restoring the same backup again (merge) now really replaces each title and
changes nothing. Before the fix that check passed only because every restored title looked "changed since
the backup" and was skipped. Regression tests: `tests/jsonBackupExact.test.ts` (all 7 fail on the old code).
