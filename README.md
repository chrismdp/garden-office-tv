# Garden Office TV

[![The Garden Office TV in demo mode, with a phone casting a video to its right-hand column](docs/demo.gif)](docs/demo.mp4)

*The TV in demo mode: every figure, goal and photo on it is made up. [Watch the video](docs/demo.mp4).*

The office TV shows the time, the few numbers Chris acts on, a flat picture of his house under the real sky, his photos, and anything out of the ordinary. It runs on `chris-mini`, a Late 2014 Mac mini running minimal Arch Linux, reached over Tailscale as `ssh chris-mini`.

The design lives in See It Done, project "The Factory Floor", note `design.md`.

## Monday: switch on the doorbell

Until these steps are done, the TV shows sample data (marked "Sample data" in the bottom-left corner) and "Home offline": the sky follows the real sun, but the weather, solar panels, car and whether you are home are made up. The doorbell takeover can only be tested with `factory-floor-test`.

1. Make the token in Home Assistant. Open your Home Assistant (for example `http://homeassistant.local:8123`), click your name at the bottom left (your profile), open the **Security** tab, scroll to **Long-lived access tokens** and click **Create token**. Name it `Factory Floor`. Copy the token; Home Assistant shows it only once.
2. Install it. On your Mac, in this repo, run `provision/set-ha-token.sh`. Paste the token when asked (nothing shows as you paste) and press Return. The script puts it on chris-mini in `/etc/factory-floor/ha.env` (root only), restarts the feed, and waits until it says `Home Assistant: connected.`
3. Look at the TV. Within a few seconds "Home offline" disappears from the bottom-left corner, and the sky, weather and house show your real ones. The camera now connects in the background; you will not see it yet.
4. Walk to the front door. When the doorbell sees you, the right-hand side goes black and the front-door camera shows there at once in a rounded box (a quick fade, about a fifth of a second), with nothing written over it; the clock, decisions and goals on the left stay in sight. The first picture is a still under 4 seconds old; smooth video (20 frames a second, about a third of a second behind the camera's clock) fades in over it about 1.7 seconds later. The camera stays up while you are there and for 30 seconds after you leave or after the last ring, then the tiles fade back. If a phone is mirroring or casting (YouTube), its picture glides small into the bottom-right corner of the door picture while the camera is up and glides back afterwards; the sound carries on unchanged.
5. If the takeover says "Waiting for camera" for more than a few seconds, or the picture stays jerky, the smooth video has not started. Check `ssh chris-mini journalctl -u factory-floor-feed -u factory-floor-door -n 30` and tell Claude what it says: the feed logs what Home Assistant answered when the decoder asked for the camera (`door: ...`) and what the screen's browser saw (`camera: ...`).

When See It Done has a read-only token, run `provision/set-sid-token.sh https://<see-it-done-address>` the same way. The "Sample data" mark goes away at the next poll.

For the build factory's queues, make a fine-grained personal access token on GitHub (**Settings**, **Developer settings**, **Fine-grained tokens**, **Generate new token**): name it `Factory Floor`, give it access to `chrismdp/seeitdone` only, with **Issues** and **Pull requests** read-only and nothing else. Then run `provision/set-github-token.sh` and paste it when asked (nothing shows as you paste). The script checks the token can read the repository before it installs anything, puts it on chris-mini in `/etc/factory-floor/github.env` (root only), restarts the feed, and waits until it says `GitHub: the factory's queues are live on screen.`

## Reading the screen

The screen is quiet by default: near-black, with colour only where it means something. Nothing moves except the slow sky, a photo changing, a new card arriving, and a brief fade when a number changes.

**Left, top to bottom:**

- **The time** (24-hour), with the date beneath.
- **The office:** at the right of the clock, three small figures, each with its word: the garden office's temperature (`21.4° Office`) from its Tuya sensor, what the heater is set to (`20.0° Heater`), and the office's humidity (`58% Humidity`). Both temperatures always show one decimal, so they line up. The heater's setting is red while the heater is heating and white otherwise; its word says `Heater off` when it is switched off. The heater reports only on or off and has no power sensor, so heating is read as its own thermostat decides: switched on, with its own thermometer below its setting. The room's figures are quiet grey-white. A figure not known is a faint dash; sample figures, and figures while Home Assistant is offline, are dimmed.
- **Decisions waiting:** the open decisions in See It Done. The number is green when there are any; at zero it is quiet grey.
- **The factory:** to the right of the decisions, two figures, right-aligned in the two figure columns of the tables below, their labels on the decisions label's baseline: **Needs me** and **Stuck**, from the See It Done build factory on GitHub (see "The build factory" below). Quiet grey; "Needs me" above 0 turns green, like the decisions. Red is the alarm, the only red on the screen: "Stuck" is red whenever it is above 0, and "Needs me" is red when it is above its control limit (see "The control limits" below), which overrides the green. Stale or sample figures are grey, like the decisions. A figure that changes fades in briefly like the other numbers; before the first good read each is a faint dash.
- **Goals:** Chris's open goals from See It Done, in the height the column has between the decisions and the portfolio. Chris means to hold at most three goals in each period, so each period shows up to three titles. **Today** first, a little larger: the missed goals (past their due date), in a soft amber, then today's; "Nothing due today" when there are none. Then **This week**, **This month**, **This quarter** and **This year**, smaller, each under a quiet heading; a period with no goals has no heading. Later goals are left out. Each title is one line, cut with an ellipsis. A period holding more than it shows says so in soft orange at the right of its heading (`+18 more`): too many goals is the thing to notice. The periods fill the space in order, and filling stops at the first that cannot show its three; a period after that is only its count, the counts sharing one quiet line (`21 this week · 17 this quarter`), orange when over three, so a period is never dropped. Stale or sample goals are dimmed to grey, like the decisions.
- **Factory:** a small table above the portfolio, in its style but a little tighter, so the goals keep their room: **Today** (since midnight in London) and **7 days**, for **Lead time** (the median time from an issue being opened to it being closed as completed, of the issues closed in that window: `40 m`, `5 h`, `2.3 d`) and **Merged** (pull requests merged). Read every 15 minutes. A window with no closed issue has a faint dash for its lead time. The 7-day lead time is red when it is above its control limit. Stale (30 minutes without a good read) or sample figures are grey. Under the table, only when a stage of the factory is piling up, one quiet line in red: `Ready piling up · 14, usually 8`, where "usually" is that stage's mean; at most two stages, the one furthest over its limit first, stepping down to 18px to fit. The stages are never shown as numbers. The line takes no room when there is none: when it comes, the table rises by a line and the goals give it up.
- **Portfolio:** a small table of how the investments are doing, read across: **Today**, **Week** and **All time**, for the **Total** (larger) and then each account: **ISA**, **SIPP** (two people's SIPPs together) and **Company** (the company trading account). Each figure is signed, to one decimal place, and coloured by direction: muted green when up, muted clay when down, never the factory's strong red. The week runs from the close of the last trading day before this Monday to now, today's move included, so on a Monday it equals today; at the weekend it holds Friday's close. All time is the gain against the money put in. The day column is the last market close's: when that snapshot is not from today (London), its heading names its day instead, so on a Saturday it reads "Friday", and it says "Today" once that day's snapshot has arrived. The snapshot counts as fresh until the end of the next trading day after it (a weekday in London that is not an England and Wales bank holiday, at most four calendar days on), so Friday's close stays up all weekend and through Monday. Older than that, every figure is a dash and the bottom line says `Portfolio stale`. Only while no investments file has ever arrived does it show the sample, titled "Portfolio · sample" and dimmed. A figure the file does not have (an account with no history yet has no week) is a faint dash. Under the table, one quiet grey line names up to two holdings that moved 4% or more today, either way, biggest first: `Alphabet +5.6% · Nvidia −4.2%`. On a day with no such holding the line is empty (its room stays, so the table never moves), and it never shows for the sample or stale figures.

A number whose own data is sample or stale is dimmed to grey (never green or red).

**Right: your house and your photos,** as four equal tiles: the house top left, three photos in the others. Any cards have their own strip below the tiles (see below).

**The house** is a flat picture of the back of the house under the real sky, in its tile. It is drawn at the whole side's size and scaled down as one, sky, clouds and rain together, anchored to the foot of its tile. When the cards' strip makes the tile shorter, the top of the sky is cut first; if that would cut the roof, the house and garden shrink towards the foot of the lawn just enough to keep the chimney whole (at once as the tile starts to shrink, and back only once it has finished growing, so the picture is redrawn once each way).

- The sky follows the real sun: night, dawn, day and dusk, with the sun by day and the moon and stars on a clear night. Clouds drift very slowly; fine rain or snow falls when the weather says so, and fog veils the garden.
- The windows glow after dark while you are home.
- The solar panels on the side of the roof are brighter the more they generate.
- The blue car stands beside the house while it is on the Zappi charger.
- **One quiet line along the foot of the house** says how the house is now, in a quiet grey a little larger than the movers' line, over a soft shade that keeps it readable on the lawn by day and by night: `Solar 2.4 kW · Battery 4% · Car unplugged · Immersion off`.
  - **Solar:** what the panels generate now, `Solar 2.4 kW`, first on the line, only while it is 50 W or more.
  - **Battery:** its charge, `Battery 62%`, or `Battery 62%, charging` while it charges.
  - **Car:** `Car unplugged`, `Car plugged in`, `Car charging, +15 kWh` (the energy added since it was plugged in) or `Car full` (the Zappi says the charge is complete). Never a percentage: there is no sensor for the car's own charge.
  - **Hot water** (the Eddi immersion): `Hot water heating` (diverting or boosting), `Hot water ready` (the tank is at temperature), otherwise the energy put in today, `Hot water +2.1 kWh today`, or `Immersion off` when that is 0. The tank's temperature probes read 127 °C, the Eddi's "no probe" value, so they are never shown.
  - A part whose sensor is unavailable or unknown is left out. A line too long for the tile steps down from 26px to 24px; if it still does not fit, its parts drop their detail one at a time from the end (`Hot water +2.1 kWh`, `Car charging`, `Battery 62%`, `Solar`), and only then does it go to 20px. It fades with the portfolio in call mode and dims with the rest of the screen in the evening.

**Your photos** fill the other three tiles (with fewer photos, the tiles share the space; with none, the house has the whole right side), each changing to another of your Apple Photos Favourites with a 2-second cross-fade, one at a time and about every 50 seconds, so each stays about two and a half minutes. A photo about the tile's shape (a landscape one) fills it, losing a sliver at the edges. A portrait one (taller than it is wide) that does not fit its tile shares it with a second portrait from the set that is not already showing: the two stand side by side, filling the tile between them, each cut a little at the top and bottom and held about a third of the way down, where faces are; they fade in and out together, as one photo. Only when no second portrait is to hand, or for a much wider photo (a panorama), does it show whole over a blurred, darkened copy of itself, so no face is cut. Each photo's shape is read once it has loaded. A new set of 20 comes from your Mac each morning (see "Photos" below).

**A phone mirrored to "Garden Office TV"** (AirPlay screen mirroring) shows on the page: held sideways it fills the whole screen; held upright it fills the right-hand column of tiles (which holds only photos, the house being top left), so the clock and figures stay in view. UxPlay hands the picture to go2rtc, decoded and re-encoded on the GPU at the phone's own size with a full frame at least every 30 frames, and the page plays it over WebRTC. The sound plays from UxPlay as before. A YouTube cast plays the same way: UxPlay re-encodes its picture and sends it over UDP to a relay that publishes it to go2rtc, so Shorts sit upright in the right-hand column too.

**Only when unusual: cards in a strip of their own below the photos,** the full width of the tiles, so a card never covers a photo. At most three, most important first, each one line: what is unusual, then why it is there. With no cards the tiles fill the right side to the bottom; as the first card comes, they ease up (about half a second) to make room for the strip, and they ease back down once the last has faded. A new card rises a few pixels as it fades in (about 0.4 seconds, starting 0.3 seconds after the tiles begin to move; several arriving together follow each other by 80 ms), then stays still. A card that goes fades where it is, and the others glide into the space. A long name is cut short with an ellipsis; the rest of the card always shows. A card goes away by itself when its condition ends. When nothing is unusual, there are none. The cards, most important first:

- **Leave in 15 min · 10:42 train on time** (or `delayed 12 min`, or `cancelled`; without a train, who or what the meeting is), *Platform 2* (or *Starts 12:00* without a train): an in-person meeting's leave-by time is within 30 minutes. It stays until 10 minutes after the leave-by (`Leave now`). A thin amber line along the card's foot shortens towards the leave-by, stepping every 6 seconds. Under 10 minutes to go it ranks above every other card.
- **Meeting in 7 min · Sarah** (or the title), *Video call at 10:30* (or *Starts 10:30*): a meeting starts within 10 minutes (a video call, or any meeting with no journey to it). It goes at the start.
- **Ada waiting 35 min · Which venue for Thursday?**, *2 more waiting*: an agent or Claude session has been waiting for Chris for 20 minutes or more. One card: the longest waiter, and how many others.
- **Deploy failed · seeitdone**, *At 14:32* (or *Yesterday 18:05*): a CI or deploy run failed in the last 48 hours and has not since passed; the newest.
- **Parcel at the door**, *Seen at 14:32*, with a small still from the package camera: the doorbell's package camera saw a parcel. It shows for 2 hours. Home Assistant says when a parcel is seen but not when it has gone (UniFi Protect's package entity is an event with one type, `detected`), so the card cannot clear sooner. Like the doorbell, only a new event within 60 seconds of now counts, never one restored after a restart.
- **Talk tomorrow · AI for engineering leaders** (or *Talk today*, *Talk on Wednesday*), *Bring a way to record it*: a talk, workshop or podcast away from the office starts within 36 hours. Shown from 08:00 to 21:00 only.
- **Post taking off · Most AI pilots fail**, *2.4× usual*: a LinkedIn post from the last day has at least twice the usual engagement for its age. Ranked last.

- **Rain in 20 min** (or Heavy rain, or Rain due now), *Dry now*: it is dry and the hourly forecast has rain within the hour.
- **Car not plugged in**, *Nothing on the charger overnight*: from 22:00 to 06:00, while you are home and the Zappi says no car is on it.
- **Battery at 12%**, *Before the evening peak*: the home battery is below 20% between 15:00 and 19:00.
- **4 decisions over a week old**, *The oldest waiting 12 days*; or **9 decisions waiting**, *Usually 3*: a decision has waited more than 7 days, or more are open than twice the usual number (the median of the last 14 days).
- **Factory stuck · Goals migration fails on the live database**, *+2 more stuck*: an issue in the build factory is labelled `stuck`; the oldest one's title, and how many more (no second line when it is the only one). Not urgent: call mode hides it, and it dims in the evening.
- **Stuck 4 days · Garden Shed**, *Queued with no task done*: a project has been queued for work for more than 3 days with no task done in it since.

The first four and the talk and post cards come from the facts file Chris's Mac writes (below). Overall order, highest first: leave by (under 10 minutes), meeting soon, leave by, agent waiting, build failed, rain, parcel, car, battery, talk tomorrow, decisions, factory stuck, stuck project, post taking off. (The markets have no card: the portfolio table and its movers line show them.)

A card appears only from fresh, real data: never from sample data or data that has gone stale.

**The end of the day.** At 18:00 London on a weekday (`END_OF_DAY` in `lib/screen-mode.js`, the one place it is set), the goals turn away like a page and **Done today** (the tasks done today) turns in in their place, for 20 minutes. Then the whole screen dims to 40% over about 30 seconds, until 07:00 (a Friday's dim lasts until Saturday 07:00; weekend evenings stay bright). The doorbell takeover, and any card ranked above rain (leave by, meeting soon, agent waiting, build failed), stay at full brightness. The TV is never switched off.

**Call mode.** While a video meeting from the facts file is in progress, the screen goes calm: the photos, the goals (their titles name clients), the portfolio and the line on the house fade away, the clouds and rain move at half speed, and only cards ranked above rain stay. The clock and the decisions number stay. The doorbell still takes over. Everything comes back at the meeting's end.

**Decisions cleared.** When the decisions waiting go from some to none, the green number gives way to a calm grey 0 while a soft light blooms once around it and a small tick draws itself beside it; about two seconds later all is still. Never on start-up.

**Bottom left, one grey line, only when true:** `Sample data` (some of the screen is made up: no token yet, or no investments file yet), `Data stale` (See It Done or GitHub unreachable for five minutes; the last good data stays up, dimmed), `Portfolio stale` (the investments file is older than the next trading day, or cannot be read), `Calendar stale` (the facts file from the Mac is more than 10 minutes old, or cannot be read; its cards and call mode are off until it is fresh), `Home offline` (no connection to Home Assistant), `Feed offline` (the page lost the local feed).

### The house: what it can and cannot know

- **The car:** Home Assistant has no sensor for the car itself, only for the Zappi charger (`plug_status` and `status`). So the picture shows the charger's view: a car while one is plugged in, none when the plug says "EV Disconnected". A car that is home but not plugged in also shows as no car.
- **The battery's direction** comes from `instantaneous_battery_i_o`, read with Alpha ESS's own sign: positive watts while the battery powers the house, negative while it charges (the feed's `home.battery.flow`; the house's line says `charging` from it). Its `_inverted` twin is not used. This sign is from Alpha ESS's convention and has not been checked against the live sensors.
- **While Home Assistant is offline** (after Monday), the house keeps its last known values and the sky follows a sun worked out on chris-mini itself.
- **The local sun** (used whenever Home Assistant's `sun.sun` is not available): the sun's height is calculated from the date and time for 52°N 1°W, with the US Naval Observatory's approximate formulas; sunrise and sunset are when it crosses 0.833° below the horizon. It is within a few minutes of the published times.

## The house's own settings

The repository holds no household details. Three files on the Mac, outside the repository in `~/.config/factory-floor/` (or the folder `FACTORY_FLOOR_LOCAL` names), hold them. Each is optional; without it the made-up names in the code are used.

- `home.env`, for the box. `provision/apply.sh` takes it to chris-mini as `/etc/factory-floor/home.env` (root only) and the feed reads it at start. `provision/set-ha-token.sh` reads `HA_URL` from it.

  ```
  HA_URL=http://<home assistant>:8123
  HA_ALPHA_ESS=sensor.alpha_ess_energy_statistics_<serial>_<serial>
  HA_ZAPPI=sensor.zappi_myenergi_zappi_<serial>
  HA_EDDI=sensor.eddi_myenergi_eddi_<serial>
  HA_PERSON=person.<you>
  ```
- `portfolio.json`, for `portfolio/portfolio.py`: `{"accounts": [["Account name", "Row"], ...], "short_names": [["Holding name prefix", "Short"], ...]}`.
- `facts.json`, for `facts/facts.py`: `{"places": [["regex for a place near home", minutes to leave before], ...]}`.

## Demo mode: photographing the screen

For pictures to share, `ssh chris-mini factory-floor-demo` puts the screen in demo mode for 15 minutes (`factory-floor-demo 30` for 30, up to 120; `factory-floor-demo off` ends it at once). In demo mode everything on screen is made up: the decisions, the factory's figures, the goals, the portfolio and its movers, the office's temperatures and the line on the house. The house is a generic detached one, not yours, and the photos are stock landscapes (`provision/files/demo-photos/`, free-to-use photos from Unsplash). Nothing live reaches the page while it is on: no Home Assistant, See It Done, GitHub, calendar or cards, no photos of yours, no door camera or parcel still (the feed refuses those pictures too). A phone mirroring or casting to the TV (a YouTube Short, say) still shows, in its usual place. The doorbell does not take over during it. The screen is at full brightness, with no marks in the corner. It ends by itself at the time given, or when the feed restarts, and the live screen comes back within 5 seconds.

## Testing the doorbell takeover and the sky

On chris-mini, `factory-floor-test` fakes the front door without Home Assistant:

```
ssh chris-mini factory-floor-test person-on    # "SOMEONE AT THE DOOR"
ssh chris-mini factory-floor-test person-off   # stays 30 more seconds, then fades back
ssh chris-mini factory-floor-test ring         # "DOORBELL" for 30 seconds
ssh chris-mini factory-floor-test clear        # end any takeover now
```

It also steps the sample house through times of day and weather, while the sample is showing (before the Home Assistant token is installed):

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
ssh chris-mini factory-floor-test exception leave on       # leave meeting agent build rain parcel car
ssh chris-mini factory-floor-test exception car off        #   battery talk decisions factory stuck post
ssh chris-mini factory-floor-test exception clear          # take every test card down
```

The leave and meeting cards count down from when you raise them, as real ones would. The parcel card shows a still from the real package camera (a drawing of a box while Home Assistant is not connected).

And it steps the screen's modes:

```
ssh chris-mini factory-floor-test call on                  # call mode; off, or auto (from the calendar)
ssh chris-mini factory-floor-test evening done             # "Done today"; dim, off, or auto (the clock)
ssh chris-mini factory-floor-test decisions 3              # then "decisions 0" shows the cleared moment
ssh chris-mini factory-floor-test decisions auto           # the real count again
```

They post to the feed's local-only test endpoints, `POST http://127.0.0.1:4180/test/door`, `/test/home`, `/test/exceptions` and `/test/screen`. A scene, test card or step stays until you change it, reset it, set it back to `auto` or the feed restarts.

## Photos

`photos/sync-favourites.sh` runs on your Mac every day at 04:10 (and once when it is installed). It picks 20 photos (not videos) from your Apple Photos **Favourites**: first up to 10 taken on today's date, give or take 3 days, in past years ("on this day"), then random favourites to make up 20. It asks Photos itself to export them (an AppleScript), so Photos downloads any that are only in iCloud and the only permission macOS asks for is to control Photos. ImageMagick (`magick`) turns each into an upright JPEG no larger than 1920×1080 and strips all metadata, location included; a copy that still has any EXIF is dropped. (`sips` keeps the GPS tags, so it is not used.) Then rsync replaces the set in `/var/lib/factory-floor/photos/` on chris-mini. The copies are made in a temporary folder that is deleted at the end. Each run writes one line to `~/Library/Logs/factory-floor-photos.log`.

The picker is tested without Photos: `cd photos && python3 -m unittest test_pick`.

Install or update it with `provision/mac/install-photos-agent.sh` (a user LaunchAgent, `com.cp.factory-floor-photos`; rerunning changes nothing). To test the convert-and-send half without Photos: `photos/sync-favourites.sh --from <folder of images>`.

**macOS asks once whether the script may control Photos.** The first run after install shows that prompt on this Mac: allow it. It covers only controlling Photos, not the rest of the disk. If a run logs `failed: cannot export from Photos`, check **System Settings → Privacy & Security → Automation** and turn Photos on for the entry listed there, then run `launchctl kickstart gui/$(id -u)/com.cp.factory-floor-photos`.

## The portfolio

`portfolio/portfolio.py` runs on your Mac every 30 minutes (a user LaunchAgent, `co.chrismdp.factory-floor-portfolio`, installed with `portfolio/install-portfolio-agent.sh`). It reads Today's investments snapshot and its history on the VPS over `ssh vps` and writes `/var/lib/factory-floor/investments.json` on chris-mini whole. The file holds percentages only, never money, units, prices or values: for the total and each account the day move (`day_change_pct`), the week so far (`week_change_pct`) and the gain against money put in (`all_time_pct`); each holding's day move by short name (`movers`, biggest first; the screen shows those of 4% or more); and one headline. Each run writes one line to `~/Library/Logs/factory-floor-portfolio.log`, with the total's day and week moves only.

The week is worked out from each account's daily time-weighted index (which ignores money paid in): the index at the last close before today, over the index at the close of the last trading day before this Monday, with today's live day move chained on. So the week and today always agree, a Monday's week is its day, and Friday's last snapshot (the investments feed runs on weekdays only) holds the week all weekend. An account opened this week counts from its first day. The total's week is the accounts' weeks weighted by their values at the start of the week.

The two SIPPs are one row, **SIPP**, worked out on the Mac from the two accounts' values (`combine` in `portfolio.py`); only the resulting percentages leave it. Today weights each by its value at the previous close (its value over one plus its day move); the week weights each by its value at the start of the week, as the total's week does; all time is the two values together against the money put into both (each one's value over one plus its gain). Any other account keeps its own row. Tests: `cd portfolio && python3 -m unittest test_portfolio`.

## The facts file

`facts/facts.py` runs on your Mac every 2 minutes (and once when it is installed) and writes `/var/lib/factory-floor/facts.json` on chris-mini whole (written to a temporary file, then renamed), root-owned, mode 644. The TV's cards for meetings, talks, waiting agents, failed builds and hot posts read it. Each run writes one line of counts to `~/Library/Logs/factory-floor-facts.log`, never a title or a name. Everything it reads, it only reads.

- **meetings** (now to the end of tomorrow, at most 5) and **talks_away** (next 36 hours): your calendar, read on the VPS by `facts/vps_read.py` (sent over `ssh vps`) with `gog --readonly calendar events --all --max=1000 --json`. Each event is judged by the vault's own rules in `~/vault/scripts/format_calendar.py` (declined, Ideal Week, someone else's calendar such as Family, all day, a meeting with someone else), so a solo block is never a meeting. Reclaim's copies ("created by Reclaim") and cancelled events are left out, and an invitation on two calendars counts once. `kind` is `in_person` when the event has a real place (even if Google added a Meet link), `video` for a Meet, Zoom or Teams link, otherwise `other`. A talk is an event with talk, keynote, workshop, webinar, training, podcast or conference in its title or description and a real place that is not "Home" or "Office".
- **leave_by** (in-person only) is a fixed time per place: 2 hours before a meeting in London, the minutes set for each place near home in the Mac's `~/.config/factory-floor/facts.json` (see "The house's own settings"), none for anywhere else. **train** is always null: live trains need a National Rail (Darwin) or Realtime Trains key, and there is none on the Mac or the VPS.
- **agents_waiting**: Claude Code sessions, on the VPS and on this Mac, whose own registry (`~/.claude/sessions/<pid>.json`, live processes only) has said `waiting` (a permission prompt or a question for you) for 20 minutes or more. The Telegram agents and project sessions run non-interactively and never wait for you; their questions reach you as decisions.
- **builds_failed**: GitHub Actions through `gh`, on your own repos pushed in the last three days: for each CI or deploy workflow (runs started by a push, by hand, or by GitHub Pages; not schedules, Dependabot or the factory's build and fix workflows) its latest finished run on the default branch, when that failed within 48 hours. review-board has no workflows (it deploys with `deploy.sh` on the VPS, which leaves no record), so it never shows here.
- **posts_hot**: your LinkedIn posts from the last 24 hours with at least twice your usual engagement for a post of that age, from Zernio. `facts/zernio_read.py` runs on the VPS over `ssh vps` (the key, `ZERNIO_API_KEY`, stays there) and only reads: your LinkedIn posts of the last 60 days with their engagement now (Zernio refreshes a young post's numbers about every 90 minutes), and Zernio's content-decay figures for them. Your usual for a post of a given age is the median engagement of your posts published 2 to 60 days ago, times the share of its final engagement a post of yours has reached by that age (0-6h, 6-12h or 12-24h). Zernio is asked at most every 15 minutes, failures included; the answer is cached in `~/Library/Caches/factory-floor/posts.json`, and only the first words of each post leave the VPS.

If the calendar cannot be read, nothing is written and the TV marks the calendar stale after 10 minutes. If GitHub cannot be reached, the file is written with no builds and the log says `builds unknown`. If Zernio fails or takes over 30 seconds, the file is written with no hot posts, the log says `posts unknown`, and Zernio is asked again 15 minutes later.

Install or update it with `facts/install-facts-agent.sh` (a user LaunchAgent, `co.chrismdp.factory-floor-facts`, running copies of the scripts in `~/.local/share/factory-floor/facts`; rerunning changes nothing). Tests: `cd facts && python3 -m unittest test_facts`.

## The build factory

The feed reads See It Done's build factory straight from GitHub (`chrismdp/seeitdone`), read-only, with the token `provision/set-github-token.sh` installs (`lib/factory.js`, tested against a fake GitHub in `test/factory.test.js`). On its 60-second poll, each figure but In review is one issue search, `GET /search/issues?q=<query> repo:chrismdp/seeitdone&per_page=1`, of which only `total_count` is read:

- **Needs me:** `is:issue is:open assignee:chrismdp` and `is:pr is:open assignee:chrismdp` (GitHub's search insists on one or the other), the two counts added. The factory assigns Chris on every ask and takes him off when he answers. Mentions are never counted: they never clear.
- **Stuck:** `is:issue is:open label:stuck`, oldest first (`&sort=created&order=asc`), with the first issue's title as the stuck card's reason.
- The five stages an issue moves through, never drawn as numbers, only sampled for their limits and the warning line:
  - **New:** `is:issue is:open -label:build -label:later -label:stuck comments:0`.
  - **Refining:** `is:issue is:open -label:build -label:later -label:stuck comments:>0`.
  - **Ready:** `is:issue is:open label:build -label:working`.
  - **Building:** `is:issue is:open label:working`.
  - **In review:** open pull requests on a `build/` branch, being reviewed or fixed. Search cannot match a branch prefix, so this one lists the open pull requests (`GET /repos/chrismdp/seeitdone/pulls?state=open&per_page=100`) and counts those whose branch starts `build/`.

The eight requests run together, with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: factory-floor` and the token. When any fails (an HTTP error, a rate limit, no network), the last good figures stay up, stale after five minutes, and the failure is logged once per outage (`github: ...`), with `github: reachable again` when it recovers. Without a token the figures are a sample and the screen says "Sample data".

Every 15 minutes, the flow: `is:issue is:closed reason:completed closed:>=<date>` and `is:pr is:merged merged:>=<date>`, read in full, a page of 100 at a time, from the earlier of London's midnight and seven days ago; each item is then placed in today or the last 7 x 24 hours by its own timestamps. A failed read is tried again 15 minutes later (`github flow: ...`); the last good figures stay up, stale after 30 minutes. Seven searches a minute and two every 15 minutes is well inside GitHub's 30 a minute.

### The control limits

A figure turns red when it is out of the ordinary by Shewhart's rule, as Deming taught it: above its upper control limit, the mean plus three standard deviations of its own recent counts. Once an hour, after a good poll of live figures (never stale or sample ones), the feed samples the five stages, Needs me and the 7-day lead time (when the flow is fresh), and keeps 14 days of samples in `factory-history.json` in its state directory, written on each new sample and read back when the feed starts, so a restart keeps them. Each figure's limit is the mean plus three population standard deviations of its samples in the last 14 days. There is no limit, and so no red, until there are at least 24 samples, a day's worth. A figure is over when its live count is strictly above its limit; when every sample is the same, any count above that value is over. A file written before the five stages (its samples have `readyToBuild`) keeps only Ready, Building and In review, whose searches are unchanged; its Needs me and Refining counted something else, so they start again rather than give a wrong limit. A file that cannot be read starts afresh. The rule is in `lib/factory.js` (`recordFactorySample`, `migrateFactoryHistory`, `factoryLimits`, `factoryOver`, `factoryWarning`), tested in `test/factory.test.js` and `test/server-factory.test.js`.

## How it fits together

- `factory-floor-feed.service` (Node, `/opt/factory-floor/feed/server.js`) listens on `127.0.0.1:4180` only. It serves the screen's page, pushes state to it with server-sent events, holds the Home Assistant, See It Done and GitHub tokens (systemd reads `/etc/factory-floor/*.env` as root), runs the takeover state machine, links the door decoder to Home Assistant's camera and the page to the decoder during a takeover (logging the video codec Home Assistant chose, or its error, and the page's own notes on the camera), proxies HA's MJPEG stream, and polls See It Done and the build factory on GitHub every 60 seconds (its flow every 15 minutes). It subscribes to the door entities and the house entities in `lib/home.js` (sun, weather, Alpha ESS solar and battery, Zappi, Eddi, your presence, the office's temperature and humidity sensor and its heater) and sends the page only a few rounded fields from them. It runs as a throwaway system user and only reads from Home Assistant: the one service it calls, `weather.get_forecasts` (every 15 minutes, for the rain card), returns the forecast and changes nothing. On SIGTERM it closes every connection and exits at once.
- Its state directory, `/var/lib/factory-floor/` (root-only to everyone else), holds `facts.json` (written whole every 2 minutes by the collector on Chris's Mac: his next meetings with any journey and train, talks away, agents waiting for him, failed builds and posts taking off; fresh for 10 minutes after its `generated_at`; no file means none of its cards and no mark), `slots.json` (each project's spot), `decisions.json` (an hourly count of open decisions, 14 days), `factory-history.json` (an hourly sample of the live factory figures, 14 days, for their control limits), `investments.json` (written by `portfolio/portfolio.py` on the Mac every 30 minutes: today, the week and all time, and the holdings' day moves, percentages only; used until the end of the next trading day after its `fetched_at`, then shown as stale; the sample only while there is no file) and `photos/` (the screen's JPEGs, from the Mac).
- The exception rules are pure functions in `lib/exceptions.js` (one per card, each with a stable id and a rank), tested in `test/exceptions.test.js`.
- The page (`/opt/factory-floor/web/`) is laid out at 1920×1080 in `index.html` (all the styles) and wired to the feed in `app.js`. `house.js` builds the house and the sky as SVG, redrawn only when what they show changes (time of day, weather, panels, car, presence). `weather.js` moves the clouds and the rain or snow with CSS transforms from a slow timer (two steps a second for clouds, eight while rain or snow falls, none on a clear day); there is no per-frame loop. The typeface is Inter (`inter-var.woff2`, SIL Open Font License, in `inter-LICENSE.txt`), served by the feed, so the page fetches nothing from anywhere else.
- `camera.js`, while the takeover is hidden, keeps one still every 4 seconds coming from Home Assistant's MJPEG stream (`/camera.mjpeg?interval=4`, passed to `camera_proxy_stream`; about an eighth of the full stream's 700 KB a second), with its element hidden (`display: none`) so nothing is painted or composited. The feed counts the frames of every camera stream it relays (`lib/mjpeg-frames.js`) and tells the page whether each is still sending (`camera.stillFresh`, `camera.liveFresh`: a frame in the last 6 seconds), because an image on a stream that has stopped keeps its last picture. The page reopens a standby stream that has gone quiet. The takeover shows that still (under 4 seconds old) at once and fades in over 220 ms, with "Waiting for camera" over it if its stream has stopped; it fades out over 600 ms. At the same moment it opens two live streams in front of the still: Home Assistant's full-rate MJPEG stream (about 2 frames a second), and the smooth door video (below), which fades in over 300 ms from its first frame, so the picture never goes through black, and then closes the MJPEG stream. If the door video fails, shows no picture within 12 seconds, or stops for 3 seconds, the MJPEG stream opens again over it and, 2.5 seconds later (once go2rtc has stopped the old ffmpeg), the page asks for the door video afresh: go2rtc starts a new ffmpeg, which waits for the camera's next keyframe, and the video fades in again. Only when two reconnects in a row fail does the MJPEG stream stay for the rest of the takeover; a video that then runs for 10 seconds resets the count. The page logs each failure and why (`camera: door video failed (...); ... reconnecting (1 of 2)`). Hiding closes both.
- **The door video.** The front-door camera (and the garden one) send H.265, which UniFi Protect calls Enhanced Encoding. Chromium on chris-mini cannot decode H.265 by any route, and the Mac mini's Haswell graphics has no H.265 decoder (`vainfo`: H.264 decode and encode, JPEG decode, nothing for H.265), so Home Assistant cannot send it to the screen's browser over WebRTC (it answers `codecs not matched`). So chris-mini decodes it in software, only during a takeover:
  - `factory-floor-door.service` runs go2rtc (the official release, version and checksum pinned in `remote/setup.sh`) with `/opt/factory-floor/door/go2rtc.yaml`, as a throwaway user, on 127.0.0.1 only (API `:1984`, limited to `/api/webrtc`; RTSP `:8554`; WebRTC UDP `:8555`). Between takeovers it runs nothing and uses no CPU.
  - When the page asks for the door video (`POST /api/door/offer` on the feed, which passes the offer to go2rtc), go2rtc starts ffmpeg, which asks go2rtc for the camera; go2rtc asks the feed (`POST /api/door/whep`), and the feed asks Home Assistant (`camera/webrtc/offer`, H.265 only, no audio). Home Assistant's go2rtc sends the camera's H.265 over WebRTC across the home network. ffmpeg decodes it in software and encodes H.264 on the GPU (VA-API) at 1152x864, the size the TV shows it; go2rtc sends that to the page over WebRTC on 127.0.0.1.
  - The feed allows both requests only while the takeover shows and for 3 seconds after (`lib/door-video.js`), and then ends Home Assistant's camera session. The page closes the video when the takeover fades out, and go2rtc stops ffmpeg about 1.2 seconds after the takeover ends. Neither the token nor any stream address reaches the page.
  - Measured on 28 November 2026: smooth video 1.6 to 1.7 seconds after the event (the camera sends a keyframe every 5 seconds; Protect starts the stream at its last one); 20 frames a second with none dropped; 0.2 to 0.35 seconds behind the camera's on-screen clock; about 85% of one core while decoding (ffmpeg 46%, Chromium 29%, go2rtc 10%); the idle screen about 12% of one core, with no decoder running.
  - The feed's log has one line for Home Assistant's answer (`door: Home Assistant answered (video H265)`), and the page adds the first frame and the frame rate (`camera: door video: first frame after 1626 ms over udp 127.0.0.1:8555`, `camera: door video: 20.2 fps over 5.0 s, 0 dropped, 6 ms in the jitter buffer, 1152x864`). The rules for the offer and Home Assistant's answer are in `lib/door-whep.js`: one video codec per offer (H.265, then H.264 if Home Assistant says the codecs do not match, so the camera works with Enhanced Encoding off too), and only Home Assistant's home-network TCP address in the answer (with all its addresses the connection took over a second instead of 0.2). Not its UDP address: each keyframe comes as one burst of about 200 packets, the end of the burst was lost between Home Assistant and chris-mini (1 December 2026), and Home Assistant's go2rtc ignores the NACKs that ask for it again, so every frame up to the next keyframe decoded broken (a frozen picture with a flat patch in the bottom right). TCP resends what is lost.
- `factory-floor-raise.service` (`raise.js`, as the kiosk user) keeps Chromium above any UxPlay window during a takeover, through cage's wlr-foreign-toplevel protocol. Mirroring and casts have no window now: the page plays them.
- The kiosk opens `boot.html` (a clock) and switches to the screen's page as soon as the feed answers.
- **The watchdog.** The page posts a heartbeat to the feed every 15 seconds (`POST /api/heartbeat`). `factory-floor-watchdog.service` (root, a small loop in `/usr/local/bin/factory-floor-watchdog`) asks the feed every 5 seconds (`POST /api/watchdog`) and restarts `kiosk.service` when the feed says so: after the page has loaded once, 60 seconds without a heartbeat (a crashed or frozen page). A feed that restarts while the page is already dead never hears a heartbeat, so 120 seconds with no heartbeat at all since the feed started, while `kiosk.service` is running (the watchdog says so with each question), counts as a dead page too. If the heartbeats do not come back, it waits 2, 5 and 15 minutes, then an hour, before each next restart; ten minutes of heartbeats after a restart put it back to 60 seconds. It never restarts during a doorbell takeover. The timing is in `lib/watchdog.js`, tested in `test/watchdog.test.js`; each restart is logged by the feed (`watchdog: ...`).

### The state the page gets

`GET /events` (server-sent events, event `state`) and `GET /api/state` send the same object. A page needs only these fields:

| Field | What it is |
|---|---|
| `takeover` | `{active, reason}`: `reason` is `person` or `doorbell`. Show the camera at once while `active`. |
| `world.ready`, `world.source`, `world.stale` | See It Done data has arrived; `live` or `sample`; true after five minutes without a good poll. |
| `world.decisionsWaiting` | Open decisions (snoozed ones left out). |
| `world.tasksDoneToday` | Tasks done today, London time. |
| `world.projects` | Up to nine: `{id, name, busy, slot}`. Busy ones first, then the most recently active. Never a count of the rest. |
| `exceptions` | The cards, ranked, at most three: `[{id, rank, text, why, urgent}]`. `text` says what is unusual and `why` why it is there (or `null`), both in sentence case. `id` is `leave`, `meeting`, `agent`, `build`, `rain`, `parcel`, `car`, `battery`, `talk`, `decisions`, `factory`, `stuck` or `post`; rank 1 is the most important. `urgent` is true for a card ranked above rain (it stays bright in the evening dim and shows in call mode). The parcel card adds `image` (its still, `/parcel?at=...`, or `null` until it comes); the leave card adds `leaveAt` (the leave-by, in milliseconds, for its countdown line). Empty when nothing is unusual. |
| `facts` | `{source}`: the Mac's facts file is `live`, `stale` (show `Calendar stale`) or `none` (no file yet). |
| `screen` | `{call, evening, doneToday}`: a video call is in progress; the end of the day is `done` (show the count), `dim` or `null`; the tasks done today (or `null`). |
| `markets` | `{source, label, dayLabel, total, accounts, movers}` or `null`. `total` is `{week, day, allTime}`, and `accounts` is `[{name, week, day, allTime}]` in the screen's order (`ISA`, `SIPP`, `Company`); each figure is a signed percentage to one decimal place, or `null`. `label` is the table's title, `Portfolio` (`Portfolio · sample` for the sample); `dayLabel` heads the day column: `Today`, or the snapshot's day (`Friday`) when it was not fetched today, London time. `source` is `live` (the investments file, fresh), `stale` (the file is old or unreadable: every figure `null`, no accounts) or `sample` (no file yet). `movers` is `[{name, day}]`, up to two holdings whose day move is 4% or more either way, biggest first; empty on a quiet day, and always for `stale` and `sample`. |
| `goals` | `{source, stale, ready, today, week, month, quarter, year}`: Chris's open goals (`GET /api/goals?show=mine` on See It Done, on the same 60-second poll; the sample before there is a token). `today` is `[{title, overdue}]`, the missed goals first (`overdue` true), then today's; `week`, `month`, `quarter` and `year` are titles; each in See It Done's order, later goals left out. `source` is `live` or `sample`; when a poll fails the last good goals stay, `stale` after five minutes without a good one (the failure is logged once). Before the first good poll, `ready` is false and there are no lists. |
| `factory` | `{source, stale, ready, needsMe, stuck, stuckReason, queues, over, warning, flow}`: the See It Done build factory on GitHub (see "The build factory"). `needsMe` is what waits on Chris; `stuckReason` is the oldest stuck issue's title, or `null` when none is stuck. `queues` is `{new, refining, ready, building, inReview}`, the five stages' counts. `over` is `{new, refining, ready, building, inReview, needsMe, leadTime}`, each true when that live figure is above its control limit (see "The control limits"); false for stale or sample figures and before there are 24 samples. `warning` is the line under the flow table, `""` when no stage is over. `flow` is `{stale, ready, today, week}`, each window `{leadTime, merged}`, the lead time already in the screen's words (`"5 h"`, or `null` when no issue closed). `source` is `live` or `sample` (no GitHub token); when a poll fails the last good figures stay, `stale` after five minutes without a good one. Before the first good poll, `ready` is false and there are no figures. |
| `photos` | Chris's photos as URLs on the feed, e.g. `/photos/<id>.jpg`. Empty when there are none. |
| `home` | The house: `sky {elevation, phase, dark}`, `weather`, `solar.level`, `battery {soc, flow}`, `car {state, sessionKwh, full}`, `water {state, todayKwh}` (the Eddi: `heating`, `hot` or `idle`), `chrisHome`, `source`, and `stats`, the house's line: `[{text, short}]` for the solar panels (while they make 50 W or more), the battery, the car and the hot water, each left out when its sensor is unknown (`short` is the part without its detail); and `office {temperature, humidity, heater}`: the garden office's temperature (one decimal) and humidity (whole %), and `heater {setting, on, heating}` (what it is set to, one decimal; `on` is false when it is off; `heating` is true while it is on and its own thermometer reads below its setting), each null when unknown. |
| `ha` | `{connected, reason}`: Home Assistant. |
| `camera` | `{ready, stillFresh, liveFresh}`: Home Assistant is there to stream from; the standby still and the full-rate stream have each sent a frame in the last 6 seconds. |

A mark for sample data belongs on screen whenever any `source` above is `sample`.

## Provisioning

`provision/apply.sh` sets up chris-mini from this Mac: kiosk (cage and Chromium), the feed, raise and watchdog services, the world page, the door video decoder (go2rtc from its official release, checked against its pinned SHA-256; ffmpeg; libva-utils for `vainfo`), UxPlay AirPlay receiver named "Garden Office TV" (1.74, built on the box from a pinned upstream commit by `provision/files/uxplay/PKGBUILD`; screen mirroring, and with `-hls` video cast from the YouTube app, H.264 up to 720p), Avahi, grim and rsync (for the photos). Rerunning it on a finished box changes nothing. Capture the live display with:

```
ssh chris-mini 'XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 grim -' > screen.png
```
