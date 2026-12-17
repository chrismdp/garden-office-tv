#!/bin/bash
# Install the photo sync on this Mac as a user LaunchAgent (04:10 and 13:10 every day, and
# once when it loads). Safe to rerun: an installed, loaded, unchanged agent reports
# "0 change(s)".
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
label="com.cp.factory-floor-photos"
script_dest="$HOME/.local/share/factory-floor/sync-favourites.sh"
plist_dest="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
changes=0

changed() { changes=$((changes + 1)); printf 'CHANGED  %s\n' "$*"; }
ok()      { printf 'ok       %s\n' "$*"; }

PATH="/opt/homebrew/bin:$PATH" command -v magick >/dev/null || { echo "ImageMagick (magick) is needed: brew install imagemagick" >&2; exit 1; }

# Stable copies of the scripts, so the agent does not depend on this checkout staying put.
for file in sync-favourites.sh export-favourites.applescript; do
  dest="$(dirname "$script_dest")/$file"
  if [ -f "$dest" ] && cmp -s "$repo/photos/$file" "$dest"; then
    ok "$dest"
  else
    install -d "$(dirname "$dest")"
    install -m 755 "$repo/photos/$file" "$dest"
    changed "$dest"
  fi
done

# The small app the agent runs, so macOS gives the Photos permission to this app alone.
# It is rebuilt only when its source changes: a rebuild changes its signature, and macOS
# then asks for the permission again.
app="$(dirname "$script_dest")/FactoryFloorPhotos.app"
built_src="$app/Contents/Resources/source"
if [ -d "$built_src" ] && cmp -s "$here/photos-app/launcher.c" "$built_src/launcher.c" \
   && cmp -s "$here/photos-app/Info.plist" "$built_src/Info.plist"; then
  ok "$app"
else
  rm -rf "$app"
  install -d "$app/Contents/MacOS" "$built_src"
  install -m 644 "$here/photos-app/Info.plist" "$app/Contents/Info.plist"
  cc -O2 -o "$app/Contents/MacOS/FactoryFloorPhotos" "$here/photos-app/launcher.c"
  install -m 644 "$here/photos-app/launcher.c" "$here/photos-app/Info.plist" "$built_src/"
  codesign --force --sign - --identifier com.cp.factory-floor-photos "$app" >/dev/null 2>&1
  changed "$app"
fi

plist="$(sed "s|__HOME__|$HOME|g" "$here/$label.plist")"
reload=0
if [ -f "$plist_dest" ] && [ "$plist" = "$(cat "$plist_dest")" ]; then
  ok "$plist_dest"
else
  install -d "$(dirname "$plist_dest")"
  printf '%s\n' "$plist" > "$plist_dest"
  changed "$plist_dest"
  reload=1
fi

if launchctl print "$domain/$label" >/dev/null 2>&1; then
  if [ "$reload" -eq 1 ]; then
    launchctl bootout "$domain/$label" || true
    # bootout returns before the job is gone; loading again too soon fails with error 5.
    for _ in $(seq 50); do launchctl print "$domain/$label" >/dev/null 2>&1 || break; sleep 0.2; done
    launchctl bootstrap "$domain" "$plist_dest"
    changed "$label reloaded"
  else
    ok "$label loaded"
  fi
else
  launchctl bootstrap "$domain" "$plist_dest"
  changed "$label loaded (it runs once now)"
fi

echo "done: $changes change(s)"
