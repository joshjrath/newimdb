# Sprint 05 migration report (v33 → v35)

**Scope.** Every check ran on isolated copies of fictional data. The source files were opened
read-only, and their SHA-256 was checked unchanged after each run. Production has **not** been
migrated, inspected or rehearsed. That is the owner's step (`DEPLOYMENT_CHECKLIST.md`, sections A–E; the whole procedure was dress-rehearsed on a synthetic library, see `verification/dress-rehearsal-*.txt`).

## The migrations

Sprint 05 adds two migrations to `src/lib/db.ts`. The schema is final at **v35**.

| From | To | What | Kind |
|---|---|---|---|
| v33 | v34 | `bridge_event.status` gains `acknowledged`, `rejected`, `already_applied`, `cancelled`, `suspended` | **Verified rebuild**: every row digest must match, or it rolls back |
| v34 | v35 | 22 new tables and 13 new columns with defaults (see below) | Additive, one transaction |

The 22 new tables:
- Time Machine: `history_event`, `taste_snapshot`
- Rating intelligence: `external_rating`, `rating_reflection`
- Drafts: `draft`, `draft_participant`, `draft_pick`
- Tournaments and matchups: `tournament`, `tournament_entrant`, `tournament_match`, `tournament_log`, `matchup`
- Journal: `journal_entry`, `journal_revision`, `journal_attachment`, `journal_link`, `journal_prompt_dismissal`
- Profile: `profile`, `profile_item`, `profile_link`
- Bridge, health and sync: `bridge_change`, `health_dismissal`

The 13 new columns:
- `bridge_connection`: `allowed_host`, `retention`, `last_sync_at`, `last_error`
- `bridge_cursor`: `snapshot_complete`
- `bridge_event`: `scope`, `ack`, `next_attempt_at`
- `bridge_record`: `scope`, `authorized`
- `sync_receipt`: `resolved_at`, `resolution`, `media_id`

Migrations never change existing values. The rehearsals prove it row by row.

**Safety copy.** Before the first pending migration, the app writes
`backups/watch-<time>-auto-before-schema-<n>.db` with `VACUUM INTO`. It then verifies the copy:
- integrity;
- same schema and version;
- every table identical row by row.

If the copy can't be made or verified, it refuses to migrate ("Nothing was changed").

## How the rehearsal works

`scripts/rehearse/migrate.ts` (committed) works like this:
1. Copies the source with `VACUUM INTO` into a new folder.
2. Dumps every table (every row by rowid or primary key, every column).
3. Opens the copy with each version's real code in turn, through `open-with.ts`. This runs that version's migrations.
4. Checks the result:
   - every pre-existing table is row-by-row identical on its pre-existing columns (same ids, values and soft-delete stamps);
   - integrity passes and there are no foreign-key violations;
   - personal inventory fingerprints are identical;
   - uploads are present with unchanged SHA-256;
   - the pre-migration snapshot is row-for-row identical to the pre-migration copy;
   - reopening (re-running migrations) changes nothing;
   - the source is unchanged.

"Equal counts are not proof": every value is compared.

The stepped path uses git worktrees of each tag (`sprint01-complete` 41f34f1, `sprint02-complete`
7e48e27, `sprint03-complete` dc2a415, `sprint04-complete` a6bc88c), then this checkout.

## Results (actually executed)

These are the last full run, with `scripts/rehearse/run-all.sh` on the final merged code. Timings vary by a few hundred ms between runs.

The files are in `docs/sprint05/verification/`.

| # | Path | Rows compared | Result | File |
|---|---|---|---|---|
| 1 | v24 → v35 direct (Sprint 01 baseline) | 32 tables / 279 rows; 23 personal kinds | ALL PASS, 168 ms | `migration-v24-direct.txt` |
| 2 | v24 → S01 → S02 → S03 → S04 → S05 (each sprint's final code) | 32 / 279; 5 verified snapshots (before 25, 26, 28, 30, 34) | ALL PASS, 489 ms | `migration-v24-stepped.txt` |
| 2b | Direct vs stepped result | schema definitions and all 147 tables row-by-row identical | ALL PASS | `migration-direct-vs-stepped.txt` |
| 3 | v29 → v35 (Sprint 03 final, 56 uploads) | 80 / 556; 69 kinds; 56 uploads unchanged | ALL PASS, 188 ms | `migration-v29.txt` |
| 4 | v33 → v35 (Sprint 04 demo) | 125 / 3,751; 119 kinds | ALL PASS, 199 ms | `migration-v33.txt` |
| 4b | v33 → v35 large library (6,002 titles) | 125 / 280,626; 119 kinds | ALL PASS, 2.5 s | `migration-v33-large.txt` |
| 5 | Reopen and re-run at v35 (in every run above) | every table identical | PASS | (each file) |
| 6 | Interrupted migration (below), from v33 and from v24 | | ALL PASS | `migration-interrupted.txt`, `migration-interrupted-v24.txt` |

The only kind a migration adds to the inventory is `syncDelivery`: delivery state of bridge events,
readable once the `ack` column exists. Its underlying old columns are compared row by row. The
rehearsal lists it as "new", never as a loss.

### Interrupted migration (`scripts/rehearse/interrupt.ts`)

- **A. Failure inside migration 34** (the first pending step):
  - the update stops with the error;
  - the library stays at **v33**, with all 125 tables row-by-row identical and no new table or column;
  - integrity is ok, with 0 FK violations;
  - the verified pre-migration snapshot is present and row-for-row identical;
  - a normal start afterwards completes to v35 with every earlier record identical.
- **B. Failure inside migration 35, after 34 committed:**
  - the library stays at **v34**, with every v33 record identical and no half-created Sprint 05 table;
  - the snapshot is present;
  - the next start completes.
- **C. Process killed with SIGKILL** at 150, 900, 1,600, 2,000 and 2,300 ms into the large library's update:
  - each time the file passed integrity with 0 FK violations, stayed at v33, and kept every record identical;
  - the next start completed to v35 with every record identical;
  - at 2,600, 2,900 and 3,400 ms the update had already finished, and the result was complete and identical.
  - The kills fell while the safety copy was being written or inside the migration transaction. Both roll back by design. These timings don't prove which exact statement was interrupted.
- **The same A and B scenarios from v24** (Sprint 01 baseline), in `migration-interrupted-v24.txt`:
  - a failure in migration 25 leaves v24 unchanged, with its snapshot;
  - a failure in migration 35 leaves v34, with every v24 record identical and no Sprint 05 table;
  - both complete on the next start.

## Other checks

- `scripts/demo/sprint05.check.ts` on the Sprint 05 demo found:
  - schema v35, integrity ok and 0 FK violations;
  - 58 uploads present;
  - every Sprint 05 record type present, and Sprint 04 records still present.

  Output: `demo-sprint05-check.txt`.
- The Sprint 05 demo itself is produced *by* migrating the Sprint 04 demo through the app's `openDatabase`, with its verified snapshot.

## Not done

- No rehearsal on the owner's real database. This session has no production access. See `DEPLOYMENT_CHECKLIST.md`.
- No deployment, push or production migration.
