# Sprint 04 deployment checklist (superseded: final schema is now v35)

> **Updated in Sprint 05.** Sprint 04 alone will not be deployed: the next deployment, if approved,
> is `sprint05-complete` at **schema v35** (production v24 → v35 in one start). Follow
> **`docs/sprint05/DEPLOYMENT_CHECKLIST.md`**. It has the same safety rules and the 13 owner steps with
> exact commands, plus the Sprint 05 rehearsal scripts (`scripts/rehearse/*`). The list below is kept
> as the Sprint 04 record. Where it says v33, `sprint04-complete` or "steps A–E", read v35,
> `sprint05-complete` and the Sprint 05 steps 1–13. Everything in "Status" below still holds:
> nothing has been done against production.

**Status: not authorised.**
- Nothing in this list has been done against production.
- No push, deployment or production migration has happened.
- Steps A–E happen **before any push** to `claude/new-session-hzjnbk`. Railway auto-deploys that
  branch, so a push *is* a deployment.
- Approval to develop Sprint 04 is not approval to deploy Sprint 01, 02, 03 or 04.

Production is *reported* to run commit `b867977` at schema v24. This session has no Railway
access, so that is **unverified**. Step A confirms it.

`b867977` already has everything steps A–B need (`npm run inventory`, `npm run backup:full`, the
`DATA_FREEZE` guard on by default). So the real data can be backed up and rehearsed without
deploying anything new.

## Migrations this deployment would run

| From | To | What | Kind |
|---|---|---|---|
| v24 | v25–v27 | Sprint 01–02 (multi-format schema, backup v3 foundations) | additive + verified rebuilds |
| v27 | v29 | Sprint 03 (intelligence, life, recovery) | additive |
| v29 | v30 | widen three CHECK lists: arena subjects, board entities, relation types | **verified rebuild** (row-by-row digest check; rolls back on any mismatch) |
| v30 | v31 | anime/franchise/characters/rating lab/games/collection/challenges tables + new columns with defaults | additive |
| v31 | v32 | moments, memories, wiki, hall of fame, awards, FTS5 search index, recently-deleted columns | additive |
| v32 | v33 | offline receipts, passkeys, push subscriptions, import batches, Ecosystem Bridge | additive |
| v33 | v34 | *(Sprint 05)* bridge event outcomes: widen `bridge_event.status` | **verified rebuild** |
| v34 | v35 | *(Sprint 05)* Time Machine, rating intelligence, drafts/tournaments/matchups, journal, profile, bridge reliability, sync resolution, library health: 22 tables, 13 columns with defaults | additive |

Before the first migration the app writes and verifies `backups/…auto-before-schema-25.db` (for a
v24 start; generally `auto-before-schema-<current+1>.db`). If that copy can't be created and
verified, it refuses to migrate.

## A. Confirm what production is (read-only)
1. In Railway, note the deployed commit. Expected: `b867977`. If it isn't, stop and compare
   before continuing.
2. In the Railway service variables, confirm:
   - `DATA_FREEZE` is unset or `on` (never `off`);
   - `BACKGROUND_JOBS=off` for the whole verification window;
   - `BRIDGE_ALLOW_LOCALHOST` is **unset** (development only).

   Changing a variable restarts the same commit. It doesn't deploy new code.
3. `railway ssh`, then run:
   - `node -e "console.log(require('better-sqlite3')(process.env.DATA_DIR+'/watch.db',{readonly:true}).prepare('SELECT version FROM schema_version').get())"`.
     Expected: `{ version: 24 }` for `b867977`.
   - `npm run inventory -- --out /tmp/prod-inventory.json`. This is read-only: personal-record
     counts and fingerprints, with no content.

## B. Fresh full backup, off the deployment volume
4. Still in `railway ssh`: `npm run backup:full -- --out /tmp/bk`. This is SQLite's online
   backup, and it includes `uploads/`. Note the printed SHA-256.
5. Copy the `.tar` and `prod-inventory.json` **off the volume**, to your own computer or storage.
   Keep a second copy somewhere else.
6. Check the SHA-256 of each downloaded copy against step 4.

## C. Verify and restore in isolation (on your computer, never in production)
7. `npm run backup:verify -- specular-watch-full-*.tar --into ./restore-test --against prod-inventory.json`

   All of these must print PASS: checksums; integrity; foreign keys; every personal fingerprint
   matches both the backup-time inventory and `prod-inventory.json`; every table byte-identical;
   every referenced upload present and readable.
8. Start the **old** commit (`b867977`) on the restored copy with
   `DATA_DIR=./restore-test DATA_FREEZE=on BACKGROUND_JOBS=off` and spot-check it by eye.

## D. Rehearse every migration path on copies of the real database
9. Copy the restored folder three times: `rehearsal-direct/`, `rehearsal-stepwise/`,
   `rehearsal-s03/`.
10. **Direct v24 → v35** *(Sprint 05: use `node scripts/rehearse/migrate.ts` from `sprint05-complete`; see the Sprint 05 checklist, step 7)*. Originally: run `sprint04-complete` against `rehearsal-direct` with
    `DATA_DIR=… DATA_FREEZE=on BACKGROUND_JOBS=off`.
11. **Stepwise v24 → v25 → v27 → v29 → v33:** run `sprint01-complete`, `sprint02-complete`,
    `sprint03-complete`, then `sprint04-complete` against `rehearsal-stepwise`. This covers a
    deployment that restarts part-way, or an earlier sprint deployed first.
12. **Via Sprint 03:** run `sprint03-complete` then `sprint04-complete` on `rehearsal-s03`
    (the path if Sprint 03 were ever deployed on its own first).
13. For each copy: `npm run inventory -- --out after.json --compare prod-inventory.json`.

    Required: **"Personal records: IDENTICAL (every fingerprint matches)"**. The only allowed
    additions are record kinds the old schema couldn't hold (e.g. external ids lifted from legacy
    columns); the report lists them. Tables listed as "content changed" must be only those that
    gained columns with defaults (character, character_role, goal, media_access, media_detail,
    rating_criterion, list, list_item, schema_version) or the derived search index.
14. Compare the three migrated copies with each other:
    `npm run inventory -- rehearsal-stepwise/watch.db --compare after-direct.json` → IDENTICAL.
15. Open each migrated copy in the app and check by eye: ratings, episode states, rewatches,
    rankings, lists, shared records, artwork, the new Anime HQ / Characters / Search pages.
16. Back up a migrated copy and verify it: `npm run backup:full` then `npm run backup:verify`
    (all PASS). This proves the v35 backup covers every new record type. *(Sprint 05:
    `node scripts/rehearse/restore.ts` does this plus a row-by-row compare, and
    `node scripts/rehearse/serve.ts` checks pages and uploads as the owner.)*
17. Rollback rehearsal:
    - restore the original `.tar` into a new folder, run `b867977` on it, and confirm the
      fingerprints match `prod-inventory.json`;
    - also restore from the migration's own `auto-before-schema-25.db` (schema 24) and compare.

**Stop if any personal fingerprint differs or any check fails.** Investigate before anything else.

## E. Present results, then ask for approval
18. Report the exact outputs of steps 3–17: commit, schema, checksums, PASS lines and fingerprint
    comparisons.
19. Only after your explicit approval:
    - push `claude/new-session-hzjnbk`;
    - Railway deploys and migrates with the automatic, verified pre-migration backup.
20. After the deployment:
    - `npm run inventory -- --compare /tmp/prod-inventory.json` on the server must be IDENTICAL;
    - keep `BACKGROUND_JOBS=off` until you've checked the app; then re-enable it.
      `DATA_FREEZE` stays on.

## New configuration (all optional; nothing is required to deploy)

| Variable | Needed for | If unset |
|---|---|---|
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN` | Passkeys. **Set both in production** (e.g. your domain and `https://your-domain`) so the relying party never comes from request headers. | Derived from the request host (works, but less strict) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push to installed iPhone/iPad apps | Push shows "Unconfigured"; in-app notifications still work |
| `BRIDGE_SECRET_KEY` (32+ chars) | Storing tokens that Ash HQ / Specular HQ issue to this app | Outbound bridge calls stay off; inbound feeds still work |
| `STEAM_API_KEY`, `STEAM_ID` | Live Steam import | Steam import accepts your exported file only |
| `BRIDGE_ALLOW_LOCALHOST` | Development only | Must stay unset in production |

Never put values in the repository. Set them in Railway only, after deployment approval.

## Things to know after deployment
- **Service worker.** The first visit registers `/sw.js?v=<commit>`. It caches only static app
  files, icons, fonts and the personal-data-free `/offline` page — never `/api`, pages or backups.
  A later deployment shows "New version available — Reload"; nothing reloads by itself.
- **Backups and devices.** Passkey public keys are backed up (so a restore can't lock you out of
  passkey sign-in; password sign-in always remains). Push subscriptions are not: re-enable
  notifications on each device after a restore. Bridge connection tokens are never exported:
  re-issue them in Studio → Connected apps after a restore.
- **Search index** is derived and rebuilt automatically; it is excluded from fingerprints.

## Rollback (if needed after deployment)
- Set the service back to commit `b867977` (Railway "redeploy" of the previous deployment).
- Replace `watch.db` with the verified backup:
  - move the current `watch.db*` into a dated folder, never delete it;
  - then extract the step-4 `.tar` into `DATA_DIR`.
- Run `npm run inventory -- --compare prod-inventory.json` to confirm.
- Anything recorded after the deployment exists only in the moved v33 copy; the older commit
  can't hold the new record types, so don't import a v33 backup into it. Export what you need
  first (Studio → Import & backup) and keep the moved v33 copy.
- Full procedure: `docs/recovery/RECOVERY.md`.

## What Claude could not do from this environment
This session has no Railway access, so steps A–D against the real database have **not** been
performed. Every migration, backup and restore result in the Sprint 04 report was produced on
fictional data (the Sprint 01 v24 baseline, the Sprint 03 v29 copy and the 6,002-title synthetic
library). Steps A–D need either you running the commands above, or access you choose to grant.
