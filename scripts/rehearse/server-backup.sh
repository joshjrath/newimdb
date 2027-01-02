#!/usr/bin/env bash
# Production backup set, run INSIDE the Railway service while it is in maintenance mode (start
# command `sleep infinity`, so the app is not running):
#
#   railway ssh -- bash <volume mount>/preserved/tools/server-backup.sh b867977
#
# (DEPLOYMENT_CHECKLIST.md §B explains how the script gets there.) The argument is the commit you
# expect to be deployed. The script stops at the first problem, with a line starting "STOP".
#
# It uses only the shell and the DEPLOYED commit's own scripts (npm run inventory / backup:full).
# It never changes or deletes anything that already exists. It writes one new folder on the
# persistent volume, <data folder>/preserved/backup-<UTC time>/, holding:
#   specular-watch-full-<time>.tar   consistent SQLite backup + uploads + poster cache + checks
#   prod-inventory.json              counts and fingerprints of every personal record (no content)
#   uploads.sha256                   SHA-256 of every file in uploads/
#   backups.sha256                   SHA-256 of every existing automatic and manual backup
#   volume-raw.tar                   the whole data folder as it is (the app is stopped), including
#                                    every existing backup; excludes preserved/ itself
#   SHA256SUMS                       checksums of the five files above
# Nothing relies on /tmp: files there are lost whenever Railway replaces the container.
set -uo pipefail
stop() { echo "STOP: $*"; echo "Nothing was changed. Send this output for review before doing anything else."; exit 1; }
EXPECT="${1:-}"; [ -n "$EXPECT" ] || stop "give the expected deployed commit, e.g. bash server-backup.sh b867977"

# 1. The app folder and the deployed commit.
for d in "$PWD" /app; do [ -f "$d/package.json" ] && grep -q '"name": "specular-watch"' "$d/package.json" && { cd "$d"; break; }; done
grep -q '"name": "specular-watch"' package.json 2>/dev/null || stop "can't find the app folder (package.json of specular-watch)"
[ -f scripts/inventory.ts ] && [ -f scripts/full-backup.ts ] || stop "this deployment has no inventory/backup scripts"
[ ! -d scripts/rehearse ] || stop "this container runs the Sprint 05 code, not the production release"
SHA="${RAILWAY_GIT_COMMIT_SHA:-<unknown>}"
echo "Deployed commit: $SHA"
case "$SHA" in "$EXPECT"*) ;; *) stop "the deployed commit is not $EXPECT" ;; esac

# 2. Where the library lives, by the app's own rules: DATABASE_FILE, else <data folder>/watch.db; the
#    data folder is DATA_DIR, else the Railway volume, else a separate disk at /data, else ./data.
echo "DATABASE_FILE=${DATABASE_FILE:-<unset>}  DATA_DIR=${DATA_DIR:-<unset>}  RAILWAY_VOLUME_MOUNT_PATH=${RAILWAY_VOLUME_MOUNT_PATH:-<unset>}"
DATADIR="${DATA_DIR:-${RAILWAY_VOLUME_MOUNT_PATH:-}}"
if [ -z "$DATADIR" ]; then
  if [ -d /data ] && [ "$(stat -c %d /data)" != "$(stat -c %d /)" ]; then DATADIR=/data; else DATADIR="$PWD/data"; fi
fi
DATADIR="${DATADIR%/}"; DB="${DATABASE_FILE:-$DATADIR/watch.db}"
echo "Data folder: $DATADIR"
echo "Database:    $DB"
[ -f "$DB" ] || stop "no database at $DB"
[ "$(dirname "$DB")" = "$DATADIR" ] || stop "the database is outside the data folder (the deployed backup script would look for uploads next to it)"
case "$DATADIR/" in "$PWD"/*) stop "the data folder is inside the app folder: that is not the persistent volume" ;; esac
[ "$(stat -c %d "$DATADIR")" != "$(stat -c %d /)" ] || stop "the data folder is not on a separate (persistent) volume"

# 3. The app must not be running.
for p in /proc/[0-9]*; do
  c=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null) || continue
  case "$c" in *next-server*|*"next start"*|*next/dist/bin*|*"npm start"*) stop "the app is still running (PID ${p#/proc/}): maintenance mode is not active" ;; esac
done
echo "App process: none running"

# 4. Schema version, read-only.
SCHEMA=$(node -e "const d=require('better-sqlite3')(process.argv[1],{readonly:true,fileMustExist:true});console.log(d.prepare('SELECT version FROM schema_version').get().version);d.close()" "$DB") || stop "couldn't read the schema version"
echo "Schema: v$SCHEMA"

# 5. Space on the volume: the new folder holds two copies of the data (full backup + raw copy).
USED=$(du -sk --exclude=preserved "$DATADIR" | cut -f1); FREE=$(df -Pk "$DATADIR" | awk 'NR==2 {print $4}')
NEED=$(( USED * 2 + USED / 5 + 10240 ))
echo "Volume: data $(( USED / 1024 )) MB, free $(( FREE / 1024 )) MB, needed about $(( NEED / 1024 )) MB"
[ "$FREE" -gt "$NEED" ] || stop "not enough free space on the volume; grow the volume in Railway first (see the checklist)"

# 6. The backup set.
OUT="$DATADIR/preserved/backup-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p -m 700 "$DATADIR/preserved" && mkdir -m 700 "$OUT" || stop "couldn't create $OUT"
echo "Writing to $OUT"
npm run --silent inventory -- "$DB" --out "$OUT/prod-inventory.json" > "$OUT/inventory.log" 2>&1 || { cat "$OUT/inventory.log"; stop "inventory failed"; }
grep -E "^Integrity|^Inventory written" "$OUT/inventory.log"
DATABASE_FILE="$DB" npm run --silent backup:full -- --out "$OUT" > "$OUT/backup.log" 2>&1 || { cat "$OUT/backup.log"; stop "full backup failed"; }
grep -E "^(Size|SHA-256|Integrity):" "$OUT/backup.log"
set -- "$OUT"/specular-watch-full-*.tar; [ -f "$1" ] || stop "the full backup archive is missing"
FULL=$(basename "$1")
( cd "$DATADIR/uploads" 2>/dev/null && find . -type f -print0 | sort -z | xargs -0 -r sha256sum ) > "$OUT/uploads.sha256"
( cd "$DATADIR/backups" 2>/dev/null && find . -type f -print0 | sort -z | xargs -0 -r sha256sum ) > "$OUT/backups.sha256"
tar -cf "$OUT/volume-raw.tar" --exclude=./preserved -C "$DATADIR" . || stop "the raw copy of the volume failed"
( cd "$OUT" && sha256sum "$FULL" prod-inventory.json uploads.sha256 backups.sha256 volume-raw.tar > SHA256SUMS ) || stop "checksums failed"

# 7. Read everything back from the volume before declaring success.
( cd "$OUT" && sha256sum -c --quiet SHA256SUMS ) || stop "a file failed its checksum on read-back"
tar -tf "$OUT/$FULL" > /dev/null && tar -tf "$OUT/volume-raw.tar" > /dev/null || stop "an archive can't be read back"
N_UP=$(grep -c . "$OUT/uploads.sha256"); N_BK=$(grep -c . "$OUT/backups.sha256")
[ "$(tar -tf "$OUT/volume-raw.tar" | grep -c '^\./backups/.\+[^/]$')" -eq "$N_BK" ] || stop "the raw copy doesn't hold every existing backup"

echo
echo "===== SEND THIS BLOCK FOR REVIEW (it holds no titles, notes or personal records) ====="
echo "Deployed commit: $SHA"
echo "Schema:          v$SCHEMA"
echo "Database:        $DB"
echo "Backup folder:   $OUT"
echo "Uploads:         $N_UP files (checksummed)"
echo "Existing backups preserved: $N_BK files (checksummed, all inside volume-raw.tar)"
echo "--- SHA256SUMS"
cat "$OUT/SHA256SUMS"
echo "Read-back check: OK"
echo "===== END ====="
echo "Nothing that already existed in $DATADIR was changed or deleted."
