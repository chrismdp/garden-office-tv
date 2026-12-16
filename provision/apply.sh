#!/bin/bash
# Set up chris-mini: kiosk, world page and feed service, doorbell takeover and its video
# decoder, AirPlay, Spotify, the Assist voice satellite and the HDMI sound fix, Avahi, grim.
# Run from this repo on the Mac. Safe to rerun: a finished box reports "0 change(s)".
set -euo pipefail

host="${FACTORY_FLOOR_HOST:-chris-mini}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10)
remote_dir="/tmp/factory-floor-provision"

echo "Pushing provision files to $host"
# The house's own settings (entity names with serial numbers, the Home Assistant address)
# live on the Mac, outside this repository, in ~/.config/factory-floor/home.env. When it is
# there it travels with the files and lands in /etc/factory-floor/home.env (root only).
local_dir="${FACTORY_FLOOR_LOCAL:-$HOME/.config/factory-floor}"
local_files=()
[ -f "$local_dir/home.env" ] && local_files=(-C "$local_dir" home.env)
# The TV Display MCP's listening address and unguessable path (MCP_HOST, MCP_PATH), in
# ~/.config/factory-floor/display-mcp.env, land in /etc/factory-floor/display-mcp.env (root only).
if [ -f "$local_dir/display-mcp.env" ]; then
  [ "${#local_files[@]}" -eq 0 ] && local_files=(-C "$local_dir")
  local_files+=(display-mcp.env)
fi
# The house's own wake word models, ~/.config/factory-floor/wakewords/*.tflite and *.json, land
# in the voice satellite's custom wake words.
if [ -d "$local_dir/wakewords" ]; then
  [ "${#local_files[@]}" -eq 0 ] && local_files=(-C "$local_dir")
  local_files+=(wakewords)
fi
# SC2029: remote_dir is a fixed path on purpose, expanded here.
# shellcheck disable=SC2029
# COPYFILE_DISABLE stops macOS tar adding ._ metadata files.
COPYFILE_DISABLE=1 tar --no-xattrs -C "$here" -cf - remote files ${local_files[@]+"${local_files[@]}"} \
  | ssh "${ssh_opts[@]}" "$host" "rm -rf '$remote_dir' && mkdir -p '$remote_dir' && tar -C '$remote_dir' -xf -"

echo "Running setup on $host"
# shellcheck disable=SC2029
ssh "${ssh_opts[@]}" "$host" "sudo bash '$remote_dir/remote/setup.sh'; status=\$?; rm -rf '$remote_dir'; exit \$status"
