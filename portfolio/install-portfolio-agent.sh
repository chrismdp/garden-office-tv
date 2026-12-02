#!/usr/bin/env bash
# Install the LaunchAgent that copies the portfolio's day move to the TV every 30 minutes.
# Run on chris-cp. A second run changes nothing.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
label=co.chrismdp.factory-floor-portfolio
target="$HOME/Library/LaunchAgents/$label.plist"
rendered="$(sed -e "s#__REPO__#$repo#g" -e "s#__HOME__#$HOME#g" "$repo/portfolio/$label.plist")"
if [[ -f "$target" ]] && [[ "$(cat "$target")" == "$rendered" ]]; then
  echo "ok       $label unchanged"
  exit 0
fi
mkdir -p "$HOME/Library/LaunchAgents"
printf '%s\n' "$rendered" > "$target"
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$target"
echo "CHANGED  $label installed"
