# YouTube API quota extension: draft answers

Form: https://support.google.com/youtube/contact/yt_api_form ("YouTube Data API Services – Audit and Quota Extension Form").
Every quota increase goes through a compliance audit, and reviewers visit the URLs you give them. So deploy the
privacy and terms pages at the final domain before you submit.

## Before you submit

- [ ] `/privacy` and `/terms` are live at `https://karaokefunn.app` (or, for now, `https://karaoke.iandmiller.com`)
- [ ] `hello@karaokefunn.app` receives mail (it's the contact address in both pages), or change it in both
- [ ] Confirm web server logs on the host really rotate out within 14 days (the privacy policy says so); change the
      number in `public/privacy.html` if not
- [ ] Google Cloud project number in hand (Cloud Console → dashboard → "Project info" card; digits, not the project ID)
- [ ] Screenshots taken from the live site (list at the bottom)

## Section 1: Request type

**Complete a compliance audit to request for additional quota**

## Section 2: Organization and contact

| Field | Answer |
|---|---|
| Applying as | As an individual user |
| Full legal name | *(your name)* |
| Organization legal name | *(your name; there's no company)* |
| Primary website | https://karaokefunn.app |
| Address | *(your mailing address)* |
| Organization size / type | Independent Developer/Sole Proprietor |
| Primary contact | *(your name and email)* |
| Technical contact | Same as primary contact |

## Section 3: Business model

**Describe your organization's work as it relates to YouTube**

> I'm an independent developer. I built karaoke4phun, a free web app for running karaoke at home parties. The
> computer connected to the TV opens the app, guests scan a QR code with their phones, search YouTube for karaoke
> videos, and add them to a shared queue. The TV plays each video in the official YouTube embedded player (IFrame
> Player API), unmodified, with YouTube's own ads and controls. The app only reads public video search results; it never
> uploads, downloads, or modifies YouTube content, and it never accesses users' Google accounts.

| Field | Answer |
|---|---|
| Target audience | General Public |
| Monetization | Free service (we do not charge users) |
| Ads on/within YouTube content | Not applicable |
| Google / YouTube partner manager | No, I do not have a Google representative |
| How did you learn about the API | YouTube developer documentation |

## Section 4: API client

| Field | Answer |
|---|---|
| API client name | karaoke4phun |
| Name contains "YouTube" | No |
| Primary access URL | https://karaokefunn.app |
| Privacy policy URL | https://karaokefunn.app/privacy |
| Terms of service URL | https://karaokefunn.app/terms |
| Publicly accessible | Yes. No login: anyone can open the site |
| Special access instructions | See below |

**Special instructions for access**

> No account needed. On a computer, open https://karaokefunn.app/host and click "Start the party". Scan the QR code
> with a phone (or open the join link in a second window) and use "Add a song" to search. Search calls
> search.list and videos.list. Queued songs play on the /host page in the YouTube embedded player.

## Section 5: Use case and quota

| Field | Answer |
|---|---|
| Number of projects | 1 |
| Project number | *(from Cloud Console)* |
| Use case category | Websites & Mobile Apps |
| Requires Google sign-in (OAuth) | No |
| Endpoints | youtube.search.list, youtube.videos.list |
| Total quota | Above default quota |
| Total per-day quota | 310,000 |
| search.list quota (asked separately) | 300,000 |

**Detailed justification**

> karaoke4phun is a free party app. Each guest searches for songs from their phone, and each search makes one
> search.list call (100 units) plus one videos.list call (1 unit) to show durations, so 101 units per search.
>
> We already keep usage low. Results are cached on our server for 7 days (never more than 30) and shared by all
> users, so a repeat search costs nothing. Searches are rate-limited to 30 per minute per IP address. Guests can paste a
> YouTube link instead of searching, which uses oEmbed and no API quota. We request only the fields we display (snippet)
> and 15 results.
>
> A typical party has about 8 guests searching about 6 times each, around 50 searches. With roughly 40% of searches
> served from cache, that is about 30 API searches, or about 3,000 units, per party. The default 10,000 units supports
> only about 3 parties a day across all users. We're launching publicly (including on Product Hunt) in December,
> during holiday party season, and expect around 100 parties a day. 100 parties × ~3,000 units = ~300,000 search.list
> units a day, plus ~3,000 units for videos.list. We're asking for 310,000 in total to cover that.

## Section 6: Evidence to upload

Take these from the live site after deploying, not from localhost:

1. **Privacy policy screenshots:** `/privacy`, full page (it covers the YouTube API Services notice, the Google Privacy
   Policy link, what's stored on the device, and deletion and retention).
2. **Homepage screenshot:** `/`, showing the footer with "Song search and videos powered by YouTube", the YouTube
   Terms link, and the Privacy Policy and Terms links.
3. **Terms of service:** `/terms` as a screenshot or saved PDF (it includes "By using karaoke4phun, you are agreeing
   to be bound by the YouTube Terms of Service").
4. **Player / embed screenshots:** the TV screen (`/host`) playing a video in the YouTube player, and the phone search
   results with the "Search by YouTube · YouTube Terms · Privacy" line below them.

## Section 7: Attestations

Read and tick them. Nothing in the app conflicts with them: there's no OAuth, no derived metrics, cached data is
deleted within 30 days, and the player is never modified or hidden.
