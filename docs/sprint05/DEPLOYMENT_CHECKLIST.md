# Sprint 05 deployment checklist (final schema: v35)

**Status: not authorised.**
- Nothing in this list has been done against production.
- There has been no push, no deployment and no production migration.
- Live Ecosystem Bridge connections are not enabled.
- Railway auto-deploys `claude/new-session-hzjnbk`, so **a push is a deployment**. Every step up to 11 happens before any push.
- Approval to develop Sprint 05 is not approval to deploy Sprint 01, 02, 03, 04 or 05.

## Facts

- **Production is *reported* to run commit `b867977` at schema v24.** Sprint 01–04 were never deployed. This session has no Railway access, so this is **unverified**. Step 1 confirms it.
- **Final code** is the `sprint05-complete` tag, schema v35. Deploying it migrates v24 → v35 in one start. Each step runs in its own transaction, and before the first step a verified safety copy is written: `backups/…auto-before-schema-25.db`.
- **`b867977` already has what steps 1–5 need:**
  - `npm run inventory`
  - `npm run backup:full`
  - `DATA_FREEZE` on by default

  So the real data can be backed up without deploying anything.
- **Steps 6–10 run on your own computer**, on a checkout of `sprint05-complete`:
  - `git clone` or a worktree, then `npm ci`, then `npm run build`;
  - worktrees of `sprint01-complete` … `sprint04-complete` for the stepped path;
  - each worktree needs `node_modules`, so run `npm ci` in it or symlink it.

## 1. Confirm the production commit and schema (read-only)
```sh
# In Railway, note the deployed commit. Expected: b867977. If not, stop and compare first.
railway ssh
node -e "console.log(require('better-sqlite3')(process.env.DATA_DIR+'/watch.db',{readonly:true}).prepare('SELECT version FROM schema_version').get())"
#   expected: { version: 24 }
```

## 2. Controlled data freeze, background jobs off
In the Railway service variables, set or confirm these. Changing a variable restarts the same
commit; it does not deploy.
- `BACKGROUND_JOBS=off`, for the whole window.
- `DATA_FREEZE` unset or `on`. Never `off`.
- `BRIDGE_ALLOW_LOCALHOST` unset.

Then stop making changes in the app (no rating, logging or imports) until step 12.

## 3. Fresh, complete, consistent backup (DB, uploads, other persistent data)
```sh
railway ssh
npm run inventory -- --out /tmp/prod-inventory.json     # read-only: counts + fingerprints, no content
npm run backup:full -- --out /tmp/bk                      # SQLite online backup + uploads/ + poster cache + manifest
sha256sum /tmp/bk/specular-watch-full-*.tar /tmp/prod-inventory.json
ls -la "$DATA_DIR"                                        # note anything else persistent besides watch.db*, uploads/, cache/, backups/
```
The full backup contains:
- `watch.db`
- `uploads/`
- `cache/posters`
- `inventory.json`
- `checks.json`
- `MANIFEST.sha256`
- `RESTORE.txt`

If `ls` shows any other persistent file, copy it too.

## 4. Verify integrity and checksums
Download the `.tar` and `prod-inventory.json`. On your computer:
```sh
sha256sum specular-watch-full-*.tar prod-inventory.json   # must equal step 3
tar -tf specular-watch-full-*.tar | head                   # readable archive
```

## 5. Store verified copies off the service
Keep at least two copies, in two places, off the Railway volume: your computer plus other storage.
Never delete existing backups, including earlier `backups/*.db` on the volume.

## 6. Restore in isolation (never in production)
```sh
npm run backup:verify -- specular-watch-full-*.tar --into ./restore-test --against prod-inventory.json
```
Everything must print PASS:
- archive checksums;
- `PRAGMA integrity_check`;
- foreign keys;
- every personal fingerprint against the backup-time inventory **and** `prod-inventory.json`;
- every table byte-identical;
- every referenced upload present and readable;
- upload SHA-256.

Then open the **old** commit on it by eye: `b867977` with `DATA_DIR=./restore-test DATA_FREEZE=on BACKGROUND_JOBS=off`.

## 7. Rehearse the migration with the final Sprint 05 code
These run from the `sprint05-complete` checkout. The inputs are only read. Each run copies into a new folder.
```sh
# Direct v24 → v35
node scripts/rehearse/migrate.ts --in ./restore-test/watch.db --work ./rh-direct --out ./rh-direct.txt
# Stepped through every sprint's final code (restarts part-way, or an earlier sprint deployed first)
node scripts/rehearse/migrate.ts --in ./restore-test/watch.db --work ./rh-stepped --out ./rh-stepped.txt \
  --code ../wt-sprint01-complete --code ../wt-sprint02-complete --code ../wt-sprint03-complete --code ../wt-sprint04-complete
# Direct and stepped must end identical
node scripts/rehearse/compare-dbs.ts ./rh-direct/watch.db ./rh-stepped/watch.db --out ./rh-compare.txt
# A failure or kill part-way must leave the library unchanged
node scripts/rehearse/interrupt.ts --in ./restore-test/watch.db --large ./restore-test/watch.db --work ./rh-interrupt --out ./rh-interrupt.txt
```
The interrupt script works from any older version. It breaks the first pending migration, then
the last one, then kills the process part-way, and checks each time that nothing changed and that
the next start completes.

## 8. Compare every personal record, id and relationship
Each `migrate.ts` report must end **ALL CHECKS PASSED**, including:
- every pre-existing table row-by-row identical on its pre-existing columns (ids, values, soft-delete stamps);
- personal fingerprints identical;
- uploads unchanged;
- a verified pre-migration snapshot identical to the input;
- a re-run that changes nothing;
- the source unchanged.

Also:
```sh
npm run inventory -- ./rh-direct/watch.db --compare prod-inventory.json    # "Personal records: IDENTICAL"
node scripts/rehearse/restore.ts --in ./rh-direct/watch.db --work ./rh-backup --out ./rh-backup.txt   # v35 full backup covers everything
```
The only allowed differences are record kinds the old schema couldn't hold. The report lists them
as "new", never as changed.

## 9. Verify records and uploads are accessible
Run this on the `sprint05-complete` checkout after `npm run build`. It uses a local port and a
throwaway password. The server is stopped afterwards.
```sh
node scripts/rehearse/serve.ts --data ./rh-backup/restored-1 --port 3260 --out ./rh-ui.txt
```
The report must show:
- a signed-in owner;
- title, character, journal, tournament and draft pages opening;
- every uploaded file served byte-identical;
- uploads private before sign-in.

Then open it in a browser (`DATA_DIR=./rh-backup/restored-1 DATA_FREEZE=on BACKGROUND_JOBS=off npm start`) and check by eye:
- ratings, episode states and rewatches;
- rankings and lists;
- shared records;
- artwork and attachments;
- the journal and the profile preview.

## 10. Test restore and rollback
```sh
# Rollback drill: pre-migration backup → migrate → restore it → open with the previous release
node scripts/rehearse/restore.ts --in ./restore-test/watch.db --work ./rh-rollback --out ./rh-rollback.txt --rollback-code ../wt-b867977
# Logical (JSON) round trip of the migrated copy
REHEARSE_IN=./rh-direct/watch.db REHEARSE_WORK=./rh-logical REHEARSE_OUT=./rh-logical.txt \
  npx vitest run -c vitest.rehearse.config.ts scripts/rehearse/logical.rehearse.ts
```
`../wt-b867977` is a worktree of the production commit: `git worktree add ../wt-b867977 b867977`, with `node_modules`.

**Stop if any check fails or any personal fingerprint differs.** Investigate before anything else.

## 11. Present the results
Report the exact outputs of steps 1–10:
- commit, schema and checksums;
- every PASS/FAIL line;
- fingerprint comparisons;
- the `rh-*.txt` files.

## 12. Separate, explicit deployment approval
Only after your explicit approval:
1. Push `claude/new-session-hzjnbk` at `sprint05-complete`. Railway deploys and migrates, with the automatic verified pre-migration copy.
2. On the server, `npm run inventory -- --compare /tmp/prod-inventory.json` must say IDENTICAL.
3. Keep `BACKGROUND_JOBS=off` until you have checked the app. `DATA_FREEZE` stays on.
4. Re-authorise Ecosystem Bridge connections only when you decide to enable them. Older connections have no approved host and send nothing until you do.

## 13. If something is wrong after deployment: rollback
1. Redeploy the previous deployment (`b867977`) in Railway.
2. Move the current `watch.db*` into a dated folder. Never delete it.
3. Extract the step-3 `.tar` into `DATA_DIR`.
4. Run `npm run inventory -- --compare prod-inventory.json`. It must say IDENTICAL.

Anything recorded after the deployment exists only in the moved v35 copy. The older commit can't
hold the new record types, so don't import a v35 backup into it. Export what you need first, and
keep the moved copy.

## Configuration notes
- **No new variable is required.** Optional variables are unchanged from Sprint 04 (`docs/sprint04/DEPLOYMENT_CHECKLIST.md`).
- **`PORT`** must be set to the port the app listens on. Railway sets it automatically. The public
  profile's robots check calls the server over `127.0.0.1:$PORT`. If `PORT` is wrong, `/u` safely
  falls back to `noindex`.
- **Recommended:** set `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` to the production host, so passkeys
  never depend on the request's Host header.
- **Bridge connections created before Sprint 05** have no approved host. They show "host not
  approved" and send nothing until you press Re-authorise. No integration is live until you set one up.
- **After any restore:**
  - sign in again;
  - turn push notifications back on per device;
  - re-issue bridge tokens.

  Profile links keep working, because only their hashes are stored. See `BACKUP_RESTORE_REPORT.md` for the volatile tables.

## What Claude could not do from this environment
This session has no Railway access. None of steps 1–13 has been performed against the real
database. Every migration, backup, restore and UI-access result in the Sprint 05 reports was
produced on fictional or synthetic copies:
- the v24 baseline;
- the v29 copy;
- the v33 demo;
- the 6,002-title library;
- the Sprint 05 demo.

Production verification must never be claimed from them.
