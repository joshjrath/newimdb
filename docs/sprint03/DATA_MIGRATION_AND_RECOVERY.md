# Sprint 03 data migration, backup and recovery report

> **Scope of these results.** Everything below was run on **fictional** databases:
> - the Sprint 00 v24 baseline;
> - the Sprint 02 demo library, with 28 titles and 56 uploaded images.
>
> **None of it was run against your production data.** That happens only through
> `DEPLOYMENT_CHECKLIST.md`, before any push. Full log: `verification/migration-backup-restore.log`.

## Schema changes in Sprint 03

Both migrations are additive. No existing table is rebuilt, no column is dropped or renamed, and no
row is modified.

| # | Change | Purpose |
|---|--------|---------|
| 28 | `undo_entry` | Exact undo for deletions: a server-side snapshot of the row and its cascade and set-null dependents, kept 14 days. |
| 29 | `arena_match` | Ranking Arena comparisons. |
| 29 | `rec_feedback` | Recommendation feedback. |
| 29 | `taste_adjustment` | DNA corrections. |
| 29 | `duration_estimate` | Your own length estimates. |
| 29 | `currency_rate` | Exchange rates you configure. |
| 29 | `notification` | Opt-in inbox. |
| 29 | `assistant_proposal` | Proposals awaiting confirmation. |
| 29 | `together_slot` | Shared availability. |

Migrations 25–27 (Sprints 01–02) are unchanged; no shipped migration was edited.

Every migration runs only after the app has written **and verified** a copy of the database:
`backups/…auto-before-schema-N.db`. If the copy can't be verified, the migration stops before
touching anything. Verification checks:
- identical schema;
- identical content digest for every table;
- foreign-key check.

Automatic-backup retention only prunes old copies after the new one has been verified.

## Paths tested (final code, commit recorded in the log)

| Path | Result |
|------|--------|
| **A.** v24 → v29 directly (what a deployment from the current production commit does) | Personal records **identical**; every fingerprint matches. |
| **B.** v24 → v25 (Sprint 01 code) → v27 (Sprint 02 code) → v29 | Personal records **identical**. A verified backup was written before v25, v26 and v28. |
| **C.** Sprint 02 demo v27 → v29 | Personal records **identical**. |

Path A also adds 7 `externalIds` records: identifiers lifted from legacy columns into the new table.
The old schema couldn't hold them as separate records, and the originals are untouched.

### What "content changed" means in paths A and B
The inventory lists `list` and `list_item` as "content changed" with the same row counts. I checked
every row:
- every pre-existing column value is byte-identical;
- the only difference is new columns with empty defaults:
  - `list`: `kind='manual'`, `rules`, `cover_url`, `favorite=0`, `note=''`;
  - `list_item`: `note=''`.

`schema_version` changes by design.

## Backup and isolated restore (path C result)

`npm run backup:full` on the migrated demo, then `npm run backup:verify` into a new folder, with
these results:
- archive extracted; all 60 files match `MANIFEST.sha256`;
- `PRAGMA integrity_check` ok; 0 foreign-key violations;
- personal records identical to the backup-time inventory (68 record kinds, 28 titles);
- **every table byte-identical** (81 tables);
- personal records identical to the independent post-migration inventory;
- every uploaded image the library references is present and readable (56).

## Rollback
The migration's own pre-migration copy (`auto-before-schema-28.db`) was restored into a new folder:
- its schema version is back to 27;
- its personal records are **identical** to the original.

The full rollback procedure, for after a deployment, is in `DEPLOYMENT_CHECKLIST.md` and
`docs/recovery/RECOVERY.md`.

## Coverage of the new Sprint 03 records
- **Inventory fingerprints** (`src/lib/backup/inventory.ts`) cover:
  - arena matches, keyed by stable references, not row ids;
  - recommendation feedback;
  - taste adjustments;
  - duration estimates;
  - currency rates;
  - Together slots.
- **Volatile, derived or cache data** is listed as such and not treated as personal history:
  notifications, assistant proposals, undo snapshots, provider caches.
- **Backup v3:**
  - JSON backups include all the Sprint 03 tables.
  - A replace-restore only clears a table the backup actually covers, so an older backup never
    wipes newer kinds of records.
  - A merge-restore re-points arena matches to rebuilt ids.
  - Tests: `tests/sprint03Records.test.ts`, `tests/exactUndo.test.ts`, `tests/migrationSafety.test.ts`.

## Baseline integrity
The fictional v24 baseline used for every rehearsal had the same SHA-256 before and after all runs;
rehearsals only ever use copies.

The permanent Sprint 00 recovery checkpoint (tag `pre-transformation-v1`) is untouched.
