# Garden Office TV

Provisioning and code for the office TV display on `chris-mini` (Late 2014 Mac mini, minimal Arch Linux, user `chris`, passwordless sudo, reached as `ssh chris-mini` over Tailscale).

## Rules

- Everything on chris-mini is set up by scripts in this repo. Never hand-configure the box without the change also landing here; the box must be rebuildable from a fresh Arch install by rerunning the scripts.
- Scripts are idempotent: a second run changes nothing and exits 0.
- Information first: anything Chris needs to see appears on screen in under a second. Animation never delays information.
- chris-mini does light jobs only. No builds or heavy agent work run there.
- No automatic system updates. Updates run on purpose.
- Never change chris-mini's SSH settings, sudoers, Tailscale or network configuration from this repo.
- Install a finished, checked build on chris-mini with `provision/apply.sh` without asking Chris first, then show him a screenshot from the TV.
- Every change to what the screen shows also updates demo mode's made-up data in the same commit, so demo mode always shows the current layout (Chris, 3 December 2026).

## Gates

- **Affected gate:** `shellcheck` on every changed shell script, plus `bash -n` on each. For changes under `provision/files/feed/`, the feed's unit tests: `cd provision/files/feed && node --test test/*.test.js` (Node 22 or later, no dependencies; the whole suite runs in under a second).
- **Real behaviour:** apply to chris-mini and check the result on the live box (screenshots of the display, service status). Green shellcheck is not enough.

## Remote

`origin` is the public repo https://github.com/chrismdp/garden-office-tv. Push `main` after each merge, so GitHub holds what chris-mini runs.

It is public, so nothing personal goes in it: no tokens, household names, home addresses or network addresses, device serial numbers, money, or photos of the house, the family or the camera. The household's own values live outside the repo on the Mac, in `~/.config/factory-floor/` (docs/getting-started.md, "The house's own settings"); tests and the README use made-up ones.
