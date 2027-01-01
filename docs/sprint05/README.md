# Specular Watch: Sprint 05 package

**Start with `REPORT.md`.** The short version:
- Sprint 05 is built, tested and rehearsed on fictional and synthetic data.
- **Nothing has been pushed, deployed or migrated.**
- Your production data has not been touched or verified.

## What's in the ZIP
| Path | What |
|---|---|
| `source/` | The source at tag `sprint05-complete` (`git archive`). No `node_modules`, `.env`, database or credentials. |
| `specular-sprint05.bundle` | A full-history git bundle (every branch commit and tag). Verify it with `git bundle verify`, then clone it with `git clone -b claude/new-session-hzjnbk specular-sprint05.bundle`. |
| `docs/` | Every Sprint 05 document (listed in `REPORT.md`) and `verification/`: executed outputs for tsc, tests, e2e, audit, migrations, backup/restore and performance. |
| `screenshots/` | Desktop, tablet and phone screenshots of the fictional demo, plus `manifest.json`. Indexed in `docs/SCREENSHOT_INDEX.md`. |
| `recordings/` | Short screen recordings (WebM) of key flows. |
| `CHECKSUMS.sha256` | SHA-256 of every file in the package. |

## Running it locally
Requires Node 22.18 or newer.
```bash
cd source
npm ci
cp .env.example .env.local        # set OWNER_PASSWORD (12+ characters)
npm run build && npm start        # http://localhost:3000
```

An **empty** `DATA_DIR` starts a new library. **Never point a local copy at your production
database.** To try Sprint 05 with your own data, follow `DEPLOYMENT_CHECKLIST.md`: restore a backup
into an isolated folder and rehearse there.

## All data shown is fictional
Every title, character, journal entry, profile and bridge record in the screenshots, recordings,
tests and verification outputs was invented for this package ("Fictional …", "Starfall Tides" and
so on). The Ash HQ and Specular HQ counterparts are synthetic mocks, labelled "Mock" in the app.

## Next step (yours)
Sprint 05 does not deploy itself. Before any push to the deployment branch:
1. Stop the app for a maintenance window and take the production backup set
   (`scripts/rehearse/server-backup.sh`).
2. Keep two verified, encrypted copies off the service.
3. Run the isolated rehearsal (`scripts/rehearse/production-rehearsal.sh`).
4. Review its sanitized `SUMMARY.txt`.

Deployment then needs your separate, explicit approval. See `DEPLOYMENT_CHECKLIST.md`.
