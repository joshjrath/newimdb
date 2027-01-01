# Sprint 05 data preservation report

This report covers how Sprint 05 keeps every existing personal record intact, and what was
verified. Everything verified was verified on **fictional or synthetic copies**. Production has not
been backed up, migrated or rehearsed from this environment. See `DEPLOYMENT_CHECKLIST.md` for the
owner's steps.

## Guarantees and where they are enforced

| Guarantee | How | Proof |
|---|---|---|
| Migrations never change, drop or renumber existing records | v34 is a verified rebuild (row digests must match); v35 is additive only | Row-by-row comparison of every table: `MIGRATION_REPORT.md` |
| A failed or interrupted migration leaves the library as it was | Each migration is one transaction; a verified safety copy is written first | `migration-interrupted.txt` and `migration-interrupted-v24.txt` (failure in the first and in the last step, SIGKILLs part-way) |
| Every personal record is in backups | Backup v3 covers all 23 new tables and 13 new columns; `sync_receipt` is no longer volatile | `BACKUP_RESTORE_REPORT.md`, `tests/s5-data-backup.test.ts` |
| Restores keep relationships | Stable references instead of ids, ids inside JSON included; merge re-points rows at rebuilt titles | Replace and merge round trips with relationship assertions |
| An older backup never empties newer records | Replace keeps the tables a backup doesn't cover and re-points their links | Test: "a Sprint 04 backup… never empties Sprint 05 records" |
| Orphaned records are kept | Export keeps a dangling link as an orphan marker instead of dropping the row (this fixes a Sprint 04 bug) | Test: the orphaned boss rating, score and history survive |
| Recently deleted survives | Preserved by migrations and full backups; carried verbatim by logical backups; never put back onto re-used ids | Tests and `restore-logical-*.txt` (500 entries on the large library) |
| Uploads survive | Every url column scanned; SHA-256 per file; missing files detected | 58/58 and 56/56 uploads identical; served byte-identical by `next start` |
| No duplicate activity from repeats | Import rows get content fingerprints; offline ops dedupe on restored receipts | `tests/s5-data-imports.test.ts` (8 formats), receipts test |
| No automatic overwrite of your corrections | Metadata refresh and fill skip `locked_fields`; `type_locked` is respected | `tests/s5-data-health.test.ts` |
| Library health never deletes | Findings are read-only; dismiss and reattach are explicit, approved, audited and undoable | `tests/s5-data-health.test.ts` |

## Imports (§12)

Code: `src/lib/s4/imports/engine.ts`.

**Content fingerprint.** Every previewed row gets one: SHA-256 of source, kind, normalised title,
year, watched-on date, raw rating, status, the first 500 characters of the review, and platform.
The fingerprint is stored in the import record's payload.

**Importing the same file twice changes nothing.** This is tested for Steam, PlayStation, Xbox,
AniList, MAL, Letterboxd, Goodreads and StoryGraph. The second run shows every row "unchanged".

**Duplicates are caught in three ways:**
- a re-export with renamed ids is recognised by fingerprint and skipped, pointing at the earlier row;
- duplicates inside one file are flagged;
- the same title twice in one file creates one title plus one rewatch.

**Diary rewatches** (for example a Letterboxd watched-on date that differs from your review date):
- are proposed as a separate watch-log entry, and never touch your date or rating;
- can be declined;
- cannot be doubled, because each gets a unique `source_ref` of `import:<source>:<id>`;
- are removed on rollback, unless you edited them since.

**Matching and conflicts:**
- an external id beats a title match;
- a conflict is always shown in the preview, never auto-merged.

## Metadata refresh (§12)

- `applyMetadataRefresh` and `fillEmptyMetadata` never write a locked field.
- `BACKGROUND_JOBS=off` stops every scheduled job, including the poster and episode-sync jobs that fill metadata (`src/lib/jobs.ts`).
- `DATA_FREEZE` (on by default) pauses the automations that rewrite or remove records (`src/lib/freeze.ts`).
- The scheduled metadata fill only fills **empty** fields and never a locked one, so it stays allowed under the freeze. This is existing Sprint 04 behaviour, unchanged.
- Provenance is now visible in `/studio/review`: every item shows where the proposal came from and which of your corrections are protected.

## Library health (`/studio/health`)

Code: `src/lib/s5/health/checks.ts`; UI: `src/components/s5/data/HealthCenter.tsx`.

**Checks:**
- duplicates
- missing artwork
- incomplete metadata
- format classification
- unmapped franchise links
- missing first appearances
- conflicting episode info
- orphaned recoverable records (ratings, scores, history, Hall of Fame, award nominees, board entries, memory/wiki/journal links, profile items)
- import conflicts

**How findings behave:**
- Every finding has a provenance label and a stable subject key.
- Any finding can be dismissed (`health_dismissal`), and the dismissal can be undone.
- Nothing is ever deleted.

**Orphaned ratings, scores and rating history** can be reattached to another record, or kept as they are:
- reattaching requires explicit approval (`approve: true`);
- it is refused if the target already has its own rating, or the source is no longer orphaned;
- it is audited and undoable;
- undo is refused if the original record has come back in the meantime.

## What Sprint 05 changed in the data layer, and why

- `src/lib/repo/ecoBackup.ts`, `src/lib/repo/backup.ts`, `src/lib/backup/*`:
  - Sprint 05 coverage;
  - orphan preservation;
  - repointing;
  - ids inside JSON;
  - Recently deleted in logical backups;
  - year-only release dates;
  - external id times.
- `src/lib/repo/eco/exactDelete.ts`, `src/lib/repo/eco/recovery.ts`: an undo entry made before a restore that rebuilt ids is never put back onto re-used ids. It stays listed and intact, so nothing is lost and nothing is misattached.
- No migration was added or edited by the DATA area. Schema v35 is as merged.
- No existing record is normalised, rewritten or backfilled by any of this code.
- The demo seed is fictional and guarded by `SEED_CONFIRM_FICTIONAL=1`. It refuses the app's data folder and any base with more than 60 titles. It labels external ratings `fixture` and retrospective history `retrospective`.

## Warnings for the owner

- **Bridge connections created before Sprint 05** have no approved host. They show "host not approved" and send nothing until you re-authorise them.
- **Recently deleted keeps entries for 14 days** (unchanged from Sprint 04). Take a full backup before any risky change.
- **Logical backups don't contain upload files.** Full backups do.
