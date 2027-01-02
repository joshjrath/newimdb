# Sprint 05: production backup, isolated rehearsal, deployment and rollback

**Status**
- **Authorised by the owner:** the production backup, the isolated restore and the migration
  rehearsal (parts 0 and A–E).
- **Not authorised:** pushing, deploying or migrating the live database (parts F–G). Each needs
  separate, explicit approval after the results have been reviewed.
- **Live Ecosystem Bridge connections stay disabled throughout.**
- Railway auto-deploys `claude/new-session-hzjnbk`, so **a push is a deployment**.

**What has been done so far**
- Claude's session has no Railway access, so **none of the production steps has been performed**,
  and no production verification is claimed.
- Every command below was dress-rehearsed on a **synthetic** library set up like a Railway volume,
  with uploads, 9 existing backups and a poster cache. The server side ran with the production
  commit's own scripts. The results are in `verification/dress-rehearsal-*.txt`.

**Where the Railway facts come from**
- docs.railway.com is not reachable from Claude's session. The Railway commands below were
  checked instead against:
  - the official Railway CLI source (`github.com/railwayapp/cli`, v5.90.6, 2026-12-18);
  - Railway's published agent reference (`github.com/railwayapp/railway-skills`).
- Dashboard button names could not be checked. Where a step says "click", a CLI command that does
  the same thing is also given. Every step then checks its own result, so a wording difference
  can't go unnoticed.

## Facts this procedure is built on

| Fact | Source |
|---|---|
| The deployment branch on GitHub points at `b867977`. Inside the container, `RAILWAY_GIT_COMMIT_SHA` shows the commit actually running. | `git ls-remote`; Railway agent reference (configure.md) |
| **Database location.** Production resolves the database as `DATABASE_FILE` if set. Otherwise it's `<data folder>/watch.db`, where the data folder is the first of: `DATA_DIR`, the Railway volume, `/data` (if it's a separate disk), `./data`. | `b867977:src/lib/db.ts` |
| **Uploads and backups.** Uploads, the poster cache and `backups/` live in the data folder. | `b867977` source |
| **Inventory path.** `npm run inventory` needs the database path: `npm run inventory -- <watch.db> --out <file>`. | `b867977:scripts/inventory.ts` |
| **`DATA_FREEZE` is not a write lock.** It pauses 8 automations. Your own edits, the 15-minute episode sync and the startup release record still write. | `b867977:src/lib/freeze.ts` |
| **`/tmp` is lost on every redeploy.** Files outside the volume are lost whenever Railway replaces the container (a redeploy, a start-command change, a rollback). **Nothing here keeps anything in `/tmp`.** Every backup set is written to `<data folder>/preserved/` on the persistent volume and copied off Railway. | Railway volumes model; this procedure |
| **Both releases rotate automatic backups.** Both delete older automatic copies in `backups/`: production (`b867977`) keeps 4 plus the new one, **including "before-schema" copies**; Sprint 05 keeps 5 and never deletes "before-schema" copies. The dress rehearsal saw both happen. So every existing backup is copied, checksummed, **before** anything changes. | `src/lib/db.ts` in both releases; dress rehearsal |
| **The old app doesn't refuse a newer database.** `b867977` opens a v35 database without refusing, so it must never start on a migrated database. | dress rehearsal |
| **Downloading files.** `railway volume files download <remote> <local>` downloads a file or whole folder from the volume over SFTP. It needs the service to have an active deployment; a `sleep infinity` deployment counts. `upload` doesn't create missing folders. | CLI source, `commands/volume/*` |
| **Running commands with `railway ssh`.** `railway ssh -- '<command>'` runs one command. Give it as **one quoted string**: a single word is passed raw to the remote shell, so `$RAILWAY_VOLUME_MOUNT_PATH` expands there. Several words are quoted one by one, so a variable wouldn't expand. It needs an SSH key registered with Railway; the first `railway ssh` offers to register one. | CLI source, `commands/ssh/*` |
| **No config-as-code.** Neither release has `railway.json` or `railway.toml`, so the dashboard's start command is the one used. | repository |

## Part 0. Prepare your computer (once)

You need macOS or Linux (on Windows, use WSL), `git`, Node 22, `sha256sum` (macOS:
`shasum -a 256`), about 3× your library's size of free disk, and an internet connection.

1. **Check the package.** In the folder where you saved `Specular_ProdPrep.zip` and
   `specular-sprint05-prodprep.bundle`:
   ```sh
   unzip Specular_ProdPrep.zip -d prodprep
   cd prodprep && sha256sum -c CHECKSUMS.sha256 && cd ..      # every line: OK
   sha256sum specular-sprint05-prodprep.bundle                  # must equal the value in prodprep/BUNDLE.sha256
   git bundle verify specular-sprint05-prodprep.bundle          # "... is okay"
   ```
2. **Make the checkout and build it.** Keep it outside any synced or shared folder:
   ```sh
   git clone -b claude/new-session-hzjnbk specular-sprint05-prodprep.bundle specular-prep
   cd specular-prep
   git describe --tags        # must print sprint05-prodprep
   npm ci && npm run build
   ```
3. **Install and sign in to the Railway CLI.** Use one of:
   - `bash <(curl -fsSL railway.com/install.sh) -y`
   - `brew install railway`
   - `npm i -g @railway/cli`

   Then:
   ```sh
   railway --version          # 5.90 or newer; if older: railway upgrade
   railway login              # opens your browser
   railway link               # pick this project, the production environment, and the app service
   railway status             # shows the project, environment and service you picked
   railway volume list        # note the volume's name and mount path
   ```
4. **Set up SSH.** If `ls ~/.ssh/id_ed25519.pub` shows nothing, run `ssh-keygen -t ed25519`
   (press Enter through the prompts). The first `railway ssh` will offer to register the key.
   Say yes.

## Part A. Maintenance window (a real write lock)

`DATA_FREEZE` doesn't stop writes, so the window works by **not running the app at all**. The
container keeps running `sleep infinity`, so the volume stays reachable.

1. **Stop using Specular Watch everywhere.** Close it on every phone, tablet and browser tab, and
   don't start any import. Production has no offline queue, so nothing will sync in later.
2. **Confirm the active deployment.** In the Railway dashboard, open the project → the app
   service → **Deployments**. The active deployment should show commit `b867977`. If it shows
   anything else, **stop** and send me what it shows.
3. **Note the current settings.** Open the service → **Settings** → **Deploy**. Write down:
   - the **Custom Start Command** (probably empty);
   - the **Healthcheck Path** (if any).
4. **Turn on maintenance mode.**
   - Set **Custom Start Command** to `sleep infinity`.
   - If a **Healthcheck Path** is set, clear it for now. Otherwise the sleeping deployment never
     passes its healthcheck, and Railway keeps the running app active.
   - If the dashboard shows the change as staged, click **Deploy** / **Apply changes**.
   - CLI equivalent: `railway environment edit --service-config <service> deploy.startCommand "sleep infinity" --message "Maintenance: stop app for backup"`.
5. **Wait for the new deployment to become active** (same commit `b867977`, status running/active).
   Open your site: it should no longer load.
6. **Check from inside the container.** Run exactly this:
   ```sh
   railway ssh -- 'echo "commit=$RAILWAY_GIT_COMMIT_SHA mount=$RAILWAY_VOLUME_MOUNT_PATH"; for c in /proc/[0-9]*/cmdline; do tr "\0" " " < "$c"; echo; done 2>/dev/null | grep -E "[n]ext|[n]ode" || echo "no app process running"'
   ```
   - It should show `commit=b867977…`, your volume's mount path, and `no app process running`.
   - If `mount=` is empty, or any process line is printed instead, **stop** and send me the output.

## Part B. Backup set on the volume

1. **Put the two tools on the volume.** From your `specular-prep` folder:
   ```sh
   railway ssh -- 'mkdir -p -m 700 "$RAILWAY_VOLUME_MOUNT_PATH/preserved/tools"'
   railway volume files upload scripts/rehearse/server-backup.sh   /preserved/tools/server-backup.sh
   railway volume files upload scripts/rehearse/check-preserved.sh /preserved/tools/check-preserved.sh
   sha256sum scripts/rehearse/server-backup.sh scripts/rehearse/check-preserved.sh
   railway ssh -- 'sha256sum "$RAILWAY_VOLUME_MOUNT_PATH"/preserved/tools/*.sh'
   ```
   If the CLI asks which volume, pick the app's (or add `--volume <name>`). The two checksum lists
   must match.
2. **Take the backup set:**
   ```sh
   railway ssh -- 'bash "$RAILWAY_VOLUME_MOUNT_PATH/preserved/tools/server-backup.sh" b867977' | tee server-backup-output.txt
   ```
   It:
   - confirms the deployed commit, the database location, that no app is running, the schema
     (expect **v24**), and free space on the volume;
   - writes a new folder `<data folder>/preserved/backup-<time>/` on the persistent volume;
   - reads everything back and checks it.

   It never changes or deletes anything that already exists.
3. **If it prints a line starting with `STOP`,** don't continue: send me the output. If it
   reports "not enough free space", grow the volume in the dashboard (service → the volume →
   its settings) and run step 2 again.
4. **Send me the block between `SEND THIS BLOCK` and `END`.** It holds no titles, notes or
   personal records.

## Part C. Two verified copies off Railway

1. **Download the set.** Use the "Backup folder" path the script printed:
   ```sh
   railway volume files download <Backup folder path> ./backup-<time>
   cd backup-<time> && sha256sum -c SHA256SUMS && cd ..      # all five lines: OK
   ```
2. **Make copy 1**, on your computer's encrypted disk (for example FileVault on macOS), and
   **copy 2** on an encrypted external drive or a private, encrypted cloud folder. If the storage
   isn't encrypted, encrypt the files first (for example `tar -cf - backup-<time> | age -p > backup-<time>.tar.age`).
3. **Read each copy back and check it:** `sha256sum -c SHA256SUMS` in the copied folder (after
   decrypting, if you encrypted it). Both must say OK for every file.
4. **Don't delete anything:**
   - Leave `preserved/` on the volume, and every file in `backups/`.
   - If your plan offers volume backups in the dashboard, taking one now is a useful extra copy.
     It lives inside Railway, so it doesn't count as one of the two.
5. These files are your complete personal library. **Never** attach them to a review, a chat or
   a ZIP.

## Part D. Isolated rehearsal (your computer)

Run this in a **plain terminal** in `specular-prep`: not under `railway run` or `railway shell`.
The work folder must be new, empty, and outside `specular-prep`:
```sh
unset DATABASE_FILE
scripts/rehearse/production-rehearsal.sh --set ../backup-<time> --prod-commit b867977 --work ../rehearsal-<date>
```
It takes a few minutes, because it installs and builds the production commit once.

**Isolation.** The script and every process it starts:
- refuse to run if a `RAILWAY_*` variable or `DATABASE_FILE` is present, or if a path is inside
  `/data`, your `DATA_DIR` or the checkout's `./data`;
- get a minimal set of environment variables, with the database path pointing at the isolated
  copy, and no keys, passwords or database settings;
- have **all outbound network blocked**; only loopback works;
- start test servers on 127.0.0.1 only, and stop them by PID;
- never write to the backup set.

**What it checks.** It stops at the first failure.

| # | Step |
|---|---|
| 1 | The download matches the server's `SHA256SUMS`. |
| 2 | The code under test is the reviewed Sprint 05 application: the `src`, `package.json`, `package-lock.json` and `next.config.ts` trees are identical to `sprint05-release` (`sprint05-complete` plus the JSON backup fix). |
| 3–4 | Create worktrees: `b867977` (installed and built) and `sprint01…04-complete`. |
| 5 | The backup passes the **production commit's own verifier**: manifest, integrity, foreign keys, every table, fingerprints, uploads. |
| 6 | A second, independent restore passes with the Sprint 05 verifier. |
| 7 | Every uploaded file matches the server's list, and the counts match. |
| 8 | The restored inventory, with upload checksums, matches `prod-inventory.json`. |
| 9 | The raw volume copy's database matches `prod-inventory.json`. |
| 10 | **Every existing backup** in the raw copy matches the server's `backups.sha256`, the counts match, and each database passes SQLite's quick check. |
| 11 | Direct migration to **v35**: every pre-existing table row-by-row identical, fingerprints identical, uploads unchanged, a verified pre-migration snapshot, a re-run changes nothing. |
| 12 | Stepped migration through the **Sprint 01 → 02 → 03 → 04 → 05** code, with the same checks. |
| 13 | Direct and stepped results are identical. |
| 14 | The migrated copy against `prod-inventory.json`: **Personal records: IDENTICAL**. |
| 15 | Interrupted migrations (injected failures, and SIGKILL) always leave the library intact. |
| 16–17 | A v35 full backup → restore, and a logical (JSON) round trip, both identical. |
| 18 | The **restored Sprint 05 app** opens: sign-in, record pages, every upload byte-identical, uploads private before sign-in. |
| 19–20 | **Rollback drill:** the restored pre-migration backup is identical to production. |
| 21 | The **deployed version (`b867977`)** opens the rolled-back copy: library, lists, rankings, stats, Studio, uploads. |
| 22 | Every file in the backup set still matches `SHA256SUMS`. |

**If anything fails, stop.** Send me the step number and `SUMMARY.txt`. Don't retry with changed
settings.

**Optional, private check by eye.** This serves the migrated copy on 127.0.0.1 only, with a
throwaway password shown in your terminal:
```sh
node scripts/rehearse/serve.ts --data ../rehearsal-<date>/rh-backup/restored-1 --port 3290 --out /dev/null --keep-open
```

## Part E. Send the results, then end the window

1. **Send me:**
   - the block from B.4;
   - "both copies verified: yes/no";
   - `../rehearsal-<date>/SUMMARY.txt` and the `reports/` folder.

   These hold only counts, fingerprints, checksums and PASS/FAIL. Paths show as `<work>`,
   `<backup-set>` and `~`.
2. **End maintenance mode.**
   - Set **Custom Start Command** back to what you wrote down in A.3 (clear it if it was empty),
     and restore the **Healthcheck Path**.
   - Deploy / apply the change.
   - CLI equivalent: `railway environment edit --service-config <service> deploy.startCommand "<value from A.3>" --message "End maintenance"`.
   - The same `b867977` code starts again; open the site to check.
   - Anything you change after this point isn't in the backup. That's fine for the review. A
     fresh set is taken before any deployment (F.1).
3. **Keep** `preserved/` on the volume, and your two copies, at least until after any deployment
   has been accepted. Deleting them is your decision alone.
4. **The rehearsal work folder holds your real data.** Once I've reviewed the results:
   ```sh
   for w in ../rehearsal-<date>/wt-*; do git worktree remove --force "$w"; done
   rm -rf ../rehearsal-<date>
   ```

## Part F. Deployment (later; only with separate approval, not authorised now)

1. **New window and fresh set.** Repeat A, B and C. In a new container, check that the earlier set
   on the volume is intact:
   ```sh
   railway ssh -- 'bash "$RAILWAY_VOLUME_MOUNT_PATH/preserved/tools/check-preserved.sh" "$RAILWAY_VOLUME_MOUNT_PATH/preserved/backup-<earlier time>"'
   ```
   If the new `prod-inventory.json` differs from the rehearsed one (`node scripts/inventory.ts`
   compare), re-run D on the new set first.
2. **Push the reviewed commit**, with the start command still `sleep infinity`. Railway builds
   Sprint 05 and starts it sleeping, so the database isn't touched. Confirm with the A.6 command:
   the commit is the Sprint 05 one, and no app process is running.
3. **Migrate by hand while sleeping.** This uses only files on the volume:
   ```sh
   railway ssh -- 'cd /app 2>/dev/null; D="${DATA_DIR:-$RAILWAY_VOLUME_MOUNT_PATH}"; DB="${DATABASE_FILE:-$D/watch.db}"; SET=$(ls -d "$D"/preserved/backup-* | tail -1); bash "$RAILWAY_VOLUME_MOUNT_PATH/preserved/tools/check-preserved.sh" "$SET" && node --input-type=module -e "const { openDatabase } = await import(\"./src/lib/db.ts\"); const db = openDatabase(process.argv[1]); console.log(\"Schema now: v\" + db.prepare(\"SELECT MAX(version) v FROM schema_version\").get().v); db.close();" "$DB" && node scripts/inventory.ts "$DB" --compare "$SET/prod-inventory.json" | grep -E "^Integrity|^Uploads|Personal records" && bash "$RAILWAY_VOLUME_MOUNT_PATH/preserved/tools/check-preserved.sh" "$SET"'
   ```
   Expected output:
   - `Schema now: v35`, `Integrity: ok`, `Personal records: IDENTICAL`;
   - "Every earlier backup is accounted for". Copies removed by rotation are listed as kept in
     `volume-raw.tar`.
4. **Only then start the app:**
   - restore the start command and healthcheck;
   - keep `DATA_FREEZE` on until you've checked the app;
   - bridge connections stay unauthorised.

## Part G. Rollback (if something is wrong after a deployment)

The previous app must **never** run against the migrated database. Every step uses only files on
the volume.

1. **Stop all writes.**
   - Set the start command to `sleep infinity` (clear the healthcheck) and wait for it to become
     active.
   - Check with the A.6 command: no app process.
2. **Preserve the migrated database, then restore the pre-migration copy:**
   ```sh
   railway ssh -- 'cd /app 2>/dev/null; D="${DATA_DIR:-$RAILWAY_VOLUME_MOUNT_PATH}"; DB="${DATABASE_FILE:-$D/watch.db}"; SET=$(ls -d "$D"/preserved/backup-* | tail -1); RB="$D/preserved/rollback-$(date -u +%Y%m%dT%H%M%SZ)"; mkdir -m 700 "$RB" && for f in "$DB" "$DB-wal" "$DB-shm"; do [ -f "$f" ] && mv "$f" "$RB/"; done; SNAP=$(ls "$D"/backups/*-auto-before-schema-25.db | tail -1); cp "$SNAP" "$RB/" && (cd "$RB" && sha256sum * > SHA256SUMS && cat SHA256SUMS) && cp "$SNAP" "$DB" && node -e "const d=require(\"better-sqlite3\")(process.argv[1],{readonly:true});console.log(\"Schema: v\"+d.prepare(\"SELECT version FROM schema_version\").get().version+\", integrity \"+d.pragma(\"integrity_check\",{simple:true}));d.close()" "$DB" && node scripts/inventory.ts "$DB" --compare "$SET/prod-inventory.json" | grep "Personal records"'
   ```
   - Expected: `Schema: v24, integrity ok`, `Personal records: IDENTICAL`.
   - The migrated files, and a copy of the pre-migration snapshot, are now in
     `preserved/rollback-<time>/`. The old release's rotation can't delete them there.
   - Download that folder as in C, and check its `SHA256SUMS`.
3. **Switch the code back to `b867977` while still sleeping.**
   - In the dashboard: **Deployments**, then open the earlier `b867977` deployment's menu (⋮) and
     choose **Rollback** / **Redeploy**.
   - After it's active, check: `railway ssh -- 'echo "$RAILWAY_GIT_COMMIT_SHA"; [ -d /app/scripts/rehearse ] && echo "STOP: still Sprint 05 code" || echo "old code: OK"'`
   - **Check the start command is still `sleep infinity`** before going on, because a rollback
     may bring back that deployment's settings. If the app started, go back to step 1.
4. **Only then start the old release:**
   - restore the start command and healthcheck (A.3 values);
   - stop auto-deploy from rebuilding Sprint 05. Either disconnect the branch in the service's
     **Settings → Source**, or reset the branch to `b867977`. Resetting is a force push, and needs
     your explicit approval at the time.

Anything recorded between deployment and rollback exists only in `preserved/rollback-<time>/`.
The old release can't hold Sprint 05 record types.

## Configuration notes (unchanged)
- **`PORT`:** Railway sets it. The public profile's robots check calls `127.0.0.1:$PORT`.
- **Recommended:** set `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` to the production host.
- **Bridge connections created before Sprint 05** send nothing until re-authorised.
- **After any restore:** sign in again, re-enable push per device, and re-issue bridge tokens.
