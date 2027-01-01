# Sprint 03 deployment checklist

**Status: not authorised.**
- Nothing in this list has been done against production.
- No push, deployment or production migration has happened.
- Steps A–E happen **before any push** to `claude/new-session-hzjnbk`. Railway auto-deploys that
  branch, so a push *is* a deployment.

The currently deployed commit, `b867977`, already has everything steps A–B need:
- `npm run inventory`
- `npm run backup:full`
- the `DATA_FREEZE` guard, on by default

So the real data can be backed up and rehearsed without deploying anything new.

## A. Confirm what production is (read-only)
1. In Railway, note the deployed commit. It is expected to be `b867977`. If it isn't, stop and
   compare before continuing.
2. In the Railway service variables, confirm:
   - `DATA_FREEZE` is unset or `on` (never `off`);
   - set `BACKGROUND_JOBS=off` for the verification window.

   Changing a variable restarts the same commit. It doesn't deploy new code.
3. `railway ssh`, then run:
   - `sqlite3 "$DATA_DIR/watch.db" "SELECT version FROM schema_version"` (or
     `node -e` with better-sqlite3). Expected: `24` for `b867977`.
   - `npm run inventory -- --out /tmp/prod-inventory.json`. This is read-only: personal-record
     counts and fingerprints, with no content.

## B. Fresh full backup, off the deployment volume
4. Still in `railway ssh`: `npm run backup:full -- --out /tmp/bk`. This is SQLite's online backup,
   and it includes `uploads/`. Note the printed SHA-256.
5. Copy the `.tar` and `prod-inventory.json` **off the volume**, to your own computer or storage
   (e.g. `railway ssh` + `cat … | base64`, or a temporary download). Keep a second copy.
6. Check the SHA-256 of each downloaded copy against step 4.

## C. Verify and restore in isolation (on your computer, never in production)
7. `npm run backup:verify -- specular-watch-full-*.tar --into ./restore-test --against prod-inventory.json`

   All of these must print PASS:
   - checksums;
   - integrity;
   - foreign keys;
   - every personal fingerprint matches both the backup-time inventory and `prod-inventory.json`;
   - every table byte-identical;
   - every referenced upload present and readable.
8. Start the **old** commit (`b867977`) on the restored copy with
   `DATA_DIR=./restore-test DATA_FREEZE=on BACKGROUND_JOBS=off` and spot-check it by eye.

## D. Rehearse the full migration path on copies of the real database
9. Copy the restored folder twice: `rehearsal-direct/` and `rehearsal-stepwise/`.
10. **Direct v24 → v29:**
    - Run the `sprint03-complete` commit against `rehearsal-direct` with
      `DATA_DIR=… DATA_FREEZE=on BACKGROUND_JOBS=off`.
    - The app first writes and verifies `backups/…auto-before-schema-25.db`, then migrates.
11. **Stepwise v24 → v25 → v27 → v29:** run `sprint01-complete`, then `sprint02-complete`, then
    `sprint03-complete` against `rehearsal-stepwise`. This covers the case where a later
    deployment restarts part-way.
12. For each copy:

    `npm run inventory -- --out after.json --compare prod-inventory.json`

    Required: **"Personal records: IDENTICAL (every fingerprint matches)"**. The only allowed
    additions are record kinds the old schema couldn't hold (e.g. external ids lifted from the
    legacy columns), and the report lists them.
13. Open each migrated copy in the app and check by eye: ratings, episode states, rewatches,
    rankings, lists, shared records and artwork.
14. Rollback rehearsal:
    - restore the original `.tar` into a new folder, run `b867977` on it, and confirm the
      fingerprints match `prod-inventory.json` again;
    - also restore from the migration's own `auto-before-schema-25.db`.

**Stop if any personal fingerprint differs or any check fails.** Investigate before anything else.

## E. Present results, then ask for approval
15. Report the exact outputs of steps 3–14: commit, schema, checksums, PASS lines and fingerprint
    comparisons.
16. Only after your explicit approval:
    - push `claude/new-session-hzjnbk`;
    - Railway deploys and migrates with the same automatic, verified pre-migration backup.
17. After the deployment:
    - run `npm run inventory -- --compare /tmp/prod-inventory.json` on the server. It must be
      identical;
    - keep `BACKGROUND_JOBS=off` until you've checked the app;
    - then re-enable it. `DATA_FREEZE` stays on.

## Rollback (if needed after deployment)
- Set the service back to commit `b867977` (Railway "redeploy" of the previous deployment).
- Replace `watch.db` with the verified backup:
  - move the current `watch.db*` into a dated folder, never delete it;
  - then extract the step-4 `.tar` into `DATA_DIR`.
- Run `npm run inventory -- --compare prod-inventory.json` to confirm.
- Full procedure: `docs/recovery/RECOVERY.md`.

## What Claude could not do from this environment
This session has no Railway access, so steps A–D against the real database have **not** been
performed. Every migration, backup and restore result in the Sprint 03 report was produced on
fictional data. Steps A–D need either you running the commands above, or access you choose to
grant.
