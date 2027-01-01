# Sprint 05: production backup, isolated rehearsal, deployment and rollback

**Status:**
- **Authorised (by the owner):** the production backup, isolated restore and migration rehearsal
  against the Sprint 05 code.
- **Not authorised:** pushing, deploying, or migrating the live database. Each needs separate,
  explicit approval after the rehearsal results have been reviewed.
- **Live Ecosystem Bridge connections stay disabled throughout.**
- Railway auto-deploys `claude/new-session-hzjnbk`, so **a push is a deployment**.

**What has and hasn't been done:**
- Claude's session has **no Railway access**: no CLI, no token, and the network blocks Railway. So
  **none of the production steps below has been performed**, and no production verification is
  claimed.
- Every command below was dress-rehearsed end to end on a **synthetic** stand-in: a fictional v24
  library with uploaded images, existing backups and a poster cache, in a folder set up like a
  Railway volume. The server side used the production commit's own scripts. The results are in
  `verification/dress-rehearsal-*.txt`.
- Two Railway-specific points could not be tested, and are marked ⚠ below:
  - the `railway ssh` file-transfer form;
  - how Railway handles a start-command change.

## Facts established from the code

| Fact | Source |
|---|---|
| GitHub's deployment branch points at `b867977` (checked with `git ls-remote`). The running deployment's commit must still be confirmed in Railway. | verified in this session |
| **Where the database is.** Production (`b867977`) resolves its database as `DATABASE_FILE` if set. Otherwise it uses `<data folder>/watch.db`, where the data folder is `DATA_DIR`, else `RAILWAY_VOLUME_MOUNT_PATH`, else `/data` (if it's a separate disk), else `./data` (not persistent). | `b867977:src/lib/db.ts` |
| **Where uploads, cache and backups are.** Uploads, the poster cache and `backups/` live in the **data folder**, not next to `DATABASE_FILE`. If the two differ, the production backup script looks for uploads in the wrong place; the server block below stops in that case. | `b867977:scripts/full-backup.ts` |
| **`inventory` needs the database path.** It is `npm run inventory -- <watch.db> [--out file] [--compare file]`; without a path it exits with a usage error. This corrects the earlier checklist. | `b867977:scripts/inventory.ts` |
| **`DATA_FREEZE` is not a write lock.** At `b867977` it only pauses 8 named automations. Your own edits still write. The episode sync (every 15 minutes) and the release record on startup also write. `BACKGROUND_JOBS` does not exist at `b867977`. | `b867977:src/lib/freeze.ts`, `src/instrumentation-node.ts` |
| **No offline queue in production.** `b867977` has no service worker or offline queue, so nothing can sync in by itself once the app is stopped. | `b867977` tree |
| **The old app doesn't refuse a newer database.** `b867977` **opens a v35 database without refusing** (tested). Starting the old app on a migrated database must therefore never happen. | dress rehearsal |
| **Migration prunes old automatic backups.** The Sprint 05 migration's pre-migration snapshot **deletes the oldest automatic backups** in `backups/`, keeping the newest few; manual and "before-schema" copies are kept. This was tested: 6 older automatic copies became 4. The backup set below copies `backups/` off the volume first. | dress rehearsal |

## A. Maintenance window: a real write lock

Because `DATA_FREEZE` doesn't stop writes, the window works by **not running the app at all**,
while keeping the container (and its volume) available for `railway ssh`.

1. **Stop using the app everywhere.** Close it on every device and browser tab. Don't import
   anything. (Production has no offline queue, so nothing is waiting to sync.)
2. **In Railway, confirm which deployment is active and its commit.** It should be `b867977`. The
   branch on GitHub is at `b867977`, so a redeploy builds the same code. If the active deployment
   is anything else, **stop** and report it.
3. **Service → Settings → Deploy → Custom Start Command:** `sleep infinity`.
   - ⚠ If a **Healthcheck Path** is set, clear it for the window. Otherwise the sleeping
     deployment never becomes healthy, and Railway keeps the old (running) one active.
   - Apply the change. Railway redeploys the same commit, with the volume mounted and no app
     running.
4. **Check that the app is really stopped:**
   - the site no longer loads;
   - the block in B.1 prints no "STOP: the app is still running" line.
5. **Leave these service variables as they are.** Don't add `DATABASE_FILE`, and don't change
   `DATA_DIR`.
6. **Ending the window** (after B.5, or when you choose):
   - clear the custom start command;
   - restore the healthcheck path;
   - apply.

   The same `b867977` code starts again. It doesn't write a new "after-update" snapshot, because
   this release is already recorded. Anything you change after this point is **not** in the
   backup. That's fine for the rehearsal; the final backup before any deployment (section D) is
   taken in a new window.

## B. Backup on the server (inside `railway ssh`)

**1.** Open `railway ssh` for the service, go to the app folder (where `package.json` is), and
paste `scripts/rehearse/server-backup.sh`. It's in the Sprint 05 package; it is plain shell plus
the **deployed** commit's own `npm run inventory` / `npm run backup:full`. It:
- prints `DATABASE_FILE`, `DATA_DIR`, `RAILWAY_VOLUME_MOUNT_PATH` and the resolved data folder and
  database (the app's own rules);
- stops if the database is missing, outside the data folder, or in a non-persistent folder;
- stops if an app process is still running;
- prints the schema version (expected **v24**);
- checks free space (needs about 3× the data folder, in `/tmp` so nothing is written to the
  volume);
- writes, in a new private folder `/tmp/specular-backup-<time>/`:
  - `prod-inventory.json`: counts and fingerprints, no content;
  - `specular-watch-full-<time>.tar`: a consistent SQLite backup plus uploads, poster cache,
    checks and manifest;
  - `uploads.sha256`: the SHA-256 of every file in `uploads/`;
  - `volume-raw.tar`: the **whole data folder**, including every existing file in `backups/`.
    It's consistent because the app is stopped;
  - `SHA256SUMS` for all four.
- lists `backups/` so you can see every existing backup. Nothing on the volume is changed or
  deleted; the dress rehearsal checked every file byte-identical before and after.

**Any line starting with `STOP` means: don't continue; report it.**

**2.** Note the printed schema version, the database path and the `SHA256SUMS` lines.

## C. Copy off the service and store securely (on your computer)

**1. Transfer.** ⚠ `railway ssh` isn't designed for file transfer, and its command form varies by
CLI version. The base64 form below survives a text channel. If your CLI runs a command after
`--`:
```sh
B=/tmp/specular-backup-<time>            # from step B
railway ssh -- cat $B/SHA256SUMS > SHA256SUMS
for f in prod-inventory.json uploads.sha256 volume-raw.tar specular-watch-full-<time>.tar; do
  railway ssh -- base64 -w0 "$B/$f" | base64 -d > "$f"
done
sha256sum -c SHA256SUMS                  # every line must say OK (macOS: shasum -a 256 -c)
```
If that form isn't available, any channel works as long as `sha256sum -c SHA256SUMS` says OK for
every file afterwards, for example uploading from the container to storage you control with a
pre-signed URL. **Never skip the checksum check.**

**2. Two verified copies, encrypted, outside Railway.** For example:
- copy 1 on your computer's encrypted disk;
- copy 2 on an encrypted external drive or a private, encrypted cloud bucket.

Encrypt the files themselves if the storage isn't encrypted (for example with
`age -p`). After storing each copy, read it back and run `sha256sum -c SHA256SUMS` on the
read-back files.

These files are your complete personal library. **Never** attach them to a review, a chat or a
ZIP.

**3. Preserve what's on the volume.** Don't delete anything in `backups/`. Optionally also take a
Railway volume backup in the dashboard. It's a useful extra copy, but it doesn't count as
off-service.

## D. Isolated rehearsal (on your computer)

Use a checkout of the final Sprint 05 code, in a **plain terminal**: not `railway run` or
`railway shell`, and with no production variables loaded.
```sh
git clone -b claude/new-session-hzjnbk specular-sprint05.bundle specular && cd specular
npm ci && npm run build
unset DATABASE_FILE
scripts/rehearse/production-rehearsal.sh \
  --backup      /path/to/specular-watch-full-<time>.tar \
  --inventory   /path/to/prod-inventory.json \
  --uploads-sha /path/to/uploads.sha256 \
  --raw         /path/to/volume-raw.tar \
  --prod-commit b867977 \
  --work        ~/specular-rehearsal-<date>          # new, empty, outside the checkout
```

**Isolation.** The script and every rehearsal process:
- **refuse to run** if any `RAILWAY_*` variable is present, if `DATABASE_FILE` is set, or if a
  path is inside `/data`, your `DATA_DIR` or the checkout's `./data`;
- give every child process a **minimal environment**. `DATA_DIR` and `DATABASE_FILE` point at the
  isolated copy. No provider keys, bridge keys, passwords, VAPID or WebAuthn settings, or database
  variables are passed on;
- **block all outbound network** (`scripts/rehearse/no-network.mjs`): only loopback works, so
  nothing can reach Railway, a provider, or a live Ash HQ / Specular HQ;
- start test servers on **127.0.0.1 only**, with throwaway passwords, and stop them by PID;
- only ever read the backup files, and check at the end that their checksums are unchanged.

**What it checks.** The work folder holds copies; it stops at the **first** failed check:

| # | Step |
|---|---|
| 0 | Record the input checksums. |
| 1–2 | Create worktrees: `b867977` (installed and built, for the rollback check) and `sprint01…04-complete`. |
| 3 | Verify the backup with the **production commit's own verifier**: manifest, integrity, foreign keys, every table, fingerprints against the backup-time and production inventories, uploads present and valid images. |
| 4 | A second, independent restore with the Sprint 05 verifier. |
| 5 | Every file in `uploads/` matches the server's `uploads.sha256`, and the counts match. |
| 6 | The restored copy's inventory (with upload checksums) matches `prod-inventory.json`. |
| 7 | The raw volume copy's database matches `prod-inventory.json`, and its `backups/` count is reported. |
| 8 | Direct migration to **v35**: every pre-existing table row-by-row identical (ids, values, soft-delete stamps), fingerprints identical, uploads unchanged, verified pre-migration snapshot, re-run changes nothing, source unchanged. |
| 9 | Stepped migration through **Sprint 01 → 02 → 03 → 04 → 05** code, with the same checks. |
| 10 | Direct and stepped results identical (schema and every row). |
| 11 | The migrated copy's inventory against `prod-inventory.json`: **Personal records: IDENTICAL**. Only record kinds the old schema couldn't hold are listed, as "new". |
| 12 | Interrupted migrations (an injected failure in the first and the last step, and SIGKILL at several points): the library is always left intact and completes next time. |
| 13 | A v35 full backup → restore of the migrated copy, with uploads byte-identical. |
| 14 | A v35 logical (JSON) round trip, with fingerprints identical. |
| 15 | The **restored Sprint 05 app** opens: sign-in, record pages, every upload served byte-identical, uploads private before sign-in. |
| 16 | **Rollback drill:** take the pre-migration backup, migrate, restore the backup into a new folder, and open it with `b867977`. The result must be identical to the original, uploads included. |
| 17 | The rolled-back copy's inventory against `prod-inventory.json`: IDENTICAL. |
| 18 | The **actual deployed version (`b867977`) app** opens the rolled-back copy: sign-in, library, lists, rankings, stats and Studio, with every upload byte-identical. |
| 19 | The input files' checksums are unchanged. |

**Output.** `SUMMARY.txt` and `reports/` in the work folder. They contain **no titles, names,
notes or row values**: only counts, ids, fingerprints, checksums and PASS/FAIL. Paths are replaced
with `<work>`, `<inputs>` and `~`. In the dress rehearsal, a search of the output for every title,
name and note in the test library found none. Share those for review. Everything else in the work
folder is your real data: keep it private, and delete it when done (`git worktree remove --force`
for each `wt-*` folder first).

**If anything fails, stop.** Don't retry with changed settings. Report the step number and the
failing line. To investigate privately on your own computer, `REHEARSE_SHOW_VALUES=1` shows the
differing values. Never share output made that way.

**Then check by eye** (optional, private):
```sh
node scripts/rehearse/serve.ts --data ~/specular-rehearsal-<date>/rh-backup/restored-1 --port 3290 --out /dev/null --keep-open
```
This serves the migrated copy on 127.0.0.1, with no outbound network and a throwaway password
printed in the terminal. Look at ratings, reviews, episode states and rewatches, rankings, lists,
artwork and attachments.

## E. Present the results
Send:
- the deployed commit you saw in Railway;
- the schema version and `SHA256SUMS` from B;
- confirmation that both stored copies passed the read-back checksum check;
- `SUMMARY.txt` and `reports/`.

Deployment is then a **separate decision**.

## F. Later, only with separate deployment approval (not authorised now)

1. **New maintenance window** (A.1–A.4) and a **fresh backup set** (B, C). Compare the new
   `prod-inventory.json` with the rehearsed one:
   ```sh
   node scripts/inventory.ts <restored-new>/watch.db --compare <rehearsed>/prod-inventory.json
   ```
   If it's not IDENTICAL, re-run D on the new backup first.
2. **Push `sprint05-complete` to the branch, with the start command still `sleep infinity`.**
   Railway builds Sprint 05 and starts the sleeping container, so the app doesn't run and the
   database isn't migrated yet.
3. **Migrate by hand, inside `railway ssh`,** from the app folder:
   ```sh
   DATADIR="${DATA_DIR:-${RAILWAY_VOLUME_MOUNT_PATH:-}}"; DB="${DATABASE_FILE:-$DATADIR/watch.db}"
   node --input-type=module -e 'const { openDatabase } = await import("./src/lib/db.ts"); const db = openDatabase(process.argv[1]); console.log("Schema now: v" + db.prepare("SELECT MAX(version) v FROM schema_version").get().v); db.close();' "$DB"
   node scripts/inventory.ts "$DB" --compare /tmp/specular-backup-<time>/prod-inventory.json   # must say IDENTICAL
   ```
   This writes the verified permanent copy `backups/…-auto-before-schema-25.db`, then migrates.
   It was tested in the dress rehearsal and printed IDENTICAL.
4. **Only then** clear the start command and restore the healthcheck. Keep `BACKGROUND_JOBS=off`
   and `DATA_FREEZE` on until you've checked the app. Bridge connections stay unauthorised until
   you decide otherwise.

## G. Rollback (if something is wrong after a deployment)

The previous app must **never** run against the migrated database: `b867977` doesn't refuse a v35
database (tested). The order below was dress-rehearsed, and the old release then opened the
restored data with every check passing.

1. **Stop all writes.** Set the start command to `sleep infinity` (and clear the healthcheck).
   The Sprint 05 container now sleeps, so no app is running. Confirm it with the process check in
   B.1.
2. **Preserve the migrated database.** Inside `railway ssh`:
   ```sh
   DATADIR="${DATA_DIR:-${RAILWAY_VOLUME_MOUNT_PATH:-}}"; DB="${DATABASE_FILE:-$DATADIR/watch.db}"
   PRES="$DATADIR/preserved-v35-$(date -u +%Y%m%dT%H%MZ)"; mkdir -m 700 "$PRES"
   for f in "$DB" "$DB-wal" "$DB-shm"; do [ -f "$f" ] && mv "$f" "$PRES/"; done
   ```
   Also copy `$PRES` off the service (as in C) before going on. It holds anything recorded after
   the deployment. Never delete it.
3. **Restore the verified pre-migration database.** Use the migration's own permanent copy; it is
   exactly the state at migration time. Alternatively, use the final backup set from F.1.
   ```sh
   SNAP=$(ls "$DATADIR"/backups/*-auto-before-schema-25.db | tail -1); cp "$SNAP" "$DB"
   node -e "const d=require('better-sqlite3')(process.argv[1],{readonly:true});console.log('Schema: v'+d.prepare('SELECT version FROM schema_version').get().version+', integrity '+d.pragma('integrity_check',{simple:true}));d.close()" "$DB"
   node scripts/inventory.ts "$DB" --compare /tmp/specular-backup-<time>/prod-inventory.json   # v24, ok, IDENTICAL
   ```
4. **Switch the code back to `b867977` while still sleeping.** In Railway, redeploy the previous
   `b867977` deployment. Then check inside `railway ssh` that the old code is in place:
   `[ -d scripts/rehearse ] && echo "STOP: still the Sprint 05 code"`.
5. **Only then** clear the start command and restore the healthcheck, so `b867977` starts on the
   restored v24 database.
6. **Stop auto-deploy from re-applying Sprint 05.** The branch on GitHub still points at Sprint 05,
   so any later auto-deploy would migrate again. Before ending the rollback, either disconnect
   auto-deploy in Railway, or reset the branch to `b867977`. Resetting the branch is a force push
   and needs your explicit approval at that time.

Anything recorded between deployment and rollback exists only in the preserved v35 copy. The old
version can't hold Sprint 05 record types, so don't import a v35 backup into it.

## Configuration notes (unchanged)
- **`PORT`:** Railway sets it. The public profile's robots check calls `127.0.0.1:$PORT`.
- **Recommended:** set `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` to the production host.
- **Bridge connections created before Sprint 05** have no approved host and send nothing until you
  re-authorise them.
- **After any restore:** sign in again, re-enable push per device, and re-issue bridge tokens.
  Profile links keep working, because only their hashes are stored.
