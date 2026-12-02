#!/usr/bin/env bash
# Install the LaunchAgent that writes the TV's facts file every 2 minutes (and once at load).
# Run on chris-cp. It copies the scripts to ~/.local/share/factory-floor/facts, so the agent
# does not depend on this checkout staying put. A second run changes nothing.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
label=co.chrismdp.factory-floor-facts
dest="$HOME/.local/share/factory-floor/facts"
target="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
reload=0

for file in facts.py vps_read.py zernio_read.py; do
  if [[ -f "$dest/$file" ]] && cmp -s "$repo/facts/$file" "$dest/$file"; then
    echo "ok       $dest/$file"
  else
    install -d "$dest"
    install -m 755 "$repo/facts/$file" "$dest/$file"
    echo "CHANGED  $dest/$file"
    reload=1
  fi
done

rendered="$(sed -e "s#__DEST__#$dest#g" -e "s#__HOME__#$HOME#g" "$repo/facts/$label.plist")"
if [[ -f "$target" ]] && [[ "$(cat "$target")" == "$rendered" ]]; then
  echo "ok       $target"
else
  mkdir -p "$HOME/Library/LaunchAgents"
  printf '%s\n' "$rendered" > "$target"
  echo "CHANGED  $target"
  reload=1
fi

if launchctl print "$domain/$label" >/dev/null 2>&1 && [[ "$reload" -eq 0 ]]; then
  echo "ok       $label loaded"
  exit 0
fi
launchctl bootout "$domain/$label" 2>/dev/null || true
launchctl bootstrap "$domain" "$target"
echo "CHANGED  $label loaded (it runs once now)"
