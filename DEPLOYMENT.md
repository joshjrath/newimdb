# Deployment

Production is Railway, service `newimdb`, with a persistent volume mounted at `/data`. Railway builds and deploys
the deployment branch **on every push**. Releasing an update therefore means pushing once every gate has passed.
The owner's standing authorization, and when to involve them, are in [`CLAUDE.md`](CLAUDE.md).

## Gates, and what enforces each one

| # | Gate | Enforced by | On failure |
|---|---|---|---|
| 1 | No databases, backups, keys or tokens in the repo | `scripts/secret-scan.mjs` (pre-push hook and CI) | push refused |
| 2 | Type check | `npm run typecheck` (pre-push and CI) | push refused |
| 3 | All tests, including backup, restore and migration regressions | `vitest run` (pre-push and CI) | push refused |
| 4 | Dependency audit (production, high and above) | `npm audit` (CI, `release:check`) | CI red: fix before the next release |
| 5 | Production build | `next build` (CI, `release:check`; Railway builds too) | Railway build fails, and the old version keeps running |
| 6 | Verified pre-deployment backup, restore-tested | `scripts/release-guard.ts` (runs before `next start`) | the new version doesn't start, and data is untouched |
| 7 | Migration rehearsed on a restored copy, personal records identical, then re-verified after migrating for real | release guard | the new version doesn't start, and data is untouched |
| 8 | Post-deployment checks | the session that deployed: logs, `/api/health`, `/login`, changed pages | investigate, fix forward, or redeploy the previous version |

Run gates 1–5 locally in one go with `npm run release:check`.

## Migration rehearsal on real data (before pushing a new migration)
The release guard rehearses every migration on a restored copy during deployment, and refuses to migrate if anything
differs. Also rehearse before pushing, on an **isolated copy** of production, so a problem is found before a deployment:
1. Take a fresh backup copy of production **read-only**: a verified backup file from `verified-backups/` or an
   off-site copy. Never work on the live file.
2. Put it in a private scratch folder, outside this repository.
3. Run `DATA_DIR=<copy folder> node scripts/release-guard.ts` with the new code. It must report `migrated N → M` with
   personal records identical, and `scripts/verify-backup.ts` must pass on the result.
4. Securely delete the copy afterwards. Never commit it, screenshot it or log its contents. Report only counts and pass/fail.

## Deploying
```bash
npm run release:check          # gates 1–5
git push origin <deployment branch>   # pre-push hook re-runs gates 1–3
```
Then follow the deployment in Railway, or in its logs:
- `[release-guard] backed-up …` or `[release-guard] migrated …`: OK;
- `[release-guard] BLOCKED …`: the new version didn't start, and the old one keeps serving until Railway gives up. The
  reason is in the log, on Studio → Backups, and in the inbox.

Post-deployment checks:
- `GET /api/health` returns 200;
- `GET /login` returns 200;
- owner pages redirect to login without a session, and owner APIs return 401 without a session;
- the changed feature works, checked with fictional data locally and only by viewing in production;
- `[backup] status: …` appears in the logs within about 2 minutes.

## Rolling back
- **Code only** (no migration in the release): in Railway, open Deployments, then ⋯ → Redeploy on the previous deployment.
- **After a migration:** the previous code refuses a newer schema. Fix forward, or follow
  [`DISASTER_RECOVERY.md`](DISASTER_RECOVERY.md) to restore the pre-deployment backup. That restore is irreversible,
  so it needs the owner's approval.

## One-time configuration (already done)
- Railway start command: `npm start`, which runs the release guard and then `next start`.
- Railway volume backups: daily, weekly and monthly schedules enabled.
- Railway variables: `BACKUP_GITHUB_REPO` and `BACKUP_PUBLIC_KEY` are set.
- Off-site token: a fine-grained token with access to `newimdb-backups` only, Contents read/write. Only the owner can
  create it. They paste it once into Studio → Backups (or set `BACKUP_GITHUB_TOKEN` in Railway), and after that off-site
  copies run weekly by themselves.
- `npm install` activates the pre-push hook (`core.hooksPath .githooks`).
