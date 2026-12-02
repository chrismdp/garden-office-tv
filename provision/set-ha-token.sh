#!/bin/bash
# Install the Home Assistant token for the Factory Floor feed on chris-mini.
# Run on your Mac, from this repo:  provision/set-ha-token.sh
#
# The token is typed or pasted with hidden input. It travels to chris-mini over ssh on
# standard input only: never as an argument, never echoed, never in shell history or a
# local file. On chris-mini it lands in /etc/factory-floor/ha.env (root only, mode 600).
set -euo pipefail

host="${FACTORY_FLOOR_HOST:-chris-mini}"
# Home Assistant's address: HA_URL, else the HA_URL line in the Mac's own
# ~/.config/factory-floor/home.env (kept out of this repository), else homeassistant.local.
local_env="${FACTORY_FLOOR_LOCAL:-$HOME/.config/factory-floor}/home.env"
ha_url="${HA_URL:-}"
if [ -z "$ha_url" ] && [ -f "$local_env" ]; then
  ha_url="$(sed -n 's/^HA_URL=//p' "$local_env" | tail -n 1)"
fi
ha_url="${ha_url:-http://homeassistant.local:8123}"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10)

printf 'Paste the Home Assistant long-lived access token (hidden), then press Return: ' >&2
IFS= read -rs token
printf '\n' >&2

if [ -z "$token" ]; then
  echo "No token entered. Nothing changed." >&2
  exit 1
fi
if [[ ! "$token" =~ ^[A-Za-z0-9._-]+$ ]]; then
  unset token
  echo "That does not look like a Home Assistant token (unexpected characters). Nothing changed." >&2
  exit 1
fi

# printf is a shell builtin, so the token is never on any process's command line.
printf 'HA_URL=%s\nHA_TOKEN=%s\n' "$ha_url" "$token" \
  | ssh "${ssh_opts[@]}" "$host" 'sudo sh -c "umask 077 && mkdir -p /etc/factory-floor && cat > /etc/factory-floor/ha.env.new && chmod 600 /etc/factory-floor/ha.env.new && mv /etc/factory-floor/ha.env.new /etc/factory-floor/ha.env && systemctl restart factory-floor-feed.service"'
unset token
echo "Token installed on $host. Waiting for the feed to reach Home Assistant..."

for _ in $(seq 20); do
  state="$(ssh "${ssh_opts[@]}" "$host" 'curl -fsS http://127.0.0.1:4180/api/state' 2>/dev/null || true)"
  case "$state" in
    *'"ha":{"connected":true'*)
      echo "Home Assistant: connected. The camera stream starts within a few seconds."
      exit 0
      ;;
    *'token rejected'*)
      echo "Home Assistant rejected the token. Make a new one and run this script again." >&2
      exit 1
      ;;
  esac
  sleep 1
done
echo "Not connected yet. See: ssh $host journalctl -u factory-floor-feed -n 20" >&2
exit 1
