# karaoke4phun

Party karaoke with a TV, everyone's phones, and YouTube's karaoke videos. Live at
**https://karaoke.iandmiller.com** (or run it yourself, below).

## The screens

| Screen | Address | Runs on | What it does |
|---|---|---|---|
| **Main TV** | `/host` | The computer plugged into the TV with the speakers | Plays the songs with sound, shows who's singing and who's next, and puts the join QR code on screen. Plays background music between songs. |
| **Audience screen** | `/a/CODE` | Any extra screen (a second TV, a projector, a laptop facing the crowd) | Shows the same video in sync, muted by default, with a scrolling ticker of who's singing now and the next three singers. Has a sound button if this screen is the only one with speakers. |
| **Phone** | `/r/CODE` (from the QR code) | Each guest's phone | Search or paste a YouTube link, preview a video on the phone, queue songs, see the queue and your place in it, pause or skip. |
| **Host phone** | the *host* QR code | The host's phone | Everything a phone does, plus a **Host** tab for running the party (below). |
| **Landing page** | `/` | Anywhere | Links to start a TV, join a party by code, or open an audience screen. Installed phone apps open here. |

The **H** key on the main TV shows the host QR code and the audience screen's address and QR code.

## Setups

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
- **Casting to a Chromecast or Google TV.** Casting a browser tab re-encodes the whole page over Wi-Fi, which can make
  the sound stutter. For the smoothest sound, open the site in a browser on the TV itself, or use an HDMI cable.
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
- See the queue, their place in it, and a heads-up when they're next.
- Swap their own queued song for a better version, or remove it.
- Pause, resume, restart or skip the current song (it's a party).

**The host (host phone)**
- Reorder the queue (up, down, play next) and remove or swap anyone's song. Reordering switches to a custom order where
  new songs go to the end, until you switch back to fair rotation.
- Add songs for anyone, including guests without a phone.
- See how many songs each singer has sung and has queued, to keep the mix fair.
- Show or hide the main TV's queue sidebar (for example, a clean full-screen video on the real TV).
- Turn the between-song music on or off.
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

The free quota is 10,000 units a day and a search costs about 101, so roughly 100 searches a day. Results are cached for a week in `data/search-cache.json`, so repeat searches are free. "Karaoke versions only" adds "karaoke" to the search.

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
public/host.*      TV screen with the YouTube IFrame player
public/remote.*    Phone remote (host tools when opened from the host QR code)
public/audience.*  Audience screen, synced to the TV's playback reports
public/music.js    Generated background music for between songs
public/index.html  Landing page
```

The host link carries a secret key (`#host=…`). The phone remembers it and removes it from the address bar. Anyone with that link has host powers, so don't share the host QR code.

Parties live in memory. If the server restarts, the TV gets the same party code back and phones reconnect, but the queue starts empty.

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
