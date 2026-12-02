#!/bin/bash
# Install the See It Done read-only token for the Factory Floor feed on chris-mini.
# Run on your Mac, from this repo:  provision/set-sid-token.sh [SEE_IT_DONE_URL]
#
# The URL is not secret and may be given as the argument or typed. The token is typed or
# pasted with hidden input and travels to chris-mini over ssh on standard input only:
# never as an argument, never echoed, never in shell history or a local file. On
# chris-mini it lands in /etc/factory-floor/sid.env (root only, mode 600).
set -euo pipefail

host="${FACTORY_FLOOR_HOST:-chris-mini}"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10)

sid_url="${1:-}"
if [ -z "$sid_url" ]; then
  printf 'See It Done address (for example https://seeitdone.example.com): ' >&2
  IFS= read -r sid_url
fi
sid_url="${sid_url%/}"
if [[ ! "$sid_url" =~ ^https?://[A-Za-z0-9.:/_-]+$ ]]; then
  echo "That does not look like a web address. Nothing changed." >&2
  exit 1
fi

printf 'Paste the See It Done read-only token (hidden), then press Return: ' >&2
IFS= read -rs token
printf '\n' >&2

if [ -z "$token" ]; then
  echo "No token entered. Nothing changed." >&2
  exit 1
fi
# Characters systemd reads literally from an environment file.
if [[ ! "$token" =~ ^[A-Za-z0-9._~+/=-]+$ ]]; then
  unset token
  echo "The token has characters this script does not expect. Nothing changed." >&2
  exit 1
fi

# printf is a shell builtin, so the token is never on any process's command line.
printf 'SID_URL=%s\nSID_TOKEN=%s\n' "$sid_url" "$token" \
  | ssh "${ssh_opts[@]}" "$host" 'sudo sh -c "umask 077 && mkdir -p /etc/factory-floor && cat > /etc/factory-floor/sid.env.new && chmod 600 /etc/factory-floor/sid.env.new && mv /etc/factory-floor/sid.env.new /etc/factory-floor/sid.env && systemctl restart factory-floor-feed.service"'
unset token
echo "Token installed on $host. Waiting for the first poll..."

for _ in $(seq 20); do
  state="$(ssh "${ssh_opts[@]}" "$host" 'curl -fsS http://127.0.0.1:4180/api/state' 2>/dev/null || true)"
  case "$state" in
    *'"source":"live"'*'"ready":true'*)
      echo "See It Done: live data on screen."
      exit 0
      ;;
  esac
  sleep 1
done
echo "No live data yet. See: ssh $host journalctl -u factory-floor-feed -n 20" >&2
exit 1
