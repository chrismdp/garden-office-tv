# Garden Office TV

[![The Garden Office TV in demo mode, with a phone casting a video to its right-hand column](docs/demo.gif)](docs/demo.mp4)

*The TV in demo mode: every figure, goal and photo on it is made up. [Watch the video](docs/demo.mp4).*

A TV on the wall of a garden office that shows the few things worth a glance, and stays quiet the rest of the time. It runs on an old Mac mini with a minimal Linux install, set up entirely by the scripts in this repository.

## What it shows

- **On the left:** the time and date, the office's temperature and heater, your goals, the build factory's pace, how much of your Claude and Codex usage limits is used, and how the investments are doing this week, this month and over all time.
- **On the right:** a drawing of the house under the real sky (rain, sun, night, the solar panels, the car on its charger), and three of your favourite photos, which change slowly through the day.
- **Only when something needs you:** a card below the photos, such as "Leave in 15 min" for a meeting, "Rain in 20 min", or "Parcel at the door". Most of the time there are none.
- **When someone comes to the door:** the front-door camera fills the right-hand side at once, and goes away 30 seconds after they leave.
- **On your phone:** the same figures, goals, cards and house in one column, over Tailscale only, without the photos or the cameras, and a button that switches the heater between 19° and 12°.
- **Music and phones:** the TV is an AirPlay screen and a Spotify speaker called "Garden Office TV". A phone held upright shows in the right-hand column; held sideways, it fills the screen. While Spotify plays, the bottom-right photo becomes the album cover.

In the evening the screen dims, and from 8pm to 7am it shows only a dim clock that drifts slowly, so the TV can stay on all night; ask the voice assistant and the full screen comes back for three hours. During a video call it hides anything private.

## What it is made of

- A small web page, shown full screen in Chromium.
- A Node service on the same box that reads Home Assistant, See It Done and GitHub, and tells the page what to show. It only ever reads, except the heater button on the phone.
- A few scripts on a Mac that send over the photos, the calendar and the investment figures.

Nothing personal is kept in this repository. Your own addresses and names live in a settings folder on your Mac.

## Getting started

[Getting started](docs/getting-started.md) covers setting up the box, connecting your services, and testing the doorbell and the cards. [How it works](docs/reference.md) explains each part of the screen in detail.

## Licence

See [LICENSE](LICENSE) and [CREDITS.md](CREDITS.md) for the photos and the typeface.
