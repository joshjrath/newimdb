#!/usr/bin/env bash
# Isolated rehearsal of the Sprint 05 migration on a COPY of the production backup, on your own
# computer. It never connects to Railway, never needs production credentials, and stops at the
# first failed check.
#
#   scripts/rehearse/production-rehearsal.sh \
#     --set  <downloaded backup-<time> folder>   (made on the server by server-backup.sh)
#     --prod-commit b867977                      (the deployed commit server-backup.sh printed)
#     --work <new empty folder outside this checkout>
#
# The backup folder must hold SHA256SUMS, specular-watch-full-<time>.tar, prod-inventory.json,
# uploads.sha256, backups.sha256 and volume-raw.tar. It is only read, never changed.
#
# Run it from a checkout of the final Sprint 05 code (`sprint05-release`) after `npm ci` and
# `npm run build`, in a plain terminal: NOT under `railway run` / `railway shell`, and with no
# DATABASE_FILE set. Every rehearsal process runs with a minimal environment, no outbound network
# (scripts/rehearse/no-network.mjs), and test servers on 127.0.0.1 only.
#
# Output: <work>/reports/*.txt and <work>/SUMMARY.txt. These contain no titles, names, notes or
# row values (only counts, ids, fingerprints and PASS/FAIL), so SUMMARY.txt and the reports can be
# shared for review. The restored databases under <work> are your real data: keep them private and
# delete the work folder when you're done.
set -uo pipefail

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
SET="" PROD="" W=""
while [ $# -gt 0 ]; do
  case "$1" in
    --set) SET="$2"; shift 2 ;; --prod-commit) PROD="$2"; shift 2 ;; --work) W="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$SET" ] && [ -n "$PROD" ] && [ -n "$W" ] || usage
[ -d "$SET" ] || { echo "Missing folder: $SET"; exit 2; }
SET=$(cd "$SET" && pwd)
BACKUP=$(ls "$SET"/specular-watch-full-*.tar 2>/dev/null); [ "$(echo "$BACKUP" | grep -c .)" -eq 1 ] || { echo "Expected exactly one specular-watch-full-*.tar in $SET"; exit 2; }
INV="$SET/prod-inventory.json" UPSHA="$SET/uploads.sha256" BKSHA="$SET/backups.sha256" RAW="$SET/volume-raw.tar"
for f in "$SET/SHA256SUMS" "$INV" "$UPSHA" "$BKSHA" "$RAW"; do [ -f "$f" ] || { echo "Missing file: $f"; exit 2; }; done

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO"
case "$SET/" in "$REPO"/*) echo "Refused: keep the backup folder outside this checkout."; exit 3 ;; esac

# ---- isolation, before anything else ------------------------------------------------------------
if env | grep -q '^RAILWAY_'; then echo "Refused: Railway variables are present. Run this in a plain terminal, not under railway run/shell."; exit 3; fi
if [ -n "${DATABASE_FILE:-}" ]; then echo "Refused: DATABASE_FILE is set. Run: unset DATABASE_FILE"; exit 3; fi
mkdir -p "$W"; W=$(cd "$W" && pwd)
case "$W/" in "$REPO"/*) echo "Refused: the work folder must be outside this checkout."; exit 3 ;; esac
[ -z "$(ls -A "$W")" ] || { echo "Refused: $W is not empty. Use a new, empty folder."; exit 3; }
[ -f .next/BUILD_ID ] || { echo "Run npm run build in this checkout first."; exit 2; }
NONET="file://$REPO/scripts/rehearse/no-network.mjs"
# Run a command with a minimal environment and no outbound network (for code that isn't ours to edit,
# e.g. the production commit's own scripts).
iso() { env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-C.UTF-8}" NODE_NO_WARNINGS=1 \
  NODE_OPTIONS="--import=$NONET" DATA_FREEZE=on BACKGROUND_JOBS=off REHEARSAL_ISOLATED=1 "$@"; }
export REHEARSE_SHOW_VALUES=0
umask 077
R="$W/reports"; mkdir -p "$R"
SUM="$W/SUMMARY.txt"
say() { echo "$*" | tee -a "$SUM"; }
step=0
# Each step must succeed; on failure, stop immediately (nothing later runs).
run() { step=$((step+1)); local name="$1"; shift; say "[$step] $name"; if "$@" > "$R/$(printf %02d $step)-$name.log" 2>&1; then say "    PASS"; else say "    FAIL: see reports/$(printf %02d $step)-$name.log. STOPPED. Investigate before anything else."; exit 1; fi; }
sha() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
strip() { sed -e "s#$W#<work>#g" -e "s#$SET#<backup-set>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#~#g"; }

say "Sprint 05 production rehearsal (isolated). Started $(date -u +%Y-%m-%dT%H:%MZ)"
say "Code under test: $(git rev-parse --short HEAD) $(git describe --tags --exact-match 2>/dev/null || echo '(not a tag)'), schema target v$(node -e 'import("./src/lib/db.ts").then(m=>console.log(m.MIGRATIONS.length))' 2>/dev/null)"
say "Production commit for rollback: $PROD"
say ""

# ---- 0. the downloaded set matches the server's checksums (re-checked at the end) -----------------
say "[0] backup set checksums (from the server's SHA256SUMS)"; sed 's/^/    /' "$SET/SHA256SUMS" | tee -a "$SUM" > /dev/null
run transfer-matches-server bash -c 'cd "$1" && if command -v sha256sum >/dev/null; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi' _ "$SET"
# The code under test must be the reviewed Sprint 05 application: same source tree and dependencies.
same_code() {
  # The reviewed release: sprint05-complete plus the JSON backup fix found by the real-data rehearsal.
  local ref=sprint05-release p a b ok=0
  for p in src package.json package-lock.json next.config.ts; do
    a=$(git rev-parse "HEAD:$p") b=$(git rev-parse "$ref:$p") || return 1
    echo "$p: $a $([ "$a" = "$b" ] && echo "= $ref" || { ok=1; echo "DIFFERS from $ref ($b)"; })"
  done
  git diff --quiet HEAD -- src package.json package-lock.json next.config.ts || { echo "uncommitted changes in the app source"; ok=1; }
  return $ok
}
run code-is-reviewed-sprint05 same_code

# ---- worktrees: production commit (full build, for the rollback UI check) and sprint tags ---------
mkwt() { [ -d "$W/wt-$1" ] || git worktree add --detach "$W/wt-$1" "$1" >/dev/null 2>&1; }
prep_prod() { mkwt "$PROD" && cd "$W/wt-$PROD" && npm ci --no-audit --no-fund && npm run build; }
prep_tags() { for t in sprint01-complete sprint02-complete sprint03-complete sprint04-complete; do mkwt "$t" && ln -sfn "$REPO/node_modules" "$W/wt-$t/node_modules" || return 1; done; }
run prepare-production-commit prep_prod
cd "$REPO"
run prepare-sprint-tags prep_tags

# ---- 1. verify the backup with the PRODUCTION commit's own verifier, into a new folder ------------
run verify-with-production-code iso node "$W/wt-$PROD/scripts/verify-backup.ts" "$BACKUP" --into "$W/restore-prod" --against "$INV"
# ---- 2. independent second restore with the Sprint 05 verifier ------------------------------------
run verify-with-sprint05-code iso node scripts/verify-backup.ts "$BACKUP" --into "$W/restore" --against "$INV"
# ---- 3. every uploaded file against the server-side checksum list ---------------------------------
check_uploads() {
  [ -d "$W/restore/uploads" ] || { [ ! -s "$UPSHA" ] && echo "no uploads on the server and none restored" && return 0; echo "uploads/ missing from the restore"; return 1; }
  (cd "$W/restore/uploads" && sha -c --quiet "$UPSHA") || return 1
  local n_srv n_rst; n_srv=$(grep -c . "$UPSHA"); n_rst=$(find "$W/restore/uploads" -type f | wc -l | tr -d ' ')
  echo "server listed $n_srv files; restored $n_rst files; every listed file present and identical"
  [ "$n_srv" -eq "$n_rst" ]
}
run uploads-match-server check_uploads
run inventory-restore-vs-production iso node scripts/inventory.ts "$W/restore/watch.db" --uploads "$W/restore/uploads" --compare "$INV"
# ---- 4. the raw volume copy says the same thing, and holds every existing backup -----------------
raw_check() { mkdir -p "$W/raw" && tar -xf "$RAW" -C "$W/raw" && db=$(find "$W/raw" -name watch.db -not -path '*/backups/*' | head -1) && [ -n "$db" ] && mkdir -p "$W/raw-copy" && cp "$db" "$W/raw-copy/watch.db" && { [ -f "$db-wal" ] && cp "$db-wal" "$W/raw-copy/watch.db-wal" || true; } && iso node scripts/inventory.ts "$W/raw-copy/watch.db" --compare "$INV" && echo "backups/ files in the raw copy: $(find "$W/raw" -path '*/backups/*' -type f | wc -l | tr -d ' ')"; }
run raw-volume-copy-matches raw_check
check_backups() {
  local n_srv n_raw bad=0 f
  n_srv=$(grep -c . "$BKSHA"); [ "$n_srv" -gt 0 ] || { echo "the server listed no existing backups"; return 0; }
  [ -d "$W/raw/backups" ] || { echo "backups/ missing from the raw copy"; return 1; }
  (cd "$W/raw/backups" && sha -c --quiet "$BKSHA") || return 1
  n_raw=$(find "$W/raw/backups" -type f | wc -l | tr -d ' ')
  echo "server listed $n_srv backups; raw copy holds $n_raw; every listed backup present and identical"
  [ "$n_srv" -eq "$n_raw" ] || return 1
  for f in "$W"/raw/backups/*.db; do
    [ -f "$f" ] || continue
    iso node -e 'const d=require("better-sqlite3")(process.argv[1],{readonly:true,fileMustExist:true});const r=d.pragma("quick_check",{simple:true});d.close();if(r!=="ok"){console.log("not ok");process.exit(1)}' "$f" || { echo "backup $(basename "$f") fails its SQLite check"; bad=1; }
  done
  [ $bad -eq 0 ] && echo "every backup database opens and passes the SQLite quick check"
  return $bad
}
run existing-backups-preserved check_backups
# ---- 5-8. migration rehearsals ------------------------------------------------------------------
run migrate-direct-v35 iso node scripts/rehearse/migrate.ts --in "$W/restore/watch.db" --work "$W/rh-direct" --out "$R/migrate-direct.txt" --label "production copy: direct to v35" --scratch "$W"
run migrate-stepped-s01-s05 iso node scripts/rehearse/migrate.ts --in "$W/restore/watch.db" --work "$W/rh-stepped" --out "$R/migrate-stepped.txt" --label "production copy: stepped through Sprint 01–05" --scratch "$W" \
  --code "$W/wt-sprint01-complete" --code "$W/wt-sprint02-complete" --code "$W/wt-sprint03-complete" --code "$W/wt-sprint04-complete"
run direct-equals-stepped iso node scripts/rehearse/compare-dbs.ts "$W/rh-direct/watch.db" "$W/rh-stepped/watch.db" --out "$R/direct-vs-stepped.txt" --scratch "$W"
run inventory-migrated-vs-production iso node scripts/inventory.ts "$W/rh-direct/watch.db" --compare "$INV"
run interrupted-migration iso node scripts/rehearse/interrupt.ts --in "$W/restore/watch.db" --large "$W/restore/watch.db" --work "$W/rh-interrupt" --out "$R/interrupted.txt" --scratch "$W"
# ---- 9. v35 backup/restore, logical round trip, the restored app --------------------------------
run v35-full-backup-restore iso node scripts/rehearse/restore.ts --in "$W/rh-direct/watch.db" --work "$W/rh-backup" --out "$R/v35-backup-restore.txt" --label "production copy at v35" --scratch "$W"
run v35-logical-round-trip iso env REHEARSE_IN="$W/rh-direct/watch.db" REHEARSE_WORK="$W/rh-logical" REHEARSE_OUT="$R/v35-logical.txt" REHEARSE_SCRATCH="$W" npx vitest run -c vitest.rehearse.config.ts scripts/rehearse/logical.rehearse.ts
run v35-app-opens iso node scripts/rehearse/serve.ts --data "$W/rh-backup/restored-1" --port 3290 --out "$R/v35-app.txt" --scratch "$W"
# ---- 10. rollback to the production commit -------------------------------------------------------
run rollback-drill iso node scripts/rehearse/restore.ts --in "$W/restore/watch.db" --work "$W/rh-rollback" --out "$R/rollback.txt" --label "rollback to $PROD" --rollback-code "$W/wt-$PROD" --scratch "$W"
run rollback-inventory-vs-production iso node scripts/inventory.ts "$W/rh-rollback/rollback/watch.db" --compare "$INV"
run rollback-app-opens iso node scripts/rehearse/serve.ts --code "$W/wt-$PROD" --data "$W/rh-rollback/rollback" --port 3291 --out "$R/rollback-app.txt" --scratch "$W"
# ---- 11. inputs unchanged -----------------------------------------------------------------------
inputs_same() { (cd "$SET" && sha -c --quiet SHA256SUMS) && echo "every file in the backup set still matches the server's SHA256SUMS"; }
run inputs-unchanged inputs_same

say ""
say "ALL STEPS PASSED. Finished $(date -u +%Y-%m-%dT%H:%MZ)."
say "Share SUMMARY.txt and reports/ for review. Keep everything else in the work folder private, and delete it when done"
say "(first: git worktree remove --force for each wt-* folder in it, then delete the folder)."
# Sanitise paths in the logs and summary (they contain no record values).
for f in "$R"/* "$SUM"; do strip < "$f" > "$f.tmp" && mv "$f.tmp" "$f"; done
