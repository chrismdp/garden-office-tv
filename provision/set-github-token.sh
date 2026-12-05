#!/bin/bash
# Install the GitHub read-only token for the Factory Floor feed on chris-mini, so the TV shows
# the See It Done build factory's queues.
# Run on your Mac, from this repo:  provision/set-github-token.sh
#
# The token is a fine-grained personal access token on chrismdp/seeitdone alone, with read-only
# Issues, Pull requests and Actions. It is typed or pasted with hidden input, checked against GitHub
# (GET /repos/chrismdp/seeitdone) and travels to chris-mini over ssh on standard input only:
# never as an argument, never echoed, never in shell history or a local file. On chris-mini it
# lands in /etc/factory-floor/github.env (root only, mode 600).
set -euo pipefail

host="${FACTORY_FLOOR_HOST:-chris-mini}"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10)
repo="chrismdp/seeitdone"

printf 'Paste the GitHub token for %s (hidden), then press Return: ' "$repo" >&2
IFS= read -rs token
printf '\n' >&2

if [ -z "$token" ]; then
  echo "No token entered. Nothing changed." >&2
  exit 1
fi
# GitHub's tokens are letters, digits and underscores; anything else is a paste gone wrong.
if [[ ! "$token" =~ ^[A-Za-z0-9_]+$ ]]; then
  unset token
  echo "That does not look like a GitHub token. Nothing changed." >&2
  exit 1
fi

# Check the token can read the repository's Actions runs (and so the repository) before installing it. curl reads the header from
# its standard input (-K -), and printf is a shell builtin, so the token is never on any
# process's command line.
status="$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
  | curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -K - \
      -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' -H 'User-Agent: factory-floor' \
      "https://api.github.com/repos/$repo/actions/runs?per_page=1" || true)"
case "$status" in
  200) echo "GitHub: the token can read $repo and its Actions runs." ;;
  401)
    unset token
    echo "GitHub refused the token (HTTP 401): it is wrong, expired or revoked. Nothing changed." >&2
    exit 1
    ;;
  403 | 404)
    unset token
    echo "The token cannot see $repo (HTTP $status). Give it access to that repository, with Issues, Pull requests and Actions read-only. Nothing changed." >&2
    exit 1
    ;;
  000 | "")
    unset token
    echo "Could not reach GitHub to check the token. Nothing changed." >&2
    exit 1
    ;;
  *)
    unset token
    echo "GitHub answered HTTP $status when checking the token. Nothing changed." >&2
    exit 1
    ;;
esac

printf 'GITHUB_TOKEN=%s\n' "$token" \
  | ssh "${ssh_opts[@]}" "$host" 'sudo sh -c "umask 077 && mkdir -p /etc/factory-floor && cat > /etc/factory-floor/github.env.new && chmod 600 /etc/factory-floor/github.env.new && mv /etc/factory-floor/github.env.new /etc/factory-floor/github.env && systemctl restart factory-floor-feed.service"'
unset token
echo "Token installed on $host. Waiting for the first poll..."

for _ in $(seq 30); do
  state="$(ssh "${ssh_opts[@]}" "$host" 'curl -fsS http://127.0.0.1:4180/api/state' 2>/dev/null || true)"
  case "$state" in
    *'"factory":{"source":"live","stale":false,"ready":true'*)
      echo "GitHub: the factory's queues are live on screen."
      exit 0
      ;;
  esac
  sleep 1
done
echo "No live factory figures yet. See: ssh $host journalctl -u factory-floor-feed -n 20" >&2
exit 1
