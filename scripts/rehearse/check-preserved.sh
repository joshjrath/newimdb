#!/usr/bin/env bash
# Re-check a preserved backup set on the volume, and account for every backup that existed when it
# was taken. Read-only. Run inside the Railway service (any release, app running or not):
#
#   railway ssh -- bash <volume mount>/preserved/tools/check-preserved.sh <volume mount>/preserved/backup-<time>
#
# For each automatic or manual backup listed in backups.sha256 it reports one of:
#   in backups/, unchanged          still in the active folder, byte-identical
#   kept in volume-raw.tar only     removed from backups/ by backup rotation; the identical copy is
#                                   inside this set's volume-raw.tar (and your off-Railway copies)
# Anything else (a changed file, or a file missing from both) is a STOP.
set -uo pipefail
stop() { echo "STOP: $*"; exit 1; }
SET="${1:-}"; [ -d "$SET" ] || stop "give the preserved backup folder, e.g. \$RAILWAY_VOLUME_MOUNT_PATH/preserved/backup-<time>"
SET="${SET%/}"; DATADIR="$(cd "$SET/../.." && pwd)"
( cd "$SET" && sha256sum -c --quiet SHA256SUMS ) || stop "the preserved set failed its checksums"
echo "Preserved set $SET: all files match SHA256SUMS"
RAWLIST=$(tar -tf "$SET/volume-raw.tar") || stop "volume-raw.tar can't be read"
active=0; rawonly=0
while read -r sum name; do
  name="${name#./}"
  if [ -f "$DATADIR/backups/$name" ] && [ "$(sha256sum < "$DATADIR/backups/$name" | cut -d' ' -f1)" = "$sum" ]; then
    active=$((active+1))
  elif [ -e "$DATADIR/backups/$name" ]; then
    stop "backups/$name has changed since the set was taken"
  elif grep -qxF "./backups/$name" <<< "$RAWLIST" && [ "$(tar -xOf "$SET/volume-raw.tar" "./backups/$name" | sha256sum | cut -d' ' -f1)" = "$sum" ]; then
    rawonly=$((rawonly+1)); echo "  kept in volume-raw.tar only: $name"
  else
    stop "backup $name is in neither backups/ nor volume-raw.tar"
  fi
done < "$SET/backups.sha256"
echo "Backups listed when the set was taken: $(grep -c . "$SET/backups.sha256")"
echo "  in backups/, unchanged:       $active"
echo "  kept in volume-raw.tar only:  $rawonly"
echo "Every earlier backup is accounted for."
