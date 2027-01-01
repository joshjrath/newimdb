# Sprint 04 backup and recovery

## What protects your data

| Layer | What it covers | How it's checked |
|---|---|---|
| Pre-migration snapshot | A full copy of `watch.db` written before any pending migration (`backups/…auto-before-schema-N.db`), opened read-only and verified as exact. No verified copy means no migration. | Each migration run in the rehearsals below produced one, and the v24 one restored the original exactly. |
| Full backup (`npm run backup:full`) | SQLite online backup of the whole database plus `uploads/`, with a SHA-256 manifest. Safe while the app runs. | `npm run backup:verify` restores into an empty folder and checks checksums, integrity, foreign keys, every personal fingerprint, byte-identical tables and readable uploads. |
| JSON backup v3 (Studio → Import & backup) | Every personal record type, with stable references so it restores into another library; merge or replace. | `tests/sprint04Records.test.ts` and earlier sprint tests. |
| Inventory (`npm run inventory`) | Read-only counts and fingerprints of every personal record kind (117 kinds at v33), no content. | Used before and after every migration; `--compare` exits 1 on any difference. |
| Recently deleted | Deletes in the new areas keep an exact copy for 14 days. Restore is conflict-aware and keeps ids, order and timestamps. | `/studio/recently-deleted`; recovery tests. |
| Undo | Most edits return an undo token offered in the UI right after the change. | Action tests. |

## New record types and where each is backed up
Every Sprint 04 table is either in the JSON backup with stable references, or explicitly
volatile. A test fails if a new table is neither. The full list is in `DATA_MODEL.md`.

What is deliberately **not** in the JSON backup:
- The derived search index (rebuilt automatically).
- One-time passkey challenges, bridge nonces and offline sync receipts (short-lived).
- Push subscriptions: they hold per-device secrets, so re-enable notifications after a restore.
- Bridge tokens: re-issue connections after a restore.

The full `.tar` backup is a byte copy, so it contains everything in the database file.

## Rehearsals run this sprint (fictional or synthetic data only)
Outputs are in `verification/`.

1. Fictional v24 "production" copy (the Sprint 01 baseline, sha-checked), full backup, then
   verify and restore into an empty folder: **ALL CHECKS PASSED** (33 tables byte-identical).
2. The restored copy migrated v24 → v33: personal records **IDENTICAL**.
3. Rollback from the migration's own `auto-before-schema-25.db` (schema 24): **IDENTICAL** to
   the original.
4. Rollback from the full `.tar` into a second empty folder: **ALL CHECKS PASSED**.
5. Backup of the migrated v33 copy, then verify and restore: **ALL CHECKS PASSED** (132 tables,
   117 record kinds).
6. 6,002-title synthetic library at v33, full backup (35 MB), then verify and restore:
   **ALL CHECKS PASSED** in about 2 s.
7. Migration paths, each compared with the original:
   - direct v24 → v33: **IDENTICAL**;
   - stepwise v24 → v25 → v27 → v29 → v33, using each sprint's own final build: **IDENTICAL**;
   - the direct and stepwise results compared with each other: **IDENTICAL**;
   - Sprint 03 copy v29 → v33: **IDENTICAL**.

None of this has been done with your real library. That needs the steps in
`DEPLOYMENT_CHECKLIST.md`, and your approval.

## Restoring after a problem
See `docs/recovery/RECOVERY.md` for the full procedure, and the rollback section of
`DEPLOYMENT_CHECKLIST.md`. In short:
- never delete the current `watch.db*`; move it into a dated folder;
- restore the verified `.tar` into `DATA_DIR`;
- confirm with `npm run inventory -- --compare <inventory taken at backup time>`.
