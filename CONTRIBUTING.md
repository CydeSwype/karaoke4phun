# Contributing to karaokefun

Thanks for helping. karaokefun is a hobby project for people who host karaoke, so changes that make a real party
run smoother are the most welcome.

## Getting set up

You need Node 20.6 or newer.

```bash
npm install
npm run dev
```

Open `http://localhost:3000/host` and click **Start the party**. Open the join link in a phone-sized window to act as
a guest. Search needs a YouTube API key (see "Turn on search" in the [README](README.md)), but pasting a YouTube link
works without one.

Run the tests before you open a pull request:

```bash
npm test
```

## Pull requests

- Keep each pull request to one change, and say in plain words what a host or guest would notice.
- Add or update tests when you change the queue, rotation or other server logic.
- The dependencies are kept small and pure JavaScript. Please ask in an issue before adding a new one.
- Play YouTube videos only through the official embedded player, unchanged. YouTube's
  [developer policies](https://developers.google.com/youtube/terms/developer-policies) don't allow blocking ads,
  separating the audio or playing from a hidden or background player, so changes that do will be declined.

## Bugs and ideas

Open an issue with what you expected, what happened, and the device and browser (for example "Chromecast with Google
TV" or "iPhone, Safari").

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE), the same as the rest
of the project. The karaokefun name and logo aren't part of that license; see [TRADEMARKS.md](TRADEMARKS.md).
