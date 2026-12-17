#!/bin/bash
# Twice a day, put 20 photos from Chris's Apple Photos Favourites into the picture frame on
# the Factory Floor TV: up to 10 taken on this calendar date (give or take 3 days) in past
# years, then random favourites to make up 20. Runs on this Mac (the LaunchAgent from
# provision/mac/install-photos-agent.sh starts it at 04:10 and 13:10, and once at load).
#
#   0. A Photos that does not answer within a minute is killed first, so a hung Photos
#      cannot stop every run after it; a Photos this run opened is quit at the end.
#   1. Photos itself, driven by export-favourites.applescript, exports the 20 favourites
#      (photos, not videos) as Photos shows them, edits such as a rotation included,
#      downloading any that lives only in iCloud. Any it
#      cannot get are skipped. This needs only permission to control Photos.
#   2. ImageMagick turns each into a JPEG no larger than 1920x1080, upright, with every bit
#      of metadata (location included) stripped; a copy that still has any EXIF is dropped.
#   3. rsync replaces the set in /var/lib/factory-floor/photos on chris-mini.
#   4. One line per run goes to ~/Library/Logs/factory-floor-photos.log.
#
# The copies are made in a temporary folder that is removed when the script ends: photos
# go nowhere but chris-mini.
#
#   sync-favourites.sh             the daily run
#   sync-favourites.sh --from DIR  convert and send the images in DIR instead (for testing)
set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
host="${FACTORY_FLOOR_HOST:-chris-mini}"
count=20
remote_dir="/var/lib/factory-floor/photos"
log_file="$HOME/Library/Logs/factory-floor-photos.log"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=20)

work="$(mktemp -d "${TMPDIR:-/tmp}/factory-floor-photos.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/export" "$work/out" "$(dirname "$log_file")"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$log_file"; }
fail() { log "failed: $*"; printf '%s\n' "$*" >&2; exit 1; }

for tool in magick rsync ssh; do
  command -v "$tool" >/dev/null || fail "$tool is not installed"
done

if [ "${1:-}" = "--from" ]; then
  [ -d "${2:-}" ] || fail "--from needs a folder of images"
  src="$2"
  picked="(test folder)"
else
  src="$work/export"
  # A Photos left hung by an earlier run still takes Apple events but never answers them, so
  # every export after it times out. Ask it something small first; if it cannot answer in a
  # minute, kill it, and the export starts a fresh one.
  was_running=0
  pgrep -xq Photos && was_running=1
  if [ "$was_running" -eq 1 ] && ! osascript -e 'with timeout of 60 seconds' \
      -e 'tell application "Photos" to count albums' -e 'end timeout' >/dev/null 2>&1; then
    pkill -9 -x Photos || true
    for _ in $(seq 20); do pgrep -xq Photos || break; sleep 0.5; done
    log "Photos did not answer, so it was killed"
    was_running=0
  fi
  # AppleScript drives Photos itself, so the only permission needed is to control Photos
  # (asked once by macOS), never access to the whole disk.
  if ! picked="$(osascript "$(dirname "$0")/export-favourites.applescript" "$count" "$src" \
      2> "$work/photos.err")"; then
    [ "$was_running" -eq 1 ] || pkill -9 -x Photos || true
    fail "cannot export from Photos: $(tail -n 1 "$work/photos.err")"
  fi
  # Leave Photos as it was found: one this run opened does not stay open until the next.
  if [ "$was_running" -eq 0 ]; then
    osascript -e 'with timeout of 60 seconds' -e 'tell application "Photos" to quit' \
      -e 'end timeout' >/dev/null 2>&1 || pkill -9 -x Photos || true
  fi
fi

made=0
skipped=0
while IFS= read -r -d '' file; do
  name="$(basename "$file")"
  name="${name%.*}"
  name="$(printf '%s' "$name" | tr -c 'A-Za-z0-9_-' '-')"
  out="$work/out/$name.jpg"
  if magick "$file" -auto-orient -resize '1920x1080>' -strip -quality 85 "$out" 2>> "$work/convert.err" \
      && [ -z "$(magick identify -format '%[EXIF:*]' "$out" 2>/dev/null)" ]; then
    made=$((made + 1))
  else
    rm -f "$out"
    skipped=$((skipped + 1))
  fi
done < <(find "$src" -maxdepth 1 -type f \( -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.heic' \
  -o -iname '*.png' -o -iname '*.tif' -o -iname '*.tiff' \) -print0)

# Keep the last set rather than empty the frame.
[ "$made" -gt 0 ] || fail "no photos converted from $picked ($skipped could not be read)"

# The directory sits in the feed's state directory, which only root can reach; the feed
# reads it as its own user, so directories are 755 and photos 644.
# shellcheck disable=SC2029
ssh "${ssh_opts[@]}" "$host" "sudo install -d -m 755 '$remote_dir'" 2> "$work/ssh.err" \
  || fail "cannot reach $host: $(tail -n 1 "$work/ssh.err")"
chmod 755 "$work/out"
chmod 644 "$work/out/"*.jpg
rsync -rtp --delete --rsync-path="sudo rsync" -e "ssh ${ssh_opts[*]}" \
  "$work/out/" "$host:$remote_dir/" 2> "$work/rsync.err" \
  || fail "rsync to $host failed: $(tail -n 1 "$work/rsync.err")"

log "synced $made photos from $picked to $host ($skipped skipped)"
