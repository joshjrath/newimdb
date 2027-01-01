# Production backup, run INSIDE `railway ssh` on the service, in the app folder (where package.json
# is), while the service is in maintenance mode (start command `sleep infinity`, so the app is not
# running). Paste it into the shell, or run `bash server-backup.sh` if you copied the file there.
# It uses only the shell and the DEPLOYED commit's own scripts (npm run inventory / backup:full).
# It only reads the data folder; everything it writes goes to a new folder under /tmp.
# Any line starting with STOP means: do not continue; investigate first.

# 1. Where the library lives: the app's own rules (DATABASE_FILE, else DATA_DIR, else the Railway
#    volume, else a separate disk at /data, else ./data). Uploads, cache and backups live in the data folder.
echo "DATABASE_FILE=${DATABASE_FILE:-<unset>}  DATA_DIR=${DATA_DIR:-<unset>}  RAILWAY_VOLUME_MOUNT_PATH=${RAILWAY_VOLUME_MOUNT_PATH:-<unset>}"
DATADIR="${DATA_DIR:-${RAILWAY_VOLUME_MOUNT_PATH:-}}"
if [ -z "$DATADIR" ]; then
  if [ -d /data ] && [ "$(stat -c %d /data)" != "$(stat -c %d /)" ]; then DATADIR=/data; else DATADIR="$PWD/data"; fi
fi
DB="${DATABASE_FILE:-$DATADIR/watch.db}"
echo "Data folder: $DATADIR"
echo "Database:    $DB"
[ -f "$DB" ] || echo "STOP: no database at $DB"
[ "$(dirname "$DB")" = "$DATADIR" ] || echo "STOP: the database is outside the data folder; the deployed backup script would look for uploads next to it. Report this before continuing."
case "$DATADIR" in "$PWD"/*) echo "STOP: the data folder is inside the app folder ($DATADIR): that is not a persistent volume." ;; esac

# 2. The app must not be running (maintenance mode). Lists any app process still alive.
for p in /proc/[0-9]*; do c=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null); case "$c" in *next-server*|*"next start"*|*next/dist/bin*) echo "STOP: the app is still running: PID ${p#/proc/} $c" ;; esac; done

# 3. Schema version, read-only.
node -e "const d=require('better-sqlite3')(process.argv[1],{readonly:true,fileMustExist:true});console.log('Schema: v'+d.prepare('SELECT version FROM schema_version').get().version);d.close()" "$DB"

# 4. Disk space: the copies go to /tmp (not the volume). Needs about 3x the data folder.
du -sh "$DATADIR"; df -h "$DATADIR" /tmp
NEED=$(( $(du -sk "$DATADIR" | cut -f1) * 3 )); FREE=$(df -Pk /tmp | awk 'NR==2 {print $4}')
[ "$FREE" -gt "$NEED" ] && echo "Space: OK (${FREE} KB free in /tmp, about ${NEED} KB needed)" || echo "STOP: not enough space in /tmp (${FREE} KB free, about ${NEED} KB needed)"

# 5. The backup set, in a new private folder.
OUT="/tmp/specular-backup-$(date -u +%Y%m%dT%H%MZ)"; mkdir -m 700 "$OUT" && echo "Writing to $OUT"
npm run --silent inventory -- "$DB" --out "$OUT/prod-inventory.json"       # counts + fingerprints; no content printed
DATABASE_FILE="$DB" npm run --silent backup:full -- --out "$OUT"           # consistent SQLite backup + uploads + poster cache + checks
( cd "$DATADIR/uploads" 2>/dev/null && find . -type f -print0 | sort -z | xargs -0 -r sha256sum ) > "$OUT/uploads.sha256"
echo "Uploads on the volume: $(grep -c . "$OUT/uploads.sha256")"
tar -cf "$OUT/volume-raw.tar" -C "$DATADIR" .                             # everything in the data folder, incl. backups/ (the app is stopped, so this is consistent)
echo "Existing backups on the volume (kept; copied in volume-raw.tar):"; ls -la "$DATADIR/backups" 2>/dev/null || echo "  (no backups folder)"
( cd "$OUT" && sha256sum prod-inventory.json uploads.sha256 volume-raw.tar specular-watch-full-*.tar > SHA256SUMS && cat SHA256SUMS )
echo "Done. Nothing in $DATADIR was changed."
