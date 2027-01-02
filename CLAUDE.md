# Entertainment OS: standing rules for every change

This is the owner's private entertainment tracker, used for real. **Pushing the
deployment branch deploys it to production** (Railway auto-deploys on push). These rules are
permanent and apply to every session, whatever the conversation history says.

## The owner's standing authorization
The owner has authorized deploying any update **they explicitly requested** (feature,
improvement or fix) without asking again, **provided every gate below passes**. Don't ask for
routine deployment confirmation. Don't ask them to take backups, download files or run migrations:
that is automated.

Involve the owner **only** when:
- personal authentication is needed (a login, a token only they can create);
- it would cost money (a new paid service or plan);
- an operation is irreversible (deleting data or backups, restoring over production);
- you find a significant security risk;
- data preservation **can't be verified**;
- an external service needs their authorization.

## Data: never negotiable
- Never lose, replace, reset, silently modify, duplicate or corrupt production data. This covers libraries, progress,
  episode and chapter tracking, ratings, assessments, rankings and their exact order, lists, notes, memories,
  voice notes, provider identifiers, timestamps, profiles, authentication, integrations and Bridge connections.
- Never restore over, or overwrite, the live database automatically.
- Never edit a shipped migration (`src/lib/db.ts` `MIGRATIONS`). Add a new one. Migrations are additive.
  Never drop a column or table because it looks unused.
- Don't overwrite manually corrected metadata. Don't auto-merge records that may be distinct.
  Don't fabricate history to fill a feature.
- Every new table must be in the backup inventory (`src/lib/backup/inventory.ts`) and the JSON backup
  (`src/lib/repo/ecoBackup.ts`), or be explicitly marked volatile. `tests/s5-data-backup.test.ts` enforces this.
- Keep existing backups. Never delete the only known-good backup. Don't touch `preserved/` and `backups/`
  on the volume, or the locked Railway snapshots.
- Restoration environments must not run live sync or touch external accounts. Keep live Ecosystem Bridge
  connections disabled unless the owner enables them. Never send private data (voice notes, reviews, viewing history)
  to other ecosystem apps.

## Privacy: the repository is PUBLIC
- Never commit databases, backups, archives, keys, tokens or `.env` files. `scripts/secret-scan.mjs` blocks this
  in the pre-push hook and in CI.
- Never put real production data, private notes, credentials or personal records in screenshots, logs,
  fixtures, test data or review packages. Use fictional fixtures and sanitized summaries. Never present fixture
  data as live.
- Don't include model identifiers or the owner's email in commits or files.

## Release gates (all mandatory, in order)
See [`DEPLOYMENT.md`](DEPLOYMENT.md) for details.
1. Inspect the current implementation. Implement the request, with tests for new behaviour.
2. `npm run release:check`: secret scan, dependency audit, type check, all tests and the production build.
3. If the change adds a migration: rehearse it on an **isolated copy** of real production data
   (`scripts/release-guard.ts` against a copy; see DEPLOYMENT.md). Every personal record must come through identical.
4. Push the deployment branch. The pre-push hook re-runs the gates, and CI runs them again.
5. On Railway, the start command runs the **release guard**: a verified, restore-tested pre-deployment backup. For a
   migration, it rehearses on a restored copy, migrates, and re-verifies. Anything failing blocks the start and leaves data untouched.
6. After the deploy: watch the logs for the guard's result, then check `/api/health`, `/login` and the changed pages,
   and confirm the update is live.

If any gate fails: **don't deploy**. Investigate and fix, or report why it can't be verified.
Never bypass with `--no-verify` or `RELEASE_GUARD=skip` except in a genuine emergency, and tell the owner.

## Backups (automatic; see [`AUTOMATED_BACKUPS.md`](AUTOMATED_BACKUPS.md))
The app runs these itself:
- daily verified backups;
- weekly isolated restore tests;
- weekly encrypted off-site copies to the private repository `newimdb-backups`;
- pre-deployment backups;
- alerts for any of the above failing.

Railway runs its own daily, weekly and monthly volume snapshots. Recovery runbook: [`DISASTER_RECOVERY.md`](DISASTER_RECOVERY.md).

## Working conventions
- Stack: Next.js 15, better-sqlite3, vitest, zod v4. Node ≥ 22.18. Scripts are run by Node with type stripping,
  so modules they import use explicit `.ts` import paths and no TS parameter properties.
- Data lives in `DATA_DIR` (Railway: the volume at `/data`): `watch.db`, and files under `uploads/`.
- Reuse the existing write paths (`src/lib/repo/*`, `src/lib/s4/track/capture.ts`) so checks, audit and undo apply.
- Don't open pull requests unless asked. Commit only what the change needs.
- Stop only the processes you started. Don't run `playwright install`.
- Voice capture, site-wide: once recording starts it keeps listening until the owner presses Stop. Pauses in speech,
  the browser ending recognition, closing the sheet and navigating must not end it (`tests/voiceListening.test.ts`).
- Clicks must respond immediately: `src/app/loading.tsx` shows the real frame at once; keep heavy work cached or streamed.
