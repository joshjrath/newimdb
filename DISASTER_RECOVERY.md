# Disaster recovery

Every restore is deliberate and **approved by the owner**, because it is irreversible. Nothing restores over the live
library automatically. The detailed procedures are in [`AUTOMATED_BACKUPS.md`](AUTOMATED_BACKUPS.md) ("Restoring") and
[`docs/recovery/RECOVERY.md`](docs/recovery/RECOVERY.md).

## Recovery points (newest first)
1. **Pre-deployment backup**: taken before every new version starts. It is in `verified-backups/predeploy/` on the volume, and the newest 10 are kept.
2. **Daily, weekly and monthly verified backups**: in `verified-backups/{daily,weekly,monthly}/`; 7, 5 and 12 are kept.
3. **Encrypted off-site copies**: weekly, in the private repository `newimdb-backups`, as release files under "offsite-backups". They are
   decrypted with the owner's private key, which is kept off the server in their password manager.
4. **Railway volume snapshots**: daily, weekly and monthly, kept for Railway's retention periods.
5. **Locked Railway snapshots**: `pre-sprint05-…` (four) and `pre-backup-system-20270102T0549Z-live`. They never expire.

Every verified backup has been integrity-checked, fingerprinted per record, and read back. The newest is fully
restore-tested in isolation every week. A backup only counts as reliable once a restore test has passed; the dashboard
shows when that last happened.

## Which scenario, which action

| Scenario | Action |
|---|---|
| A bad release with no migration | Redeploy the previous deployment in Railway. No data action needed. |
| A release blocked by the release guard | Nothing to restore: the data was left untouched. Read the reason and fix forward. |
| A bad release after a migration, or data damaged by a bug | Restore the pre-deployment backup (AUTOMATED_BACKUPS.md, "From a verified backup"). Take a backup of the current state first. |
| Volume lost or corrupted | Restore a Railway snapshot, or restore onto a new volume from the newest verified or off-site copy. |
| Railway project or account lost | Decrypt the newest off-site copy with `scripts/offsite-restore.ts`, which verifies everything, and deploy onto a new host with that data. |
| A single record was deleted by mistake | Use Studio → Recently deleted, or undo. Otherwise, pull that record from a verified backup restored into an isolated folder and re-enter or merge it carefully. Never restore the whole library over newer work. |

## Credentials after a recovery
- A restored Railway snapshot includes `secrets/offsite-github-token` from the time of the snapshot. App backups never
  include it. If that token was revoked since, reconnect on Studio → Backups (AUTOMATED_BACKUPS.md, "Where the token lives").
- The backup private key is never on the server: it is in the owner's password manager (fingerprint starting `54e9:6eb7`).
  Without it off-site copies can't be decrypted, so it must never be deleted.
- The owner password is a Railway variable, so it survives any data restore unchanged.

## Rules while recovering
- Before any restore, copy the current state aside, even if it's broken, and never delete it.
- Restore into an isolated folder first, and verify it with `scripts/verify-backup.ts` or `scripts/offsite-restore.ts`.
- In a restored copy, keep background jobs and the Bridge off: `BACKGROUND_JOBS=off`, no Bridge connection, no provider
  tokens. A copy must never sync with external accounts.
- After restoring production, confirm:
  - `/api/health`;
  - the title count;
  - one recent rating, one ranking's order, and episode progress;
  - the next scheduled backup.

## Tested
- Isolated restore test: weekly, automatic, with the result on Studio → Backups.
- Off-site decrypt and restore: tested end to end on an isolated copy. Personal records were identical.
- Regression tests for earlier restore issues run on every push:
  - ranking positions, episode provider references and assessment timestamps are kept;
  - repeated merge restores create no duplicates;
  - a migration that fails part-way, or is cut off by a power cut, leaves every table byte-identical.

  They are in `tests/jsonBackupExact.test.ts`, `tests/migrationSafety.test.ts`, `tests/backupGuard.test.ts` and `tests/releaseGuard.test.ts`.
