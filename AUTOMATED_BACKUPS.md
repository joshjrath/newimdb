# Automated backups

Part of the standing policy in [`CLAUDE.md`](CLAUDE.md). Deployment gates: [`DEPLOYMENT.md`](DEPLOYMENT.md). Recovery runbook: [`DISASTER_RECOVERY.md`](DISASTER_RECOVERY.md).

Backups run by themselves. You don't need to do anything day to day. **Studio → Backups** shows
the current state, and you get an inbox message (and a push notification, if push is set up) when
something needs attention.

Nothing in this system edits, merges or deletes a record. A backup is a copy. A verification
opens a copy. A restore test restores into a temporary folder that is deleted afterwards.
The only files it ever deletes are its own older backups, and only by the retention rules below.

## Layers of protection

| Layer | What | When | Kept | Where |
|---|---|---|---|---|
| Verified backup | Library and uploaded files (posters, attachments and any voice-note audio you chose to keep), checked and compressed | Daily | 7 daily, 5 weekly, 12 monthly | `verified-backups/` on the volume |
| Pre-deployment backup | The same, restore-tested | Before every new version starts | 10 | `verified-backups/predeploy/` |
| Restore test | The newest backup restored into an isolated folder and compared record by record | Weekly | Result on the dashboard | Temporary folder, deleted afterwards |
| Off-site copy | The newest verified backup, encrypted (RSA-4096 + AES-256-GCM) | Weekly | 8 newest + the newest of each month for 12 months | Your private GitHub repository (release "offsite-backups") |
| Railway snapshots | The whole volume, incremental | Daily 21:57 UTC, Saturdays 15:52 UTC, the 1st at 18:00 UTC | 6 days, 27 days, 89 days (Railway's retention) | Railway |
| Locked snapshots | Your four `pre-sprint05-…` snapshots and `pre-backup-system-20270102T0549Z-live` | Kept as they are | Forever (locked, no expiry) | Railway |

The automatic retention never touches:
- `preserved/` or `backups/` (the earlier manual sets and the app's own safety copies);
- the locked Railway snapshots;
- the newest verified backup, whatever its kind.

### What "verified" means
Every backup is checked before it counts:
- it is a consistent online copy of the database (SQLite's backup API), including every uploaded file;
- `PRAGMA integrity_check` returns ok and `PRAGMA foreign_key_check` finds nothing;
- each file's SHA-256 is recorded in the archive (`MANIFEST.sha256`);
- every personal record's fingerprint is recorded (`inventory.json`, plus a digest in the manifest);
- the compressed file is read back and must decompress to exactly the archive that was checked.

The weekly **restore test** does all of the following:
1. Re-checks both checksums.
2. Unpacks everything into a temporary folder.
3. Checks every file against the archive's list.
4. Opens the restored database and runs the integrity and foreign-key checks again.
5. Compares every personal record and uploaded file with what was recorded when the backup was taken.

## Deployments are guarded

`npm start`, which Railway runs on every deployment, first runs `scripts/release-guard.ts`:

1. **New version, or a schema update needed:** the guard takes a verified backup and restore-tests it. No backup, no start.
2. **Schema update needed:**
   - the update is first **rehearsed on a copy** restored from that backup, and every personal record must come through identical;
   - only then is the real library updated;
   - the real library is then checked the same way.
3. **Any failure:**
   - the new version does not start, so Railway shows the deployment as failed;
   - nothing is deleted, restored over or changed;
   - the reason is logged (`[release-guard] BLOCKED …`) and recorded on the dashboard;
   - you're notified.

A plain restart of the same version with nothing to update starts straight away.

**If a deployment is blocked:**
- read the reason in the deployment's logs or on Studio → Backups;
- to get the site back while you look into it, redeploy the previous version in Railway (Deployments → ⋯ → Redeploy);
- if the library was already updated to a newer schema, the previous version is refused too, because it can't read the newer schema. Fix forward, or restore the pre-deployment backup as described below.

**Emergency override:** setting the Railway variable `RELEASE_GUARD=skip` starts without the guard. Remove it afterwards. The dashboard shows that it was used.

## Retries
The scheduler checks every 15 minutes, independently of anyone using the app or any Claude session. A step that fails is retried hourly until it succeeds, and you're alerted if it keeps failing (thresholds below). A deployment whose guard fails is retried by redeploying once the cause is fixed; nothing is ever restored over the live library automatically.

## Alerts

You get an inbox message (Studio → Backups explains each one) and a push notification. Each problem is announced at most once a day. You're alerted when:
- a backup fails, or there has been no verified backup for 36 hours;
- a restore test fails, or none has passed for 9 days;
- an off-site copy fails, or none has been made for 9 days;
- off-site copies aren't set up;
- a deployment was blocked;
- the data volume is more than 80% full;
- automatic backups are paused (`BACKGROUND_JOBS=off`).

Railway also emails you when a deployment fails.

## Setting up off-site copies (once)

**Simplest:** open Studio → Backups, click **Create the token on GitHub**, pick the backup repository and generate it, then paste it into the form and click **Connect and back up**.
- The token is checked: it must be fine-grained, reach a private repository with write access, and it warns if it can reach other repositories.
- It is stored in `secrets/` on the volume (0600). That folder is never in a backup, and the token is never shown again.
- The first encrypted copy is then uploaded and verified straight away.

To stop, use **Remove** on the same page, and revoke the token on GitHub.

### Where the token lives, and what to do if it leaks or expires
- **App backups never contain it.** Verified, pre-deployment and off-site backups hold only `watch.db`, `uploads/` and
  their manifests (checked by `tests/offsiteToken.test.ts`; confirmed on the first real off-site copy).
- **Railway volume snapshots do contain it.** They copy the whole volume, `secrets/offsite-github-token` included, and
  stay private inside the Railway project. Anyone who can restore a snapshot in that project can read the token, so
  it gives access to nothing that project access doesn't already.
- **The token can only write to `newimdb-backups`.** It can't read your library, and the backups it uploads are encrypted to
  a key the server doesn't hold.
- **If you think it leaked:** revoke it on GitHub (Settings, Developer settings, Fine-grained tokens). Then click **Remove**
  on Studio → Backups, create a new one with **Create the token on GitHub**, and paste it in. Revoking it on GitHub
  immediately makes any copy useless, including copies inside older Railway snapshots.
- **After restoring a Railway snapshot:** the restored volume brings back the token that was current then. If you've
  revoked it since, off-site uploads will fail and the dashboard says so; reconnect with a new token.
- **Before it expires** (one year after creation, as set by the creation link), create a new one the same way. If it
  lapses, the next weekly upload fails and the dashboard and alerts flag it (a failed or overdue off-site copy).

Alternatively, set the Railway variables. A token set as a variable takes precedence over one saved on the page. Off-site copies need three values:

| Variable | Value |
|---|---|
| `BACKUP_GITHUB_REPO` | `owner/name` of a **private** repository used only for backups. The system refuses to upload to a public one. |
| `BACKUP_GITHUB_TOKEN` | (or saved from Studio → Backups) A fine-grained personal access token with access to **only that repository** and the permission **Contents: Read and write**. Give it an expiry you'll remember, and replace it before then; the dashboard flags failed uploads. |
| `BACKUP_PUBLIC_KEY` | The public key, on one line (`-----BEGIN PUBLIC KEY-----\n…`). |

The matching **private key is not on the server**. Keep it in your password manager. Without it, the off-site copies can't be opened by anyone, including you.

To make a new key pair, run `node scripts/backup-keygen.ts <folder>` on your own computer. Copies made with an older key still need that older key, so keep it.

## Restoring

Every restore is a deliberate step that you approve. Before restoring, take a backup of the current state, even if it's broken: use Back up now, or `npm run backup:now`.

### From a verified backup on the volume
1. Pick the backup on Studio → Backups. Each `.tar.gz` has a `.json` manifest beside it, in `verified-backups/<kind>/`.
2. Check it on any machine: `tar -xzf <file> -C <new empty folder>`, then `node scripts/verify-backup.ts`, or follow `RESTORE.txt` inside the archive.
3. Stop the service, move the current `watch.db*` files into a dated folder (don't delete them), copy the backup's `watch.db` and `uploads/` into the volume root, and start the service. The full procedure is in `docs/recovery/RECOVERY.md` §3, "Restore production".

### From an off-site copy (if Railway or the volume is lost)
1. Download the `.swbk` file from your backup repository's release "offsite-backups".
2. On your computer, in a checkout of this repository with `npm install` done, run:
   ```bash
   node scripts/offsite-restore.ts specular-watch-….tar.gz.swbk --key backup-private-key.pem --out ./restore-$(date +%F)
   ```
   This decrypts the file and checks:
   - the encryption is authenticated, so any tampering is detected;
   - every file matches the archive's checksums;
   - the database's integrity and foreign keys;
   - every personal record against the inventory taken at backup time.
3. `restore-…/restored/` now holds `watch.db` and `uploads/`, ready to run locally (`DATA_DIR=… npm start`) or to copy onto a new volume as above.

### From a Railway snapshot
In Railway, open the service's volume, then **Backups**, and choose a snapshot and **Restore**.
- Restoring replaces the whole volume with that snapshot.
- Take a manual snapshot first, and lock it.
- The four locked `pre-sprint05-…` snapshots are the long-term recovery points from before Sprint 05.

## Off-site storage limits and Git history
- **Copies are release files, not commits.** Deleting a release file really frees its space. The backup repository's Git history only holds its README.
- **Limits:** off-site copies together are capped at 1 GB, and the oldest are dropped beyond that (never the newest). A single file over 1.9 GB is refused, to stay under GitHub's 2 GB limit per release file.
- **Git history check:** every upload records the size of the repository's Git history. If it passes 50 MB, something large was committed, and you get an alert, because Git keeps committed files forever and retention can't remove them.
- **This app's repository is public:** `.gitignore` excludes backups, archives (`*.tar`, `*.tar.gz`, `*.swbk`) and keys (`*.pem`) so none of them can be committed by accident.

## Pushes are checked
Pushing this branch deploys it, so a pre-push hook (`.githooks/pre-push`) first runs the secret scan (no databases, backups, keys or tokens in this public repository), the type check and the whole test suite, and refuses the push if any fails. GitHub Actions (`.github/workflows/ci.yml`) runs the same gates plus the dependency audit and production build on every push. `npm install` turns it on (`core.hooksPath`). Use `git push --no-verify` only in an emergency.

## Costs
- **Verified backups:** about 5 MB each, about 35 MB on the volume at full retention.
- **Off-site copies:** about 100 MB at full retention, inside GitHub's free limits for release files.
- **Railway snapshots:** incremental, billed as volume storage; today's changes are a few MB.

## Files
| Area | Location |
|---|---|
| Backup code | `src/lib/backup/guard/`: `token.ts`, `verified.ts`, `offsite.ts`, `envelope.ts`, `release.ts`, `runner.ts`, `health.ts`, `alerts.ts` |
| Scripts | `scripts/release-guard.ts`, `backup-now.ts`, `offsite-restore.ts`, `backup-keygen.ts` |
| Tests | `tests/backupGuard.test.ts`, `tests/releaseGuard.test.ts`, `tests/offsiteToken.test.ts`; restoration regressions in `tests/jsonBackupExact.test.ts`, `tests/backup.test.ts`, `tests/s5-data-backup.test.ts`, `tests/migrationSafety.test.ts`, `tests/safeMerge.test.ts` |
| Status | `verified-backups/status.json` on the volume |
