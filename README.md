# karaokefun

Party karaoke with a TV, everyone's phones, and YouTube's karaoke videos. Live at
**https://karaokefun.app** (or run it yourself, below).

## The screens

| Screen | Address | Runs on | What it does |
|---|---|---|---|
| **Main TV** | `/host` | The computer plugged into the TV with the speakers | Plays the songs with sound, shows who's singing and who's next, and puts the join QR code on screen. Plays background music between songs. |
| **Audience screen** | `/a/CODE` | Any extra screen (a second TV, a projector, a laptop facing the crowd) | Shows the same video in sync, muted by default, with a scrolling ticker of who's singing now and the next three singers. Has a sound button if this screen is the only one with speakers. |
| **Phone** | `/r/CODE` (from the QR code) | Each guest's phone | Search or paste a YouTube link, preview a video on the phone, queue songs, see the queue and your place in it, pause or skip. |
| **Host phone** | the *host* QR code | The host's phone | Everything a phone does, plus a **Host** tab for running the party (below). |
| **Host console** | `/console/CODE` (press **C** on the TV page, or use the button on the casting screen) | The host's laptop | The host tools in a laptop layout: now playing with controls, the queue with drag-to-reorder, adding songs for anyone, swapping versions, TV settings, singers, join QR. Keyboard shortcuts (**?**). Needs the host key, which the TV page on the same computer already has. |
| **Google TV (Cast)** | `/cast` | A Google TV or Chromecast, started from a Cast button | The main TV screen, running on the TV itself. It starts on its own and gets the party from the device that cast it. |
| **Landing page** | `/` | Anywhere | Links to start a TV, join a party by code, or open an audience screen. Installed phone apps open here. |

The **H** key on the main TV shows the host QR code and the audience screen's address and QR code.

## Setups

- **Hosting from a phone (no computer).** On the phone, open the home page and tap **Host from this phone**. That
  starts a party with this phone as the host and opens **Connect a TV**, which offers three ways to get the singer
  screen up: **Chromecast** (the app's own Cast, Chrome on Android only; iPhone can't cast web pages), **a cable from
  the phone** (USB-C to HDMI; the TV mirrors the phone, so **Use this phone as the singer screen** opens `/cast` on the
  phone itself, full screen and sideways, kept awake, with a tap bar for pause, skip and back to the host view), or
  **a smart TV's browser or a laptop by the TV** (open `/tv` there, which shows a 6-digit screen code; typing it on the
  phone sends the party to that screen). Until a screen connects, the host phone shows a "No TV connected yet" banner,
  and songs wait. The TV page opened on a phone offers the host view instead.

- **One TV and phones (the usual party).** Open `/host` on the computer driving the TV, click
  **Start the party**, and press **F** for fullscreen. Guests scan the QR code. You scan the host QR code (press **H**)
  to run things from your phone.
- **Two screens.** Do the above, then open the audience link (under **H**) on the second screen. Leave it muted so it
  doesn't echo the main TV. Put each screen in its **own window** and keep both in front, because browsers can pause
  video in background tabs. If the main TV isn't playing, the audience screen says it's waiting for it.
- **Guests without phones.** The host adds songs for them from the host phone (**Adding for → Someone new…**). They
  take turns in the rotation like everyone else.
- **Changing the party code.** Press **H** on the TV, then type a 4-letter code or pick **New random code**. Phones on
  the old code stay there until they scan the new QR code. The TV remembers its earlier codes, so you can switch back.
- **Google TV or Chromecast.** Use the app's own **Cast** button (on the TV page's start screen in Chrome, or the host
  phone's **Host** tab in Chrome on Android), not Chrome's "Cast tab". The Google TV then runs the TV screen itself, so
  video and sound play smoothly. The computer that cast it shows "Playing on …" and stays quiet. See
  [Google Cast](#google-cast) below.
- **Cast from the console, and a second cast screen.** The host console has its own Cast button (it tells the TV tab to
  go quiet), plus a Stop casting button that works whichever tab started the cast. The audience screen (`/a/CODE`) also
  has a Cast icon in its corner: the receiver then shows the audience view, so a second Cast device can be the crowd
  screen while the first is the singer's TV. Pick a different device for each. Reloading the audience tab drops its
  control of that cast (cast again, or stop it from Chrome's cast menu).
- **A TV plugged into the laptop (HDMI).** When Chrome sees a second screen, the TV page's start screen offers **Use the
  connected TV as the screen**. Chrome asks once to allow "window management", then opens the TV screen on the
  second display (the same page a Chromecast runs). Click that screen once to start it (sound needs a click). The laptop
  tab becomes the controls, like when casting, and the console's Stop button closes it. Chrome or Edge only.
- **Screens panel in the console (mission control).** It lists the **singer screen** and the **audience screen** with
  what each is showing on, and a button to connect or disconnect each. The singer screen can go to a Chromecast (the
  Cast icon) or a display plugged into the laptop. The audience screen goes to a second Chromecast through a small
  helper window the console opens (a browser tab can only hold one cast), which you keep open while it casts, or to a
  connected display (**Use connected display** on that row). With no singer screen connected, the console and phones
  show the first song as "Up first" and nothing plays until one connects. The join card has **Show host phone QR**
  for pairing the host's phone from the console.
- **Kept rooms.** A host can "Keep this room" (TV panel `H`, or the console's join card) so its 4-letter code, QR
  code and settings stay for future parties. After 12 idle hours the party is cleared and the room *rests*: guests
  who scan the QR see "This party hasn't started yet" and join when the host starts it. The room lapses after 90
  unused days. Limits: 3 per network address, 300 overall. Ownership is just the host key, so the panel offers
  "Copy my host link" (email recovery or sign-in is planned for a paid tier). "New QR code" rotates the join token.
- **Favorites.** The host (phone and console) can ☆ a track from results, the queue, now playing or history, and
  re-add it later from the Favorites list. Favorites are private to the host, stored on the room (max 200), shared by
  the host phone and the console, and kept between parties in a kept room. They never affect search ranking.
- **Rating search results.** Hosts (host phone and console) see 👍/👎 on each search result. Votes from all hosts are
  pooled in `data/ratings.json` (one vote per host per video, stored as hashes), and search re-orders results by
  score: liked versions first, disliked ones last, unrated ones in YouTube's order.
- **One host, two views.** The host key works for both the phone view and the laptop console. The phone view offers
  a link to the console on wide screens, and the console has a Phone view link and a Copy console link button.
- **How it works.** A "How it works for hosts" panel on the home page walks through setups, cables and audio, joining
  and the console, with animated steps (`public/explainer.js`).
- **Slow connections.** The TV loads the next song in a hidden second player once the current one is fully buffered, so
  switching singers doesn't wait on a download.
- **Trying it on one laptop.** Open `/host` in one window and click **Start the party**. Open the join link in a
  phone-sized second window (or on your real phone) to queue songs. Only the `/host` window plays sound unless you turn
  sound on in an audience window.

## What people can do

**Everyone with a phone**
- Join by scanning the QR code and picking a name. No account or app needed, though phones can install it to the home screen.
- Search YouTube (optionally karaoke versions only) or paste a YouTube link.
- Preview a video on their own phone before adding it, to check it's the right version.
- Queue as many songs as they like. **Fair rotation** still gives everyone one song per round, and people who join
  mid-round go to the back of that round.
- See the queue, their place in it, roughly how long until they sing ("in about 12 min"), and a heads-up when they're next.
  The estimate adds up what's left of the current song and the songs ahead, plus a short changeover per singer; songs
  with no known length (pasted links) count as 4 minutes.
- Open **Tonight's recap** (Queue tab): who sang what, songs per singer as a bar chart, top joke score, and a
  **Copy recap** button for the group chat.
- Swap their own queued song for a better version, or remove it.
- Pause, resume, restart or skip the song they're singing. (Other people's songs are the host's to control.)

**The host (host phone)**
- Reorder the queue (up, down, play next) and remove or swap anyone's song. Reordering switches to a custom order where
  new songs go to the end, until you switch back to fair rotation.
- Add songs for anyone, including guests without a phone.
- See how many songs each singer has sung and has queued, to keep the mix fair.
- Show or hide the main TV's queue sidebar (for example, a clean full-screen video on the real TV).
- Turn the between-song music on or off. By default the TV plays **recorded music** (six tracks, one per vibe), which
  sounds clean even on a first-generation Chromecast. From the laptop console you can turn on **generated music**,
  made live on the TV, and pick its **vibe** (Late Night Lounge, Sunday Pancakes, Rainy Window, Beach Bonfire, Neon
  Taxi, Disco Nap) or **shuffle** to a random one, plus its echo and reverb. The console remembers your last vibe for
  the next party. To re-record the tracks after changing the music, see scripts/render-music.mjs.
- Choose who can pause, restart and skip: **the singer** (default) or **only the host**. Other guests never can.
- Rename a guest (for an offensive name) or remove them. Removal can also block that device for 3 hours (and its network too, unless it shares the host's network, since most guests do). Blocked guests can be let back in.
- Set a **song length limit** (5 to 10 minutes). Guests can't add or swap in longer songs; the host still can. Songs with
  no known length (pasted links) get through.
- Turn the **joke score** on or off. When on, the TV shows a random, just-for-fun score (60 to 100) and a line after
  each song that was sung for at least 30 seconds, and the singer's phone shows theirs.
- Turn on **Require the QR code to join**: typing the party code isn't enough, guests must scan the TV's QR code (which carries a secret token).
- Get the audience screen's link.

**The main TV**
- Shows a short "Next up" card between songs, then plays the next video.
- Skips videos YouTube won't embed and says so.
- Keyboard shortcuts for whoever is next to it (below).

## Run it

Needs Node 20.6 or newer.

```bash
npm install
```

```bash
npm start
```

Open `http://localhost:3000/host` on the computer connected to the TV, click **Start the party**, and press **F** for fullscreen. Phones on the same Wi-Fi scan the QR code.

`npm run dev` restarts on file changes. `npm test` runs the tests.

## Turn on search (optional, recommended)

Without a key, people can still add songs by pasting a YouTube link (YouTube app → Share → Copy link).

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **YouTube Data API v3**.
2. Under **Credentials**, create an API key. Restrict it to the YouTube Data API v3.
3. `cp .env.example .env` and set `YOUTUBE_API_KEY`.

The free quota is 10,000 units a day and a search costs about 101, so roughly 100 searches a day. Results are cached for a week in `data/search-cache.json`, shared by every party, so repeat searches are free. The cache ignores case, accents, punctuation and spacing ("Don't Stop Believin'" and "dont stop believin" are one search), keeps at most 3,000 searches and drops anything older than 30 days (YouTube's limit). "Karaoke versions only" adds "karaoke" to the search.

When the quota runs out, the app stops asking YouTube until midnight Pacific (when the quota resets), still answers any search someone ran in the last 30 days, and switches the phones to a big "Find it on YouTube / Paste link" box instead of an error. The host's phone also shows a note when today's searches pass 80% of the quota. If Google grants more quota, set `YOUTUBE_DAILY_QUOTA` to the new daily total so that warning fires at the right point.

## TV shortcuts

| Key | Action |
|---|---|
| Space | Pause / play |
| N or → | Skip |
| S | Show / hide the queue sidebar |
| M | Turn the between-song music on / off |
| H | Show the host and audience-screen QR codes, and change the party code |
| F | Fullscreen (also works on the audience screen) |

## How it fits together

```
server/index.js    Express + Socket.IO: rooms, search API, QR codes
server/room.js     Queue and fair singer rotation (unit-tested)
server/youtube.js  YouTube search with on-disk cache; link parsing; oEmbed lookup
server/stats.js    Anonymous usage stats (parties, joiners, durations) saved to data/stats.json
server/admin*.js   Owner-only /admin page (password login), with the page itself in server/admin/
public/host.*      TV screen with the YouTube IFrame player (also the Cast receiver at /cast)
public/cast-sender.js  Cast button: sends the party to a Google TV
public/remote.*    Phone remote (host tools when opened from the host QR code)
public/audience.*  Audience screen, synced to the TV's playback reports
public/music.js    Background music for between songs: generated live, or the recorded tracks in public/music/
public/vibes.js    The vibe menu and shuffle for the console
public/index.html  Landing page
```

The host link carries a secret key (`#host=…`). The phone remembers it and removes it from the address bar. Anyone with that link has host powers, so don't share the host QR code.

Set `ADMIN_PASSWORD` to turn on the admin page at `/admin`: live parties and phones, YouTube quota used today, and a history view for spotting growth or abuse. Stats are counts and one-way hashes only (no names, songs or raw IP addresses).

Parties are saved to `data/rooms.json` (queue, singers, settings; file mode 600), so a restart or deploy keeps the party and phones reconnect. Parties idle for about 12 hours are dropped. Join attempts are rate-limited per network address (failed tries are limited harder).

## Google Cast

The Cast button launches a custom receiver (Cast app ID `90E46CFE`, in `public/cast-sender.js`) that loads `/cast`, the
TV screen in receiver mode. The sender passes the party code and host key over the `urn:x-cast:com.karaokefun`
channel.

- The receiver app is registered in the [Google Cast SDK Developer Console](https://cast.google.com/publish) with
  receiver URL `https://karaokefun.app/cast`. While it's unpublished, it only runs on Cast devices registered
  there by serial number. After registering one, wait about 15 minutes and restart the device.
- The Cast button only appears in Chrome, and only when a Cast device is on the network.
- To try receiver mode in a normal browser, open `/cast#party=CODE&key=HOSTKEY`.

## Hosting it

To run it at a public address (HTTPS, works from any network), see [DEPLOY.md](DEPLOY.md).

## Installing on phones

Phones see an "Add to home screen" banner after joining. The installed app opens the landing page, where you enter that week's party code. Host phones scan the host QR code again each party, since the host key is per party.

- **iPhone/iPad:** works over plain http on your home network (Share → Add to Home Screen), opening full screen.
- **Android/Chrome:** the one-tap Install prompt and a true full-screen app need HTTPS. On plain http the banner shows the manual "Add to Home screen" steps, which gives a shortcut that may still open with browser bars. Set `PUBLIC_URL` to an https address (a tunnel such as Cloudflare Tunnel or ngrok) to get the full experience.
- The home-screen icons are generated by `node scripts/make-icons.mjs`.

## Known limits

- Some videos can't be embedded or are blocked in your country. The TV announces it and skips to the next song.
- YouTube may show ads between or during videos.
- No key change or vocal removal, because the YouTube player doesn't expose its audio.

## Contributing and license

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). The code is MIT licensed ([LICENSE](LICENSE)). The
karaokefun name, logo and domain aren't covered by that license; see [TRADEMARKS.md](TRADEMARKS.md).
