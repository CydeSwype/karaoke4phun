import { randomUUID, randomBytes } from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, which get misread

export function makeRoomCode(taken = new Set()) {
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!taken.has(code)) return code;
  }
}

export const isHostKey = (k) => /^[a-f0-9]{16}$/.test(String(k ?? ''));
export const isJoinToken = (t) => /^[a-f0-9]{10}$/.test(String(t ?? ''));

export const MAX_FAVORITES = 200;
export const CLAIM_LAPSE_MS = 90 * 24 * 60 * 60 * 1000; // a claimed room nobody has used for this long is let go
export const BAN_MS = 3 * 60 * 60 * 1000; // bans end on their own: phones share addresses, and people calm down
export const HISTORY_MAX = 200; // songs kept for the night recap
// Wait-time estimates: a song with no known length counts as this long, and each change of singer
// (the "Next up" card, loading, passing the mic) adds a little.
export const AVG_SONG_SEC = 240;
export const CHANGEOVER_SEC = 15;
export const SONG_LIMITS_MIN = [0, 5, 6, 7, 8, 10]; // host's song length limit choices; 0 is no limit
// Vibes for generated between-song music. Keep in step with VIBES in public/music.js.
export const MUSIC_VIBES = ['lounge', 'pancakes', 'rainy', 'bonfire', 'neon', 'disco'];
// A song only gets a joke score once it has been sung for a bit (not when it is skipped straight away).
export const SCORE_MIN_PLAYED_SEC = 30;

const SCORE_LINES = [
  [100, ['Perfect score! The neighbors are applauding.', 'Flawless. Call the record label.', 'A perfect 100. Nobody check the math.']],
  [95, ['Encore! Encore!', 'Stadium tour material.', 'The mic is still smoking.']],
  [90, ['Crowd favorite!', 'That one had feelings.', 'Goosebumps, certified.']],
  [80, ['Solid performance!', 'The vibes were immaculate.', 'Strong stage presence.']],
  [0, ['Points for bravery!', 'Pure heart. Pure chaos.', 'The confidence carried it.']],
];

/** A random, just-for-fun score, mostly high so nobody feels bad: 60 to 100, around 87 on average. */
export function jokeScore(random = Math.random) {
  const score = 100 - Math.floor(random() ** 2 * 41);
  const lines = SCORE_LINES.find(([min]) => score >= min)[1];
  return { score, line: lines[Math.floor(random() * lines.length)] };
}

/** "9:12" for a length in seconds. */
const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;

/**
 * One karaoke party. By default songs play in a fair rotation: every singer gets one
 * turn per round, and someone who joins mid-round goes to the back of it. Once the host
 * reorders the queue by hand it switches to a custom order, where new songs go to the end,
 * until the host switches back.
 */
export class Room {
  constructor(code, hostKey) {
    this.code = code;
    this.hostKey = isHostKey(hostKey) ? hostKey : randomBytes(8).toString('hex');
    this.singers = new Map(); // id -> { id, name, turnKey, sung }
    this.pending = []; // in 'fair' mode: the order songs were added; in 'custom' mode: play order
    this.mode = 'fair';
    // TV options, who may pause/skip ('host' | 'singer'), and whether joining needs the QR code (scanToJoin); set by the host
    // maxSongMin: longest song guests may add, in minutes (0 = no limit); scores: show a joke score after each song
    this.display = { sidebar: true, music: true, musicGenerated: false, musicVibe: null, musicFx: false, control: 'singer', scanToJoin: false, maxSongMin: 0, scores: true };
    this.joinToken = randomBytes(5).toString('hex'); // carried by the QR code; needed to join when scanToJoin is on
    this.bans = []; // { id, clientId, ipHash, name, until }
    this.tvIpHash = null;
    this.screenOnline = false; // a singer screen (TV page, Cast receiver or TV window) is up; not saved
    this.nowPlaying = null;
    this.playback = null; // the TV's last report on the current song: { entryId, videoId, playing, time, at }; not saved
    this.history = [];
    this.clock = 0; // increases every time someone takes a turn or joins the rotation
    this.joiners = 0; // people who joined during the current song, to keep their join order
    this.lastActivity = Date.now();
    // A claimed room keeps its code and QR between parties and doesn't expire when idle (it lapses after
    // CLAIM_LAPSE_MS unused). Once idle it "rests": the last party is cleared, and guests wait until the host is back.
    this.claimedAt = null;
    this.resting = false;
    this.favorites = []; // the host's bookmarked videos: { videoId, title, channel, thumbnail, duration, at }; host-only, kept between parties
  }

  /** Bookmarks or un-bookmarks a video for the host. */
  setFavorite(video, on) {
    const fields = this.#videoFields(video);
    const rest = this.favorites.filter((f) => f.videoId !== fields.videoId);
    if (on) {
      if (rest.length >= MAX_FAVORITES) throw new Error(`Favorites are full (${MAX_FAVORITES}). Remove some to add more.`);
      this.favorites = [{ ...fields, at: Date.now() }, ...rest];
    } else this.favorites = rest;
    return this.favorites;
  }

  /** Clears the party itself (people, queue, history, bans) but keeps the room: its code, QR and settings. */
  resetSession() {
    this.singers = new Map();
    this.pending = [];
    this.mode = 'fair';
    this.nowPlaying = null;
    this.history = [];
    this.clock = 0;
    this.joiners = 0;
    this.bans = [];
    this.playback = null;
    this.resting = true; // deliberately not touch(): resting must not look like activity
  }

  /** A new QR code: the old one (printed, or leaked) stops letting new phones in under "scan to join". */
  rotateJoinToken() {
    this.joinToken = randomBytes(5).toString('hex');
    return this.joinToken;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  upsertSinger(id, name) {
    const clean = String(name ?? '').trim().slice(0, 24) || 'Singer';
    const existing = this.singers.get(id);
    if (existing) {
      if (!existing.nameLocked) existing.name = clean; // a name the host changed stays changed
    } else this.singers.set(id, { id, name: clean, turnKey: null, sung: 0 });
    this.touch();
    return this.singers.get(id);
  }

  /** The host changes a singer's name (for example an offensive one). The phone can't change it back. */
  renameSinger(id, name) {
    const singer = this.singers.get(id);
    if (!singer) throw new Error('That person is no longer in the party');
    const clean = String(name ?? '').trim().slice(0, 24);
    if (!clean) throw new Error('Enter a name');
    singer.name = clean;
    singer.nameLocked = true;
    this.touch();
    return singer;
  }

  /** Takes someone out of the party along with their queued songs. If they're singing now, the song is skipped. */
  removeSinger(id) {
    if (!this.singers.has(id)) return false;
    this.pending = this.pending.filter((e) => e.singerId !== id);
    if (this.nowPlaying?.singerId === id) this.advance();
    this.singers.delete(id);
    this.touch();
    return true;
  }

  // ---- bans ---------------------------------------------------------------------

  pruneBans(now = Date.now()) {
    this.bans = this.bans.filter((b) => b.until > now);
  }

  /** Blocks a device (and its network address, when given) from rejoining for a few hours. */
  addBan({ clientId, ipHash, name }, now = Date.now()) {
    this.pruneBans(now);
    const ban = { id: randomUUID(), clientId: clientId ?? null, ipHash: ipHash ?? null, name: String(name ?? 'Someone').slice(0, 24), until: now + BAN_MS };
    this.bans.push(ban);
    this.touch();
    return ban;
  }

  removeBan(id) {
    const before = this.bans.length;
    this.bans = this.bans.filter((b) => b.id !== id);
    return this.bans.length < before;
  }

  isBanned({ clientId, ipHash }, now = Date.now()) {
    return this.bans.some((b) => b.until > now && ((clientId && b.clientId === clientId) || (ipHash && b.ipHash && b.ipHash === ipHash)));
  }

  // ---- saving across restarts ---------------------------------------------------

  toJSON() {
    return {
      code: this.code,
      hostKey: this.hostKey,
      singers: [...this.singers.values()],
      pending: this.pending,
      mode: this.mode,
      display: this.display,
      joinToken: this.joinToken,
      bans: this.bans,
      tvIpHash: this.tvIpHash,
      nowPlaying: this.nowPlaying,
      history: this.history.slice(0, HISTORY_MAX),
      clock: this.clock,
      joiners: this.joiners,
      lastActivity: this.lastActivity,
      claimedAt: this.claimedAt,
      resting: this.resting,
      favorites: this.favorites,
    };
  }

  static fromJSON(data) {
    const room = new Room(String(data.code), data.hostKey);
    for (const s of data.singers ?? []) room.singers.set(s.id, { ...s });
    room.pending = data.pending ?? [];
    room.mode = data.mode === 'custom' ? 'custom' : 'fair';
    room.display = { ...room.display, ...(data.display ?? {}) };
    if (isJoinToken(data.joinToken)) room.joinToken = data.joinToken;
    room.bans = data.bans ?? [];
    room.tvIpHash = data.tvIpHash ?? null;
    room.nowPlaying = data.nowPlaying ?? null;
    room.history = data.history ?? [];
    room.clock = data.clock ?? 0;
    room.joiners = data.joiners ?? 0;
    room.lastActivity = data.lastActivity ?? Date.now();
    room.claimedAt = data.claimedAt ?? null;
    room.resting = Boolean(data.claimedAt && data.resting);
    room.favorites = Array.isArray(data.favorites) ? data.favorites.slice(0, MAX_FAVORITES) : [];
    room.pruneBans();
    return room;
  }

  addSong(singerId, video, { isHost = false } = {}) {
    const singer = this.singers.get(singerId);
    if (!singer) throw new Error('Join the party before adding songs');
    const fields = this.#videoFields(video);
    if (!isHost) this.checkLength(fields);

    // Someone not in the rotation joins it at the back of the current round: after everyone
    // still waiting, but before the current singer comes round again.
    if (singer.turnKey === null) {
      const current = this.nowPlaying && this.singers.get(this.nowPlaying.singerId);
      singer.turnKey = current?.turnKey != null ? current.turnKey - 1 + ++this.joiners * 1e-6 : ++this.clock;
    }

    const entry = {
      id: randomUUID(),
      singerId,
      ...fields,
      addedAt: Date.now(),
    };
    this.pending.push(entry);
    this.touch();
    return entry;
  }

  /** A singer added by the host by name, for someone without a phone. Same name, same singer. */
  upsertGuest(name) {
    const clean = String(name ?? '').trim().slice(0, 24);
    if (!clean) throw new Error('Enter a name');
    return this.upsertSinger(`guest:${clean.toLowerCase()}`, clean);
  }

  /** Host moves a song to a new position in the upcoming list; switches to custom order. */
  moveSong(entryId, toIndex) {
    const order = this.upcoming();
    const from = order.findIndex((e) => e.id === entryId);
    if (from === -1) throw new Error('That song is no longer in the queue');
    const to = Math.max(0, Math.min(order.length - 1, Math.trunc(Number(toIndex) || 0)));
    order.splice(to, 0, ...order.splice(from, 1));
    this.pending = order;
    this.mode = 'custom';
    this.touch();
  }

  /** Back to automatic fair rotation. */
  useFairOrder() {
    this.mode = 'fair';
    this.touch();
  }

  /** Swap a queued song's video (e.g. a better karaoke version), keeping its singer and place. */
  replaceSong(entryId, video, { singerId, isHost = false } = {}) {
    const entry = this.pending.find((e) => e.id === entryId);
    if (!entry) throw new Error('That song is no longer in the queue');
    if (!isHost && entry.singerId !== singerId) throw new Error('You can only change your own songs');
    const fields = this.#videoFields(video);
    if (!isHost) this.checkLength(fields);
    Object.assign(entry, fields);
    this.touch();
    return entry;
  }

  /**
   * Refuses a song longer than the host's limit. The host can still add long songs. Songs with no known length
   * (pasted links) are let through.
   */
  checkLength(video) {
    const limit = Number(this.display.maxSongMin) || 0;
    if (!limit || !Number.isFinite(video.duration) || video.duration <= limit * 60) return;
    throw new Error(`That song is ${mmss(video.duration)} long. The host set a limit of ${limit} minutes per song.`);
  }

  /** How far the current song has got, in seconds, from the TV's last report. Null if the TV hasn't said. */
  playedSec(now = Date.now()) {
    const p = this.playback;
    if (!this.nowPlaying || !p || p.entryId !== this.nowPlaying.id) return null;
    return Math.max(0, p.time + (p.playing ? (now - p.at) / 1000 : 0));
  }

  /**
   * Roughly how long until each upcoming song starts, in seconds, by entry id: what's left of the current song,
   * plus the songs ahead of it, plus a short changeover each time. Empty when no singer screen is up (nothing plays).
   */
  waitTimes(now = Date.now()) {
    const waits = new Map();
    if (this.screenOnline === false) return waits;
    const length = (e) => (Number.isFinite(e.duration) && e.duration > 0 ? e.duration : AVG_SONG_SEC);
    let t = 0;
    if (this.nowPlaying) {
      const played = this.playedSec(now);
      // Before the TV reports anything, the "Next up" card is still showing.
      t = played === null ? length(this.nowPlaying) + CHANGEOVER_SEC : Math.max(0, length(this.nowPlaying) - played);
    }
    for (const e of this.upcoming()) {
      t += CHANGEOVER_SEC;
      waits.set(e.id, Math.round(t));
      t += length(e);
    }
    return waits;
  }

  #videoFields(video) {
    if (!video?.videoId || !/^[\w-]{11}$/.test(video.videoId)) throw new Error('Invalid video');
    return {
      videoId: video.videoId,
      title: String(video.title ?? 'Untitled').slice(0, 200),
      channel: String(video.channel ?? '').slice(0, 100),
      thumbnail: video.thumbnail ?? `https://i.ytimg.com/vi/${video.videoId}/mqdefault.jpg`,
      duration: Number.isFinite(video.duration) ? video.duration : null,
    };
  }

  removeSong(entryId, { singerId, isHost = false } = {}) {
    const idx = this.pending.findIndex((e) => e.id === entryId);
    if (idx === -1) return false;
    if (!isHost && this.pending[idx].singerId !== singerId) throw new Error('You can only remove your own songs');
    this.pending.splice(idx, 1);
    this.touch();
    return true;
  }

  /** Pending entries in the order they will play. */
  upcoming() {
    if (this.mode === 'custom') return [...this.pending];
    const bySinger = new Map();
    for (const e of this.pending) {
      if (!bySinger.has(e.singerId)) bySinger.set(e.singerId, []);
      bySinger.get(e.singerId).push(e);
    }
    const keys = new Map();
    for (const id of bySinger.keys()) keys.set(id, this.singers.get(id)?.turnKey ?? 0);

    const order = [];
    let simClock = this.clock;
    while (bySinger.size) {
      let pick = null;
      for (const id of bySinger.keys()) if (pick === null || keys.get(id) < keys.get(pick)) pick = id;
      const list = bySinger.get(pick);
      order.push(list.shift());
      if (list.length) keys.set(pick, ++simClock);
      else bySinger.delete(pick);
    }
    return order;
  }

  /** Move the next song into "now playing". Returns it, or null when the queue is empty. */
  advance({ random = Math.random } = {}) {
    const now = Date.now();
    if (this.nowPlaying) {
      const played = this.playedSec(now);
      const done = { ...this.nowPlaying, endedAt: now, singerName: this.singers.get(this.nowPlaying.singerId)?.name ?? 'Someone' };
      if (played !== null) done.playedSec = Math.round(Math.min(played, done.duration ?? Infinity));
      if (this.display.scores !== false && played !== null && played >= SCORE_MIN_PLAYED_SEC) Object.assign(done, jokeScore(random));
      this.history.unshift(done);
    }
    this.history.length = Math.min(this.history.length, HISTORY_MAX);
    this.playback = null; // the report was about the song that just ended

    const [next] = this.upcoming();
    this.nowPlaying = next ? { ...next, startedAt: now } : null;
    if (next) {
      this.pending = this.pending.filter((e) => e.id !== next.id);
      const singer = this.singers.get(next.singerId);
      if (singer) {
        singer.turnKey = ++this.clock;
        singer.sung += 1;
      }
    }
    this.joiners = 0;
    // Singers with nothing left queued drop out of the rotation; they rejoin at the back.
    for (const s of this.singers.values()) {
      if (!this.pending.some((e) => e.singerId === s.id) && s.id !== next?.singerId) s.turnKey = null;
    }
    this.touch();
    return this.nowPlaying;
  }

  /** Tonight so far: every song sung, oldest first, with totals per singer. For the night recap. */
  recap() {
    const songs = [...this.history].reverse().map((e) => ({
      singerName: this.singers.get(e.singerId)?.name ?? e.singerName ?? 'Someone',
      title: e.title,
      channel: e.channel,
      videoId: e.videoId,
      startedAt: e.startedAt ?? null,
      endedAt: e.endedAt,
      playedSec: e.playedSec ?? null,
      score: e.score ?? null,
      line: e.line ?? null,
    }));
    const by = new Map();
    for (const s of songs) {
      const p = by.get(s.singerName) ?? { name: s.singerName, songs: 0, seconds: 0, scores: [] };
      p.songs += 1;
      p.seconds += s.playedSec ?? 0;
      if (s.score !== null) p.scores.push(s.score);
      by.set(s.singerName, p);
    }
    const singers = [...by.values()]
      .map(({ scores, ...p }) => ({ ...p, bestScore: scores.length ? Math.max(...scores) : null }))
      .sort((a, b) => b.songs - a.songs || b.seconds - a.seconds || a.name.localeCompare(b.name));
    const scored = songs.filter((s) => s.score !== null);
    const best = (list, key) => list.reduce((top, s) => (top === null || s[key] > top[key] ? s : top), null);
    return {
      code: this.code,
      songs,
      singers,
      totals: {
        songs: songs.length,
        singers: singers.length,
        seconds: songs.reduce((n, s) => n + (s.playedSec ?? 0), 0),
        firstAt: songs[0]?.startedAt ?? songs[0]?.endedAt ?? null,
        lastAt: songs.at(-1)?.endedAt ?? null,
      },
      topScore: best(scored, 'score'),
      longest: best(songs.filter((s) => s.playedSec), 'playedSec'),
    };
  }

  snapshot(now = Date.now()) {
    const name = (id, fallback) => this.singers.get(id)?.name ?? fallback ?? 'Someone';
    const withName = (e) => e && { ...e, singerName: name(e.singerId, e.singerName) };
    const waits = this.waitTimes(now);
    return {
      code: this.code,
      nowPlaying: withName(this.nowPlaying),
      upcoming: this.upcoming().map((e) => ({ ...withName(e), waitSec: waits.get(e.id) ?? null })),
      history: this.history.slice(0, 10).map(withName),
      screenOnline: this.screenOnline,
      claimed: Boolean(this.claimedAt),
      mode: this.mode,
      display: this.display,
      singers: [...this.singers.values()].map((s) => ({
        id: s.id,
        name: s.name,
        sung: s.sung,
        queued: this.pending.filter((e) => e.singerId === s.id).length,
        guest: s.id.startsWith('guest:'),
      })),
    };
  }
}
