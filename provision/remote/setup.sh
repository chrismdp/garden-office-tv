#!/bin/bash
# Runs on chris-mini as root (apply.sh starts it with sudo). Idempotent: every step checks
# the current state first, and a rerun on a finished box changes nothing and exits 0.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
files="$here/files"
kiosk_user="chris"
changes=0

log()     { printf '%s\n' "$*"; }
changed() { changes=$((changes + 1)); log "CHANGED  $*"; }
ok()      { log "ok       $*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "run as root" >&2
  exit 1
fi
if [ "$(id -u "$kiosk_user")" -ne 1000 ]; then
  echo "uxplay.service assumes $kiosk_user has uid 1000" >&2
  exit 1
fi

# install_file SRC DEST MODE: copy when missing or different. Sets file_changed=1 when it wrote.
file_changed=0
install_file() {
  local src="$1" dest="$2" mode="$3"
  if [ -f "$dest" ] && cmp -s "$src" "$dest" && [ "$(stat -c %a "$dest")" = "$mode" ]; then
    ok "$dest"
  else
    install -D -m "$mode" -o root -g root "$src" "$dest"
    changed "$dest"
    file_changed=1
  fi
}

# install_tree SRC DEST: every file under SRC (tests left out) to DEST, mode 644, and
# remove files in DEST that SRC no longer has. Sets tree_changed=1 when anything changed.
tree_changed=0
install_tree() {
  local src="$1" dest="$2" rel
  tree_changed=0
  while IFS= read -r -d '' rel; do
    rel="${rel#./}"
    file_changed=0
    install_file "$src/$rel" "$dest/$rel" 644
    [ "$file_changed" -eq 1 ] && tree_changed=1
  done < <(cd "$src" && find . -type f ! -path './test/*' -print0 | sort -z)
  if [ -d "$dest" ]; then
    while IFS= read -r -d '' rel; do
      rel="${rel#./}"
      if [ ! -f "$src/$rel" ] || [[ "$rel" == test/* ]]; then
        rm -f "$dest/$rel"
        changed "removed $dest/$rel"
        tree_changed=1
      fi
    done < <(cd "$dest" && find . -type f -print0 | sort -z)
  fi
}

# --- Packages from the official repos ---------------------------------------------------
# No -y and no -u: this script never updates the system. Updates run on purpose.
packages=(
  cage chromium grim ttf-dejavu
  avahi nss-mdns
  gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav libva-intel-driver
  gst-plugin-va # vah264dec: YouTube casts decode H.264 on the GPU (factory-floor-airplay)
  alsa-utils
  git base-devel cmake
  nodejs-lts-krypton npm curl # npm installs the display MCP's dependencies
  rsync # receives the picture frame's photos from the Mac (photos/sync-favourites.sh)
  ffmpeg libva-utils # the door video: decode H.265, encode H.264 on the GPU; vainfo
  gst-rtsp-server # rtspclientsink: AirPlay pictures published to go2rtc for the page
  librespot # Spotify Connect: the TV as a speaker in the Spotify app (factory-floor-spotify)
  mpv uv # the voice satellite: libmpv plays its replies; uv brings its own Python (factory-floor-voice)
)
mapfile -t missing < <(pacman -T "${packages[@]}" || true)
if [ "${#missing[@]}" -gt 0 ]; then
  pacman -S --needed --noconfirm "${missing[@]}"
  changed "installed packages: ${missing[*]}"
else
  ok "packages present"
fi

# --- UxPlay 1.74 from upstream (our PKGBUILD; built with makepkg as the unprivileged user) ---
# A one-off build of a few minutes, and again only when the pinned version changes.
airplay_restart=0
# epoch=1 matches the AUR package (1:1.73.7), so pacman sees ours as an upgrade.
pkgbuild_field() { sed -n "s/^$1=//p" "$files/uxplay/PKGBUILD"; }
uxplay_ver="$(pkgbuild_field pkgver)-$(pkgbuild_field pkgrel)"
uxplay_want="$(pkgbuild_field epoch):$uxplay_ver"
uxplay_have="$(pacman -Q uxplay 2>/dev/null | cut -d' ' -f2 || true)"
if [ "$uxplay_have" = "$uxplay_want" ]; then
  ok "uxplay $uxplay_have installed"
else
  build_dir="/home/$kiosk_user/.cache/factory-floor/uxplay"
  rm -rf "$build_dir"
  sudo -u "$kiosk_user" -H mkdir -p "$build_dir"
  install -o "$kiosk_user" -m 644 "$files/uxplay/PKGBUILD" "$build_dir/PKGBUILD"
  for p in "$files"/uxplay/*.patch; do
    install -o "$kiosk_user" -m 644 "$p" "$build_dir/${p##*/}"
  done
  sudo -u "$kiosk_user" -H bash -c "cd '$build_dir' && makepkg -s --noconfirm"
  pkg="$(find "$build_dir" -maxdepth 1 -name "uxplay-$uxplay_want-*.pkg.tar.zst" ! -name '*debug*' | head -n 1)"
  pacman -U --noconfirm "$pkg"
  airplay_restart=1
  changed "built and installed uxplay $uxplay_want (was ${uxplay_have:-none})"
fi

# --- go2rtc (the door video's WebRTC and RTSP), the official release, checked ------------
go2rtc_version="1.9.15"
go2rtc_sha256="20b46c6910734cb05ecefb234066f36868ff19b42ba1418a7a32e13a3e035712"
go2rtc_bin=/usr/local/bin/go2rtc
door_restart=0
if [ -f "$go2rtc_bin" ] && [ "$(sha256sum "$go2rtc_bin" | cut -d' ' -f1)" = "$go2rtc_sha256" ] \
  && [ "$(stat -c %a "$go2rtc_bin")" = 755 ]; then
  ok "go2rtc $go2rtc_version"
else
  download="$(mktemp)"
  curl -fsSL --retry 3 -o "$download" \
    "https://github.com/AlexxIT/go2rtc/releases/download/v$go2rtc_version/go2rtc_linux_amd64"
  if [ "$(sha256sum "$download" | cut -d' ' -f1)" != "$go2rtc_sha256" ]; then
    rm -f "$download"
    echo "go2rtc $go2rtc_version download does not match its checksum; nothing installed" >&2
    exit 1
  fi
  install -m 755 -o root -g root "$download" "$go2rtc_bin"
  rm -f "$download"
  changed "installed go2rtc $go2rtc_version"
  door_restart=1
fi

# --- Timezone: the clock on the TV shows local time -------------------------------------
if [ "$(timedatectl show -p Timezone --value)" = "Europe/London" ]; then
  ok "timezone Europe/London"
else
  timedatectl set-timezone Europe/London
  changed "timezone set to Europe/London"
fi

# --- Files -------------------------------------------------------------------------------
kiosk_restart=0
feed_restart=0
watchdog_restart=0
daemon_reload=0

# The world page: the kiosk reloads it after a change.
install_tree "$files/web" /opt/factory-floor/web
[ "$tree_changed" -eq 1 ] && kiosk_restart=1

# The feed service.
install_tree "$files/feed" /opt/factory-floor/feed
[ "$tree_changed" -eq 1 ] && feed_restart=1

# The door video's decoder: go2rtc's config and its service.
file_changed=0
install_file "$files/door/go2rtc.yaml" /opt/factory-floor/door/go2rtc.yaml 644
[ "$file_changed" -eq 1 ] && door_restart=1

file_changed=0
install_file "$files/systemd/factory-floor-door.service" /etc/systemd/system/factory-floor-door.service 644
[ "$file_changed" -eq 1 ] && { door_restart=1; daemon_reload=1; }

file_changed=0
install_file "$files/bin/factory-floor-test" /usr/local/bin/factory-floor-test 755

# Demo mode: its switch, and the stock landscapes it shows in place of Chris's photos.
file_changed=0
install_file "$files/bin/factory-floor-demo" /usr/local/bin/factory-floor-demo 755
install_tree "$files/demo-photos" /opt/factory-floor/demo-photos

file_changed=0
install_file "$files/systemd/factory-floor-feed.service" /etc/systemd/system/factory-floor-feed.service 644
[ "$file_changed" -eq 1 ] && { feed_restart=1; daemon_reload=1; }

# The TV Display MCP (tv_show, tv_clear): Home Assistant's conversation agent puts text, an
# image or an alert on the screen through the feed's /api/display. Its listening address and
# unguessable path come from display-mcp.env, which apply.sh brings from the Mac; without that
# file the service stays off. Dependencies are installed from the lock file, again only when it
# changes.
display_mcp_restart=0
display_mcp_dir=/opt/factory-floor/display-mcp
for f in server.js package.json package-lock.json; do
  file_changed=0
  install_file "$files/display-mcp/$f" "$display_mcp_dir/$f" 644
  [ "$file_changed" -eq 1 ] && display_mcp_restart=1
done
display_mcp_lock="$(sha256sum < "$files/display-mcp/package-lock.json" | cut -d" " -f1)"
if [ -d "$display_mcp_dir/node_modules" ] && [ "$(cat "$display_mcp_dir/installed-lock" 2>/dev/null || true)" = "$display_mcp_lock" ]; then
  ok "display MCP dependencies"
else
  (cd "$display_mcp_dir" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  echo "$display_mcp_lock" > "$display_mcp_dir/installed-lock"
  changed "display MCP dependencies installed"
  display_mcp_restart=1
fi
file_changed=0
install_file "$files/systemd/factory-floor-display-mcp.service" /etc/systemd/system/factory-floor-display-mcp.service 644
[ "$file_changed" -eq 1 ] && { display_mcp_restart=1; daemon_reload=1; }
if [ -f "$here/display-mcp.env" ]; then
  file_changed=0
  install_file "$here/display-mcp.env" /etc/factory-floor/display-mcp.env 600
  [ "$file_changed" -eq 1 ] && display_mcp_restart=1
fi

# Take away factory-floor-raise.service where an earlier setup installed it.
if [ -f /etc/systemd/system/factory-floor-raise.service ]; then
  systemctl disable --now factory-floor-raise.service >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/factory-floor-raise.service
  daemon_reload=1
  changed "factory-floor-raise.service removed"
fi

# The screen's watchdog: restarts the kiosk when the page stops sending heartbeats.
file_changed=0
install_file "$files/bin/factory-floor-watchdog" /usr/local/bin/factory-floor-watchdog 755
[ "$file_changed" -eq 1 ] && watchdog_restart=1

file_changed=0
install_file "$files/systemd/factory-floor-watchdog.service" /etc/systemd/system/factory-floor-watchdog.service 644
[ "$file_changed" -eq 1 ] && { watchdog_restart=1; daemon_reload=1; }

# Brings the TV's sound back when HDMI returns with the picture but not the sound.
hdmi_sound_restart=0
file_changed=0
install_file "$files/bin/factory-floor-hdmi-sound" /usr/local/bin/factory-floor-hdmi-sound 755
[ "$file_changed" -eq 1 ] && hdmi_sound_restart=1

file_changed=0
install_file "$files/systemd/factory-floor-hdmi-sound.service" /etc/systemd/system/factory-floor-hdmi-sound.service 644
[ "$file_changed" -eq 1 ] && { hdmi_sound_restart=1; daemon_reload=1; }

# Credentials live here, root only. set-ha-token.sh and set-sid-token.sh write the files.
if [ -d /etc/factory-floor ] && [ "$(stat -c '%a %U' /etc/factory-floor)" = "700 root" ]; then
  ok "/etc/factory-floor"
else
  install -d -m 700 -o root -g root /etc/factory-floor
  changed "/etc/factory-floor (700 root)"
fi

# The house's own settings, when apply.sh brought them (see home.env in apply.sh).
if [ -f "$here/home.env" ]; then
  file_changed=0
  install_file "$here/home.env" /etc/factory-floor/home.env 600
  [ "$file_changed" -eq 1 ] && feed_restart=1
fi

file_changed=0
install_file "$files/bin/factory-floor-kiosk" /usr/local/bin/factory-floor-kiosk 755
[ "$file_changed" -eq 1 ] && kiosk_restart=1

file_changed=0
install_file "$files/bin/factory-floor-airplay" /usr/local/bin/factory-floor-airplay 755
[ "$file_changed" -eq 1 ] && airplay_restart=1

# Spotify Connect: librespot, and the program that tells the feed what it plays.
spotify_restart=0
file_changed=0
install_file "$files/bin/factory-floor-spotify-event" /usr/local/bin/factory-floor-spotify-event 755
file_changed=0
install_file "$files/systemd/factory-floor-spotify.service" /etc/systemd/system/factory-floor-spotify.service 644
[ "$file_changed" -eq 1 ] && { spotify_restart=1; daemon_reload=1; }

# The voice satellite for Home Assistant Assist: linux-voice-assistant at a pinned commit, in
# its own Python 3.13 from uv, so an Arch Python update never breaks it. Its dependencies come
# as ready-built wheels; done once, and again only when the pin or our patches change. The
# first patch waits a quarter of a second after the wake word: if speech carries straight on, it
# also sends the 0.2 seconds from before, so a question said in the same breath keeps its first
# word. It also keeps openWakeWord running through a conversation, as starting it afresh woke it
# on noise. The second lets Chris speak over a reply: it stops and listens to him, with no
# sound; and "stop" ends a reply at once, without a follow-up question.
# A service started just now is still restarted after the microphone rule, since it picks its
# source at start.
voice_restart=0
voice_commit="3f580591992ab7be618f961cc3b458ce0ee02a25"
voice_patches=("$files/voice/one-breath.patch" "$files/voice/barge-in.patch")
voice_installed="$voice_commit $(cat "${voice_patches[@]}" | sha256sum | cut -d" " -f1)"
voice_dir=/opt/factory-floor/voice
if [ "$(cat "$voice_dir/installed-commit" 2>/dev/null || true)" = "$voice_installed" ]; then
  ok "linux-voice-assistant ${voice_commit:0:7}"
else
  rm -rf "$voice_dir"
  install -d -m 755 -o "$kiosk_user" -g "$kiosk_user" "$voice_dir"
  sudo -u "$kiosk_user" -H bash -euc '
    cd "$1"
    git init -q lva && cd lva
    git fetch -q --depth 1 https://github.com/OHF-Voice/linux-voice-assistant.git "$2"
    git checkout -q FETCH_HEAD
    for patch in "${@:3}"; do git apply "$patch"; done
    export UV_PYTHON_INSTALL_DIR="$1/python"
    uv venv -q --python 3.13 --managed-python .venv
    uv pip install -q --python .venv/bin/python -e .
  ' _ "$voice_dir" "$voice_commit" "${voice_patches[@]}"
  echo "$voice_installed" > "$voice_dir/installed-commit"
  voice_restart=1
  changed "installed linux-voice-assistant ${voice_commit:0:7}"
fi

# The house's own wake words (openWakeWord .tflite models with their .json), when apply.sh
# brought them from ~/.config/factory-floor/wakewords/: kept out of this repository, as a model
# trained for the house may carry a name and a licence for personal use only. Home Assistant
# offers them in the satellite's wake word list. Ones no longer there are taken away.
voice_custom="$voice_dir/lva/wakewords/custom/openwakeword"
if [ -d "$here/wakewords" ]; then
  for f in "$here"/wakewords/*.tflite "$here"/wakewords/*.json; do
    [ -f "$f" ] || continue
    file_changed=0
    install_file "$f" "$voice_custom/${f##*/}" 644
    [ "$file_changed" -eq 1 ] && voice_restart=1
  done
fi
for f in "$voice_custom"/*.tflite "$voice_custom"/*.json; do
  [ -f "$f" ] || continue
  if [ ! -f "$here/wakewords/${f##*/}" ]; then
    rm -f "$f"
    changed "removed $f"
    voice_restart=1
  fi
done

# Replies play a little faster than they are recorded, at the same pitch. Home Assistant has no
# speed setting for ElevenLabs, and linux-voice-assistant has none for its player.
voice_speed=1.1
voice_player="$voice_dir/lva/linux_voice_assistant/player/libmpv.py"
voice_speed_line="        self._mpv[\"speed\"] = $voice_speed if name == \"tts\" else 1.0"
if grep -qxF "$voice_speed_line" "$voice_player"; then
  ok "voice replies at ${voice_speed}x"
else
  sed -i -e '/^        self\._mpv\["speed"\] = /d' \
    -e "/^        self\._mpv\[\"audio-buffer\"\] = /a\\$voice_speed_line" "$voice_player"
  grep -qxF "$voice_speed_line" "$voice_player"
  voice_restart=1
  changed "voice replies at ${voice_speed}x"
fi

file_changed=0
install_file "$files/systemd/factory-floor-voice.service" /etc/systemd/system/factory-floor-voice.service 644
[ "$file_changed" -eq 1 ] && { voice_restart=1; daemon_reload=1; }

file_changed=0
install_file "$files/systemd/kiosk.service" /etc/systemd/system/kiosk.service 644
[ "$file_changed" -eq 1 ] && { kiosk_restart=1; daemon_reload=1; }

file_changed=0
install_file "$files/systemd/uxplay.service" /etc/systemd/system/uxplay.service 644
[ "$file_changed" -eq 1 ] && { airplay_restart=1; daemon_reload=1; }

file_changed=0
install_file "$files/wireplumber/51-factory-floor-hdmi.conf" \
  "/home/$kiosk_user/.config/wireplumber/wireplumber.conf.d/51-factory-floor-hdmi.conf" 644
wireplumber_restart=0
if [ "$file_changed" -eq 1 ]; then
  airplay_restart=1
  wireplumber_restart=1
fi

file_changed=0
install_file "$files/wireplumber/52-factory-floor-usb-mic.conf" \
  "/home/$kiosk_user/.config/wireplumber/wireplumber.conf.d/52-factory-floor-usb-mic.conf" 644
if [ "$file_changed" -eq 1 ]; then
  voice_restart=1
  wireplumber_restart=1
fi
file_changed=0
install_file "$files/pipewire/60-factory-floor-echo-cancel.conf" \
  "/home/$kiosk_user/.config/pipewire/pipewire.conf.d/60-factory-floor-echo-cancel.conf" 644
pipewire_restart=0
if [ "$file_changed" -eq 1 ]; then
  pipewire_restart=1
  airplay_restart=1
  spotify_restart=1
  voice_restart=1
  chown -R "$kiosk_user:$kiosk_user" "/home/$kiosk_user/.config"
fi
[ "$wireplumber_restart" -eq 1 ] && chown -R "$kiosk_user:$kiosk_user" "/home/$kiosk_user/.config"

[ "$daemon_reload" -eq 1 ] && systemctl daemon-reload

# --- Keep the user manager (and with it Pipewire) running across kiosk restarts ----------
if [ -e "/var/lib/systemd/linger/$kiosk_user" ]; then
  ok "linger for $kiosk_user"
else
  loginctl enable-linger "$kiosk_user"
  changed "linger enabled for $kiosk_user"
fi

# --- Services ----------------------------------------------------------------------------
enable_now() {
  local unit="$1"
  if systemctl is-enabled --quiet "$unit"; then
    ok "$unit enabled"
  else
    systemctl enable "$unit"
    changed "$unit enabled"
  fi
}

enable_now avahi-daemon.service
enable_now factory-floor-feed.service
enable_now kiosk.service
enable_now uxplay.service
enable_now factory-floor-watchdog.service
enable_now factory-floor-door.service
enable_now factory-floor-spotify.service
enable_now factory-floor-voice.service
enable_now factory-floor-hdmi-sound.service

for unit in avahi-daemon.service factory-floor-feed.service kiosk.service uxplay.service factory-floor-watchdog.service factory-floor-door.service factory-floor-spotify.service factory-floor-voice.service factory-floor-hdmi-sound.service; do
  if systemctl is-active --quiet "$unit"; then
    ok "$unit active"
  else
    systemctl start "$unit"
    changed "$unit started"
    # A unit started just now already runs the new files: no restart needed.
    case "$unit" in
      kiosk.service) kiosk_restart=0 ;;
      uxplay.service) airplay_restart=0 ;;
      factory-floor-feed.service) feed_restart=0 ;;
      factory-floor-watchdog.service) watchdog_restart=0 ;;
      factory-floor-door.service) door_restart=0 ;;
      factory-floor-spotify.service) spotify_restart=0 ;;
      factory-floor-hdmi-sound.service) hdmi_sound_restart=0 ;;
    esac
  fi
done

if [ -f /etc/factory-floor/display-mcp.env ]; then
  enable_now factory-floor-display-mcp.service
  if systemctl is-active --quiet factory-floor-display-mcp.service; then
    ok "factory-floor-display-mcp.service active"
    if [ "$display_mcp_restart" -eq 1 ]; then
      systemctl restart factory-floor-display-mcp.service
      changed "factory-floor-display-mcp.service restarted"
    fi
  else
    systemctl start factory-floor-display-mcp.service
    changed "factory-floor-display-mcp.service started"
  fi
else
  ok "factory-floor-display-mcp.service off (no /etc/factory-floor/display-mcp.env)"
fi

if [ "$pipewire_restart" -eq 1 ]; then
  # The satellite aborts when its PulseAudio connection goes; stopped first, it starts again below
  systemctl stop factory-floor-voice.service
  # WirePlumber and the PulseAudio side go down with Pipewire; all three come back together
  systemctl --machine="$kiosk_user@.host" --user restart pipewire.service pipewire-pulse.service wireplumber.service
  changed "pipewire restarted"
elif [ "$wireplumber_restart" -eq 1 ]; then
  systemctl --machine="$kiosk_user@.host" --user restart wireplumber.service
  changed "wireplumber restarted"
fi

# The USB microphone at full gain. Pipewire drives its hardware capture control, so 100% on
# the source is the mixer's maximum; WirePlumber keeps the level across restarts. Speech at the
# desk peaks around -12 dBFS there, well clear of clipping. No boost above 100%: software gain
# raises the room noise as much as the voice.
wpctl_kiosk() { runuser -u "$kiosk_user" -- env XDG_RUNTIME_DIR="/run/user/1000" wpctl "$@"; }
mic_volume=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  mic_volume="$(wpctl_kiosk get-volume @DEFAULT_AUDIO_SOURCE@ 2>/dev/null | awk '{print $2}')" && [ -n "$mic_volume" ] && break
  sleep 1
done
if [ -z "$mic_volume" ]; then
  log "skip     USB microphone volume (no audio source yet)"
elif [ "$mic_volume" = "1.00" ]; then
  ok "USB microphone volume 100%"
else
  wpctl_kiosk set-volume @DEFAULT_AUDIO_SOURCE@ 1.0
  changed "USB microphone volume $mic_volume -> 100%"
fi
if [ "$feed_restart" -eq 1 ]; then
  systemctl restart factory-floor-feed.service
  changed "factory-floor-feed.service restarted"
fi
if [ "$kiosk_restart" -eq 1 ]; then
  systemctl restart kiosk.service
  changed "kiosk.service restarted"
fi
if [ "$airplay_restart" -eq 1 ] && [ "$kiosk_restart" -eq 0 ]; then
  systemctl restart uxplay.service
  changed "uxplay.service restarted"
fi

if [ "$watchdog_restart" -eq 1 ]; then
  systemctl restart factory-floor-watchdog.service
  changed "factory-floor-watchdog.service restarted"
fi

if [ "$door_restart" -eq 1 ]; then
  systemctl restart factory-floor-door.service
  changed "factory-floor-door.service restarted"
fi

if [ "$spotify_restart" -eq 1 ]; then
  systemctl restart factory-floor-spotify.service
  changed "factory-floor-spotify.service restarted"
fi

if [ "$hdmi_sound_restart" -eq 1 ]; then
  systemctl restart factory-floor-hdmi-sound.service
  changed "factory-floor-hdmi-sound.service restarted"
fi

if [ "$voice_restart" -eq 1 ]; then
  systemctl restart factory-floor-voice.service
  changed "factory-floor-voice.service restarted"
fi

log "done: $changes change(s)"
