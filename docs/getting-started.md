# Getting started

How to set up the Garden Office TV, connect it to your services, and test it. For how each part of the screen works, see [How it works](reference.md).

## Provisioning

`provision/apply.sh` sets up chris-mini from this Mac: kiosk (cage and Chromium), the feed and watchdog services, the world page, the door video decoder (go2rtc from its official release, checked against its pinned SHA-256; ffmpeg; libva-utils for `vainfo`), UxPlay AirPlay receiver named "Garden Office TV" (1.74, built on the box from a pinned upstream commit by `provision/files/uxplay/PKGBUILD`; screen mirroring, and with `-hls` video cast from the YouTube app, H.264 up to 720p), the Spotify Connect receiver (librespot from the Arch repos), the Assist voice satellite (linux-voice-assistant at a pinned commit), Avahi, grim and rsync (for the photos). Rerunning it on a finished box changes nothing. Capture the live display with:

```
ssh chris-mini 'XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 grim -' > screen.png
```

## The house's own settings

The repository holds no household details. Four files on the Mac, outside the repository in `~/.config/factory-floor/` (or the folder `FACTORY_FLOOR_LOCAL` names), hold them. Each is optional; without it the made-up names in the code are used.

- `home.env`, for the box. `provision/apply.sh` takes it to chris-mini as `/etc/factory-floor/home.env` (root only) and the feed reads it at start. `provision/set-ha-token.sh` reads `HA_URL` from it.

  ```
  HA_URL=http://<home assistant>:8123
  HA_ALPHA_ESS=sensor.alpha_ess_energy_statistics_<serial>_<serial>
  HA_ZAPPI=sensor.zappi_myenergi_zappi_<serial>
  HA_EDDI=sensor.eddi_myenergi_eddi_<serial>
  HA_PERSON=person.<you>
  ```

- `display-mcp.env`, for the TV Display MCP server. `provision/apply.sh` takes it to chris-mini as `/etc/factory-floor/display-mcp.env` (root only). `MCP_HOST` is the box's address on the home network, and `MCP_PATH` is `/mcp/` followed by at least 32 random hexadecimal characters (`openssl rand -hex 32`); the path is the password, so keep it out of anything shared. Home Assistant's MCP integration is pointed at `http://<MCP_HOST>:4181<MCP_PATH>`.

  ```
  MCP_HOST=192.0.2.10
  MCP_PATH=/mcp/0123456789abcdef0123456789abcdef
  ```

- `portfolio.json`, for `portfolio/portfolio.py`: `{"accounts": [["Account name", "Row"], ...], "short_names": [["Holding name prefix", "Short"], ...]}`.
- `facts.json`, for `facts/facts.py`: `{"places": [["regex for a place near home", minutes to leave before], ...]}`.

## Connecting Home Assistant, See It Done and GitHub

The feed reads three services with tokens kept on chris-mini in `/etc/factory-floor/` (root only). Without a token, that part of the screen shows made-up figures and the bottom-left corner says `Sample data` (`Home offline` for Home Assistant). Each script is run on your Mac, in this repo, and can be run again to replace a token.

1. **Home Assistant.** Make the token: open your Home Assistant (for example `http://homeassistant.local:8123`), click your name at the bottom left (your profile), open the **Security** tab, scroll to **Long-lived access tokens** and click **Create token**. Name it `Factory Floor`. Copy the token; Home Assistant shows it only once. Then run `provision/set-ha-token.sh`, paste the token when asked (nothing shows as you paste) and press Return. The script puts it in `/etc/factory-floor/ha.env`, restarts the feed, and waits until it says `Home Assistant: connected.` Within a few seconds the sky, weather, house and office show your real ones, and the door camera connects in the background.
2. **See It Done.** With a read-only token, run `provision/set-sid-token.sh https://<see-it-done-address>` the same way. The `Sample data` mark goes away at the next poll.
3. **GitHub**, for the build factory's figures. Make a fine-grained personal access token on GitHub (**Settings**, **Developer settings**, **Fine-grained tokens**, **Generate new token**): name it `Factory Floor`, give it access to `chrismdp/seeitdone` only, with **Issues**, **Pull requests** and **Actions** read-only and nothing else. Then run `provision/set-github-token.sh` and paste it when asked (nothing shows as you paste). The script checks the token can read the repository before it installs anything, puts it on chris-mini in `/etc/factory-floor/github.env` (root only), restarts the feed, and waits until it says `GitHub: the factory's queues are live on screen.`

## Voice

With a USB microphone plugged into chris-mini and provisioning run, Home Assistant offers a new ESPHome device, `Garden Office TV`, under **Settings**, **Devices & services**, **Discovered**. Click **Add** and follow the voice set-up: it picks the wake word and the Assist pipeline (speech-to-text, the conversation agent and text-to-speech). Say the wake word ("Okay Nabu" unless you chose another) and carry straight on with the question, or wait for the chime; the reply plays through the TV.

A wake word of your own (an openWakeWord model, `.tflite`, trained for example with Home Assistant's wake word notebook) goes in `~/.config/factory-floor/wakewords/` on the Mac with a `.json` beside it naming it, such as `{"type": "openWakeWord", "wake_word": "Hey Example", "model": "hey_example.tflite", "openWakeWord": {"probability_cutoff": 0.5}}`. `provision/apply.sh` takes it to the satellite, and Home Assistant then offers it in the satellite's wake word list. It stays out of this repository.

## Photos

`photos/sync-favourites.sh` runs on your Mac every day at 04:10 and 13:10 (and once when it is installed). It picks 20 photos (not videos) from your Apple Photos **Favourites**: first up to 10 taken on today's date, give or take 3 days, in past years ("on this day"), then random favourites to make up 20. It asks Photos itself to export them (an AppleScript) as Photos shows them, not the originals, so a photo turned upright or cropped in Photos comes out that way; Photos downloads any that are only in iCloud and the only permission macOS asks for is to control Photos. ImageMagick (`magick`) turns each into an upright JPEG no larger than 1920×1080 and strips all metadata, location included; a copy that still has any EXIF is dropped. (`sips` keeps the GPS tags, so it is not used.) Then rsync replaces the set in `/var/lib/factory-floor/photos/` on chris-mini. The copies are made in a temporary folder that is deleted at the end. Each run writes one line to `~/Library/Logs/factory-floor-photos.log`.

If Photos is already open but does not answer a small question within a minute (a Photos left hung by an earlier run takes Apple events but never answers them, so every run after it would time out), the script kills it and the export starts a fresh one; it logs `Photos did not answer, so it was killed`. A Photos the run opened itself is quit when the run ends, so one is never left behind; a Photos you had open is left open.

The picker is tested without Photos: `cd photos && python3 -m unittest test_pick`.

Install or update it with `provision/mac/install-photos-agent.sh` (a user LaunchAgent, `com.cp.factory-floor-photos`; rerunning changes nothing). To test the convert-and-send half without Photos: `photos/sync-favourites.sh --from <folder of images>`.

**macOS asks once whether the script may control Photos.** The first run after install shows that prompt on this Mac: allow it. It covers only controlling Photos, not the rest of the disk. If a run logs `failed: cannot export from Photos`, check **System Settings → Privacy & Security → Automation** and turn Photos on for the entry listed there, then run `launchctl kickstart gui/$(id -u)/com.cp.factory-floor-photos`.

## The portfolio

`portfolio/portfolio.py` runs on your Mac every 30 minutes (a user LaunchAgent, `co.chrismdp.factory-floor-portfolio`, installed with `portfolio/install-portfolio-agent.sh`). It reads Today's investments snapshot and its history on the VPS over `ssh vps` and writes `/var/lib/factory-floor/investments.json` on chris-mini whole. The file holds percentages only, never money, units, prices or values: for the total and each account the day move (`day_change_pct`), the week so far (`week_change_pct`), each account's month so far (`month_change_pct`) and the gain against money put in (`all_time_pct`); each holding's day move by short name (`movers`, biggest first; the screen shows those of 4% or more); and one headline. Each run writes one line to `~/Library/Logs/factory-floor-portfolio.log`, with the total's day and week moves only.

The week is worked out from each account's daily time-weighted index (which ignores money paid in): the index at the last close before today, over the index at the close of the last trading day before this Monday, with today's live day move chained on. So the week and today always agree, a Monday's week is its day, and Friday's last snapshot (the investments feed runs on weekdays only) holds the week all weekend. An account opened this week counts from its first day. The total's week is the accounts' weeks weighted by their values at the start of the week.

The two SIPPs are one row, **SIPP**, worked out on the Mac from the two accounts' values (`combine` in `portfolio.py`); only the resulting percentages leave it. Today weights each by its value at the previous close (its value over one plus its day move); the week weights each by its value at the start of the week, as the total's week does; all time is the two values together against the money put into both (each one's value over one plus its gain). Any other account keeps its own row. Tests: `cd portfolio && python3 -m unittest test_portfolio`.

## The facts file

`facts/facts.py` runs on your Mac every 2 minutes (and once when it is installed) and writes `/var/lib/factory-floor/facts.json` on chris-mini whole (written to a temporary file, then renamed), root-owned, mode 644. The TV's cards for meetings, talks, waiting agents, failed builds and hot posts read it, and so does the Claude and Codex usage line. Each run writes one line of counts to `~/Library/Logs/factory-floor-facts.log`, never a title or a name. Everything it reads, it only reads.

- **meetings** (now to the end of tomorrow, at most 5) and **talks_away** (next 36 hours): your calendar, read on the VPS by `facts/vps_read.py` (sent over `ssh vps`) with `gog --readonly calendar events --all --max=1000 --json`. Each event is judged by the vault's own rules in `~/vault/scripts/format_calendar.py` (declined, Ideal Week, someone else's calendar such as Family, all day, a meeting with someone else), so a solo block is never a meeting. Reclaim's copies ("created by Reclaim") and cancelled events are left out, and an invitation on two calendars counts once. `kind` is `in_person` when the event has a real place (even if Google added a Meet link), `video` for a Meet, Zoom or Teams link, otherwise `other`. A talk is an event with talk, keynote, workshop, webinar, training, podcast or conference in its title or description and a real place that is not "Home" or "Office".
- **leave_by** (in-person only) is a fixed time per place: 2 hours before a meeting in London, the minutes set for each place near home in the Mac's `~/.config/factory-floor/facts.json` (see "The house's own settings"), none for anywhere else. **train** is always null: live trains need a National Rail (Darwin) or Realtime Trains key, and there is none on the Mac or the VPS.
- **agents_waiting**: Claude Code sessions, on the VPS and on this Mac, whose own registry (`~/.claude/sessions/<pid>.json`, live processes only) has said `waiting` (a permission prompt or a question for you) for 20 minutes or more. The Telegram agents and project sessions run non-interactively and never wait for you; their questions reach you as decisions.
- **builds_failed**: GitHub Actions through `gh`, on your own repos pushed in the last three days: for each CI or deploy workflow (runs started by a push, by hand, or by GitHub Pages; not schedules, Dependabot, or the factory's own steps: its build/ branches and See It Done's spec, build, land and trace workflows, which the factory's sweep restarts and the TV counts as stuck instead) its latest finished run on the default branch, when that failed within 48 hours. review-board has no workflows (it deploys with `deploy.sh` on the VPS, which leaves no record), so it never shows here.
- **posts_hot**: your posts on LinkedIn, X, YouTube and Bluesky in their first 7 days that are reaching far more people than your other posts on the same platform did by the same day, from Zernio. Reach is impressions on LinkedIn and X, views on YouTube, and on Bluesky, which gives no view counts, likes, reposts and replies. A post is on day 0 on the (UTC) day it went out; Zernio keeps each post's reach at the end of each day, so a post on day 2 is judged by what it has gained today against what your other posts on that platform from the last 60 days gained over their whole day 2. Counting today's gain rather than the total means a post that took off days ago and has stopped no longer shows. It is hot at the median gain plus three standard deviations, and only when today's gain is also at least what your posts there usually get on their first day, measured robustly (the median distance from the median times 1.4826, and at least the square root of the median) so that a few big posts cannot raise the bar; with fewer than 5 posts to compare, as on YouTube today, nothing is hot. `facts/zernio_read.py` runs on the VPS over `ssh vps` (the key, `ZERNIO_API_KEY`, stays there) and only reads. Zernio gives one post's daily reach per request, so the last 7 days are read at most every 15 minutes and the last 60 every 6 hours, cached in `~/Library/Caches/factory-floor/posts.json` and `posts-history.json`; only the first words of each post leave the VPS.
- **usage**: how much of Claude's and Codex's 5-hour session and week is used, and when each resets, for the line under the factory line: `{"claude": {"session": {"used_pct", "resets_at"}, "week": {...}}, "codex": {...}}`, a tool left out when it cannot be read and a window `null` when the plan has none. Claude's is the subscription's own usage page, read on the VPS by `facts/vps_read.py` with the sign-in Claude Code keeps there (`~/.claude/.credentials.json`; this Mac keeps its in the Keychain). Codex's is the newest rate-limit reading Codex wrote into its own session logs (`~/.codex/sessions/`), on the VPS or this Mac, whichever is newer: it is as of Codex's last use, and the TV counts a window as empty once its reset time has passed. Only percentages and times are kept, never Codex's credit balance.
- **load**: the VPS's and this Mac's load averages over 1, 5 and 15 minutes and each one's core count, for the busy machine card: `{"vps": {"avg": [1 min, 5 min, 15 min], "cores": 4}, "mac": {...}}`, a machine left out when it cannot be read. The VPS's is read by `facts/vps_read.py` in the same `ssh vps` as the calendar, so a VPS too busy to answer within 2 minutes stops the whole file, and the cards then go stale.

If the calendar cannot be read, nothing is written and the TV marks the calendar stale after 10 minutes. If GitHub cannot be reached, the file is written with no builds and the log says `builds unknown`. If Zernio fails or takes over 2 minutes, the file is written with no hot posts, the log says `posts unknown`, and Zernio is asked again 15 minutes later. If Claude's usage page or Codex's logs cannot be read, that tool is left out and its figures leave the screen.

Install or update it with `facts/install-facts-agent.sh` (a user LaunchAgent, `co.chrismdp.factory-floor-facts`, running copies of the scripts in `~/.local/share/factory-floor/facts`; rerunning changes nothing). Tests: `cd facts && python3 -m unittest test_facts`.

## Demo mode: photographing the screen

For pictures to share, `ssh chris-mini factory-floor-demo` puts the screen in demo mode for 15 minutes (`factory-floor-demo 30` for 30, up to 120; `factory-floor-demo off` ends it at once). In demo mode everything on screen is made up: the decisions, the factory's figures, the goals, the portfolio and its movers, the office's temperatures and the line on the house. The house is a generic detached one, not yours, and the photos are stock landscapes (`provision/files/demo-photos/`, free-to-use photos from Unsplash). Nothing live reaches the page while it is on: no Home Assistant, See It Done, GitHub, calendar or cards, no photos of yours, no door camera or parcel still (the feed refuses those pictures too). A phone mirroring or casting to the TV (a YouTube Short, say) still shows, in its usual place. The doorbell does not take over during it. The screen is at full brightness, even at night, with no marks in the corner; `factory-floor-test evening night` shows the night clock in its place, and `evening auto` brings the dashboard back. It ends by itself at the time given, or when the feed restarts, and the live screen comes back within 5 seconds.

## Testing the doorbell takeover and the sky

On chris-mini, `factory-floor-test` fakes the front door without Home Assistant:

```
ssh chris-mini factory-floor-test person-on    # "SOMEONE AT THE DOOR"
ssh chris-mini factory-floor-test person-off   # stays 30 more seconds, then fades back
ssh chris-mini factory-floor-test ring         # "DOORBELL" for 30 seconds
ssh chris-mini factory-floor-test clear        # end any takeover now
```

It also steps the sample house through times of day and weather. Only the sample answers: with the Home Assistant token installed the house shows live data, and these say so and change nothing.

```
ssh chris-mini factory-floor-test sky day sunny      # time of day, and optionally the weather
ssh chris-mini factory-floor-test sky dusk rainy
ssh chris-mini factory-floor-test sky night clear-night
ssh chris-mini factory-floor-test sky now            # back to the real sun
ssh chris-mini factory-floor-test weather snowy      # sunny, clear-night, partlycloudy, cloudy, fog, rainy,
                                                     # pouring, lightning-rainy, snowy, snowy-rainy, windy
ssh chris-mini factory-floor-test car charging       # away, plugged or charging
ssh chris-mini factory-floor-test chris away         # home or away
ssh chris-mini factory-floor-test reset              # the sample house as normal
```

And it raises or clears any exception card, with made-up data that the real rule reads, at any time:

```
ssh chris-mini factory-floor-test exception leave on       # leave meeting agent build rain parcel car load
ssh chris-mini factory-floor-test exception car off        #   talk factory stuck post
ssh chris-mini factory-floor-test exception clear          # take every test card down
```

The leave and meeting cards count down from when you raise them, as real ones would. The parcel card shows a still from the real package camera (a drawing of a box while Home Assistant is not connected).

And it steps the screen's modes:

```
ssh chris-mini factory-floor-test call on                  # call mode; off, or auto (from the calendar)
ssh chris-mini factory-floor-test evening done             # "Done today"; dim, night, off, or auto (the clock)
```

They post to the feed's local-only test endpoints, `POST http://127.0.0.1:4180/test/door`, `/test/home`, `/test/exceptions` and `/test/screen`. A scene, test card or step stays until you change it, reset it, set it back to `auto` or the feed restarts.
