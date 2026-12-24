import http from 'node:http';
import { randomInt } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { Room, makeRoomCode, isHostKey, CLAIM_LAPSE_MS, SONG_LIMITS_MIN, MUSIC_VIBES } from './room.js';
import { RoomStore } from './roomStore.js';
import { Ratings, rankByRating, isVideoId } from './ratings.js';
import { createLimiter, limitRequests } from './ratelimit.js';
import { search, lookup, parseVideoId, loadCache, hasApiKey, setApiCallHook, quotaOut, quotaResetsAt, pacificOffsetMinutes } from './youtube.js';
import { Stats } from './stats.js';
import { mountAdmin } from './admin.js';

const PORT = Number(process.env.PORT) || 3000;
const ROOM_IDLE_MS = 12 * 60 * 60 * 1000;

/** The address phones should use: PUBLIC_URL if set, else this machine's LAN IP. */
function publicBaseUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) return `http://${a.address}:${PORT}`;
  }
  return `http://localhost:${PORT}`;
}

const MAX_ROOMS = 500;
const MAX_CLAIMED = 300; // free claimed rooms in total, so they can't use up the 4-letter codes
const MAX_CLAIMED_PER_ADDRESS = 3;

/** The visitor's address for a socket, honouring the proxy's X-Forwarded-For when TRUST_PROXY is set. */
function clientIp(socket) {
  const hops = Number(TRUST_PROXY);
  const forwarded = String(socket.handshake.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (hops > 0 && forwarded.length) return forwarded[Math.max(0, forwarded.length - hops)];
  return socket.handshake.address;
}
const rooms = new Map();
const DATA_DIR = process.env.DATA_DIR || 'data';
const stats = new Stats({ file: path.resolve(DATA_DIR, 'stats.json') });
const roomStore = new RoomStore({ file: path.resolve(DATA_DIR, 'rooms.json'), idleMs: ROOM_IDLE_MS });
const saveRooms = () => roomStore.saveSoon(() => [...rooms.values()]);
const ratings = new Ratings({ file: path.resolve(DATA_DIR, 'ratings.json') });
const voteLimiter = createLimiter({ windowMs: 60_000, max: 60 });
setApiCallHook((endpoint) => stats.count(endpoint === 'search' ? 'apiSearches' : 'apiLookups'));

// Who is connected to which party right now: socket id -> { code, role }.
const presence = new Map();
// Sockets that are actually acting as a singer screen (not just a TV page that is open but idle or casting).
const screenSockets = new Map(); // socket.id -> room code

/** Recomputes whether a room has a singer screen. With none, songs wait and any old playback report is dropped. */
function updateScreen(room) {
  const online = [...screenSockets.values()].includes(room.code);
  if (online === room.screenOnline) return;
  room.screenOnline = online;
  if (!online && room.playback) {
    room.playback = null;
    io.to(room.code).emit('player:status', { entryId: null, playing: false });
  }
  broadcast(room);
}
const connected = (code) => {
  const n = { tv: 0, remotes: 0, audience: 0 };
  for (const p of presence.values()) {
    if (p.code !== code || p.role === 'console') continue; // the host's laptop console isn't a guest
    n[p.role === 'tv' ? 'tv' : p.role === 'remote' ? 'remotes' : 'audience'] += 1;
  }
  return n;
};
const app = express();
// Behind nginx, trust its X-Forwarded-* headers so limits apply per real visitor, not per proxy.
const TRUST_PROXY = process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : false;
if (TRUST_PROXY) app.set('trust proxy', TRUST_PROXY);

// Search costs YouTube API quota and rooms cost memory, so cap what any one address can do.
const searchLimiter = createLimiter({ windowMs: 60_000, max: 30 });
const qrLimiter = createLimiter({ windowMs: 60_000, max: 60 });
// 30 an hour per address leaves room for many hosts behind one network (a carrier, an office) during a launch spike,
// while still stopping a script from filling the 500-party cap.
const newRoomLimiter = createLimiter({ windowMs: 60 * 60_000, max: 30 });
// Joining: failures (wrong code, missing QR token, banned, bad host key) are limited hard, because that is what
// guessing looks like. A whole party can sit behind one address, so successful joins only get a generous cap.
const joinFailLimiter = createLimiter({ windowMs: 10 * 60_000, max: 20 });
const joinLimiter = createLimiter({ windowMs: 60_000, max: 120 });

/** Says whether this address may start one more party, and counts it. Throws a friendly error if not. */
function admitNewRoom(ip, what) {
  if (rooms.size >= MAX_ROOMS || !newRoomLimiter.hit(ip)) {
    stats.count('partiesBlocked');
    stats.noteBlock('new-party', ip, `${what} rooms=${rooms.size}`);
    throw new Error('Too many new parties right now. Try again in a bit.');
  }
}

// Screen codes: a TV page (on a smart TV's browser or a laptop by the TV) shows a 6-digit code, and the host's
// phone types it to send its party there. Code -> { socketId, expires }. One per TV page, dropped on disconnect.
const SCREEN_CODE_MS = 2 * 60 * 60 * 1000;
const MAX_SCREEN_CODES = 5000;
const screenCodes = new Map();
function dropScreenCode(socket) {
  if (socket.data.screenCode) screenCodes.delete(socket.data.screenCode);
  socket.data.screenCode = null;
}
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.resolve('public'), { extensions: ['html'] }));
app.get('/r/:code', (_req, res) => res.sendFile(path.resolve('public/remote.html')));
app.get('/console/:code', (_req, res) => res.sendFile(path.resolve('public/console.html')));
app.get('/a/:code', (_req, res) => res.sendFile(path.resolve('public/audience.html')));
// The Google Cast receiver is the TV screen, running on the Google TV itself.
app.get('/cast', (_req, res) => res.sendFile(path.resolve('public/host.html')));
// A short address for a smart TV's browser or a laptop by the TV: the TV screen, which shows a screen code
// the host's phone can type to put its party on that screen.
app.get('/tv', (_req, res) => res.sendFile(path.resolve('public/host.html')));

// The project's daily YouTube quota (10,000 by default). Raise it here if Google grants more.
const DAILY_QUOTA = Number(process.env.YOUTUBE_DAILY_QUOTA) || 10_000;

/**
 * How song search is doing today, for the phones: 'ok', 'low' (80% of the quota spent, by our own count),
 * 'out' (YouTube said it's used up; back at midnight Pacific) or 'off' (no API key).
 */
function searchStatus() {
  if (!hasApiKey()) return { status: 'off' };
  if (quotaOut()) return { status: 'out', resetsAt: quotaResetsAt() };
  const used = stats.today(pacificOffsetMinutes()).quotaUnits;
  return { status: used >= DAILY_QUOTA * 0.8 ? 'low' : 'ok' };
}

app.get('/api/config', (_req, res) =>
  res.json({ baseUrl: publicBaseUrl(), searchEnabled: hasApiKey(), search: searchStatus() }));

// A host starting a party from their phone, with no TV page open yet. The phone becomes the host (its link carries
// the key), and the singer screen joins later: a Cast device, this phone on a cable, or a TV page by screen code.
app.post('/api/party', (req, res) => {
  if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'Start the party from karaokefun itself.' });
  try {
    admitNewRoom(req.ip, 'api/party');
  } catch (err) {
    return res.status(429).json({ error: err.message });
  }
  const room = new Room(makeRoomCode(new Set(rooms.keys())));
  room.tvIpHash = stats.hash(`ip:${req.ip}`); // the host's network, for "don't block guests on the host's wifi"
  rooms.set(room.code, room);
  stats.startParty({ code: room.code, hostKey: room.hostKey, ip: req.ip });
  room.touch();
  saveRooms();
  res.json({ code: room.code, hostKey: room.hostKey });
});

/** Notes a request refused by a rate limit: what it was and who (hashed), for the admin's debugging view. */
function blockedHttp(kind, req) {
  stats.count('rateLimited');
  stats.noteBlock(kind, req.ip, `${req.method} ${String(req.originalUrl).slice(0, 80)} ua=${String(req.headers['user-agent'] ?? '').slice(0, 60)}`);
}

app.get('/api/qr', limitRequests(qrLimiter, (req) => blockedHttp('qr', req)), async (req, res) => {
  const url = String(req.query.url ?? '').slice(0, 300);
  if (!/^https?:\/\//.test(url)) return res.status(400).end();
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').set('Cache-Control', 'max-age=3600').send(svg);
});

app.get('/api/search', limitRequests(searchLimiter, (req) => blockedHttp('search', req)), async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 150);
  if (!q) return res.json({ results: [] });
  stats.count('searches');
  try {
    const id = parseVideoId(q);
    // Hosts' thumbs up and down re-order results (liked first); unrated ones keep YouTube's order.
    const found = id ? [await lookup(id)] : await search(q, { karaoke: req.query.karaoke !== '0' });
    res.json({ results: rankByRating(found, ratings) });
  } catch (err) {
    if (err.detail) console.warn('YouTube search failed:', err.detail);
    res.status(err.status ?? 500).json({ error: err.message, code: err.code, search: searchStatus() });
  }
});

// ---- realtime -------------------------------------------------------------

function broadcast(room) {
  io.to(room.code).emit('room:state', room.snapshot());
  noteActivity(room);
  saveRooms();
}

const songsPlayed = (room) => [...room.singers.values()].reduce((n, s) => n + s.sung, 0);
function noteActivity(room) {
  stats.sync(room.code, { songsPlayed: songsPlayed(room), remotesNow: connected(room.code).remotes });
}

/** Everything the admin page shows live. */
function getLive(tzMinutes) {
  const now = Date.now();
  const live = [...rooms.values()].filter((r) => !r.resting);
  const list = live.map((r) => {
    const rec = stats.live.get(r.code);
    const c = connected(r.code);
    return {
      code: r.code,
      startedAt: rec?.startedAt ?? now,
      minutes: ((rec?.lastActivityAt ?? now) - (rec?.startedAt ?? now)) / 60_000,
      idleMinutes: (now - r.lastActivity) / 60_000,
      tvOnline: c.tv > 0,
      remotesNow: c.remotes,
      audienceNow: c.audience,
      peakRemotes: rec?.peakRemotes ?? 0,
      joiners: rec?.joiners ?? 0,
      songsAdded: rec?.songsAdded ?? 0,
      songsPlayed: songsPlayed(r),
      queued: r.upcoming().length,
      singing: Boolean(r.nowPlaying),
      claimed: Boolean(r.claimedAt),
      host: rec ? rec.hostHash.slice(0, 6) : '',
      address: rec ? rec.ipHash.slice(0, 6) : '',
    };
  }).sort((a, b) => a.idleMinutes - b.idleMinutes);
  return {
    now,
    rooms: list,
    totals: {
      rooms: list.length,
      tvsOnline: list.filter((r) => r.tvOnline).length,
      phonesNow: list.reduce((n, r) => n + r.remotesNow, 0),
      audienceNow: list.reduce((n, r) => n + r.audienceNow, 0),
      socketsOpen: io.engine.clientsCount,
      claimed: [...rooms.values()].filter((r) => r.claimedAt).length,
      resting: [...rooms.values()].filter((r) => r.resting).length,
    },
    today: stats.today(tzMinutes),
    blocks: { offenders: stats.topOffenders(15), hourly: stats.hourly(24) },
    server: {
      uptimeMin: Math.round(process.uptime() / 60),
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
      node: process.version,
      trustProxy: String(TRUST_PROXY),
    },
  };
}

/** Guests reaching a claimed room before its host has started tonight's party: not an error, just early. */
function notStarted() {
  return Object.assign(new Error("This party hasn't started yet. It will open as soon as the host starts it."), { notStarted: true });
}

/** Wraps a socket handler so thrown errors go back to the caller instead of crashing. */
const handle = (fn) => async (payload, ack) => {
  const reply = typeof ack === 'function' ? ack : () => {};
  try {
    reply({ ok: true, ...(await fn(payload ?? {})) });
  } catch (err) {
    reply({ ok: false, error: err.message, notStarted: err.notStarted || undefined, reason: err.reason || undefined });
  }
};

io.on('connection', (socket) => {
  let room = null;
  let role = null; // 'tv' (main screen) | 'remote' (phone) | 'audience' (second screen) | 'console' (host's laptop)
  let isAdmin = false; // the TV, or a phone that opened the host link
  let clientId = null;

  const requireRoom = () => {
    if (!room) throw new Error('Not in a party');
    return room;
  };
  const requireAdmin = () => {
    if (!isAdmin) throw new Error('Only the host can do that');
    return requireRoom();
  };
  // Who may pause, restart or skip: the TV and the host always, plus whoever is singing now unless the host
  // has limited it to themselves (display.control = 'host'). Other guests never can.
  const requireControl = () => {
    const r = requireRoom();
    const mode = r.display.control;
    const ok = isAdmin || (role === 'remote' && mode === 'singer' && r.nowPlaying?.singerId === clientId);
    if (!ok) throw new Error(mode === 'host' ? 'Only the host can control playback' : 'Only the singer or the host can control playback');
    return r;
  };
  const sendToTv = (event, data) => io.to(`${room.code}:tv`).emit(event, data);

  /** Runs a join handler under the join limits. Failures count against the visitor's address. */
  const guardJoin = (event, fn) => (payload) => {
    const ip = clientIp(socket);
    const what = `${event} code=${String(payload?.code ?? '').slice(0, 6)} ua=${String(socket.handshake.headers['user-agent'] ?? '').slice(0, 60)}`;
    const tooManyFails = joinFailLimiter.blocked(ip);
    if (tooManyFails || !joinLimiter.hit(ip)) {
      stats.count('rateLimited');
      stats.noteBlock(tooManyFails ? 'join-after-fails' : 'join-rate', ip, what);
      throw Object.assign(new Error('Too many tries from your network. Wait a few minutes and try again.'), { reason: 'rate-limited' });
    }
    try {
      return fn(payload);
    } catch (err) {
      if (err.notStarted) throw err; // waiting for the host to start is normal, not a failed guess
      joinFailLimiter.hit(ip);
      stats.noteBlock('join', ip, `${what} error=${err.message}`, { failure: true });
      throw err;
    }
  };

  socket.on('host:open', handle(({ code, hostKey, strict }) => {
    // Reopen the TV's previous party if it proves it owns it (hostKey). After a server restart,
    // recreate it under the same code and key so phones, including the host's, keep working.
    // strict: the host typed this code, so say if it's taken instead of picking another one.
    const wanted = String(code ?? '').toUpperCase();
    const previous = room;
    const wasScreen = screenSockets.delete(socket.id); // switching parties: it must say again that it's a screen
    if (wasScreen && previous) updateScreen(previous);
    const existing = rooms.get(wanted);
    if (strict && !/^[A-Z]{4}$/.test(wanted)) throw new Error('A party code is 4 letters');
    if (strict && existing && existing.hostKey !== hostKey) throw new Error(`Party ${wanted} is already running on another TV. Pick a different code.`);
    if (existing && existing.hostKey === hostKey) {
      room = existing;
      if (room.resting) {
        room.resting = false; // the host is back: a new party starts in the same room
        stats.startParty({ code: room.code, hostKey: room.hostKey, ip: clientIp(socket) });
      }
    } else {
      admitNewRoom(clientIp(socket), 'host:open');
      room = !existing && /^[A-Z]{4}$/.test(wanted) && isHostKey(hostKey) ? new Room(wanted, hostKey) : new Room(makeRoomCode(new Set(rooms.keys())));
      stats.startParty({ code: room.code, hostKey: room.hostKey, ip: clientIp(socket) });
    }
    rooms.set(room.code, room);
    // Switching parties: stop getting the old party's updates.
    for (const r of socket.rooms) if (r !== socket.id) socket.leave(r);
    role = 'tv';
    presence.set(socket.id, { code: room.code, role });
    isAdmin = true;
    socket.join(room.code);
    socket.join(`${room.code}:tv`);
    room.tvIpHash = stats.hash(`ip:${clientIp(socket)}`);
    socket.data.ipHash = room.tvIpHash;
    socket.data.admin = true;
    room.touch();
    saveRooms();
    socket.emit('room:state', room.snapshot());
    return { code: room.code, hostKey: room.hostKey, joinToken: room.joinToken, claimed: Boolean(room.claimedAt) };
  }));

  socket.on('remote:join', handle(guardJoin('remote:join', ({ code, clientId: id, name, hostKey, joinToken }) => {
    const r = rooms.get(String(code ?? '').toUpperCase());
    if (!r) throw new Error('No party with that code — check the code on the TV');
    if (!/^[\w-]{8,64}$/.test(String(id))) throw new Error('Bad client id');
    const admin = Boolean(hostKey) && hostKey === r.hostKey;
    if (r.resting && !admin) throw notStarted();
    if (r.resting && admin) {
      r.resting = false;
      stats.startParty({ code: r.code, hostKey: r.hostKey, ip: clientIp(socket) });
    }
    const ipHash = stats.hash(`ip:${clientIp(socket)}`);
    if (!admin && r.isBanned({ clientId: id, ipHash })) throw new Error("You can't join this party.");
    // With "scan to join" on, a new phone needs the token in the QR code. Anyone already in the party may reconnect.
    if (!admin && r.display.scanToJoin && !r.singers.has(id) && joinToken !== r.joinToken) {
      throw new Error('This party needs you to scan the QR code on the TV to join.');
    }
    room = r;
    role = 'remote';
    clientId = id;
    isAdmin = admin;
    socket.data.clientId = id;
    socket.data.ipHash = ipHash;
    socket.data.admin = admin;
    const singer = room.upsertSinger(clientId, name);
    presence.set(socket.id, { code: room.code, role });
    stats.join(room.code, clientId);
    socket.join(room.code);
    broadcast(room);
    if (room.playback) socket.emit('player:status', room.playback);
    return { name: singer.name, isAdmin, joinToken: admin ? room.joinToken : undefined };
  })));

  // The host's laptop console: all the host tools, but it isn't a singer itself.
  socket.on('console:join', handle(guardJoin('console:join', ({ code, hostKey }) => {
    const r = rooms.get(String(code ?? '').toUpperCase());
    // A reason the console can act on: wait for the TV page to open the party, or stop trying with a stale key.
    if (!r) throw Object.assign(new Error('No party with that code. Is the TV page open?'), { reason: 'no-party' });
    if (!hostKey || hostKey !== r.hostKey) {
      throw Object.assign(new Error('That host link is out of date. Open the console again from the TV page.'), { reason: 'bad-host-key' });
    }
    room = r;
    role = 'console';
    isAdmin = true;
    socket.data.admin = true;
    presence.set(socket.id, { code: room.code, role });
    socket.join(room.code);
    socket.emit('room:state', room.snapshot());
    if (room.playback) socket.emit('player:status', { ...room.playback, age: (Date.now() - room.playback.at) / 1000 });
    return { code: room.code, joinToken: room.joinToken };
  })));

  socket.on('audience:join', handle(guardJoin('audience:join', ({ code, joinToken }) => {
    const r = rooms.get(String(code ?? '').toUpperCase());
    if (!r) throw new Error('No party with that code');
    if (r.resting) throw notStarted();
    room = r;
    role = 'audience';
    presence.set(socket.id, { code: room.code, role });
    socket.join(room.code);
    socket.emit('room:state', room.snapshot());
    // age lets the audience screen work out where the video is now, not when this was reported.
    if (room.playback) socket.emit('player:status', { ...room.playback, age: (Date.now() - room.playback.at) / 1000 });
    // An audience link made by the host carries the join token, so its QR code still works under "scan to join".
    return { code: room.code, joinToken: joinToken === room.joinToken ? room.joinToken : undefined };
  })));

  socket.on('song:add', handle(({ video, forSinger }) => {
    const r = requireRoom();
    if (role !== 'remote' && !(role === 'console' && forSinger)) throw new Error(role === 'console' ? 'Pick who the song is for' : 'Only singers can add songs');
    let singerId = clientId;
    if (forSinger) {
      // The host can add songs for other people, including guests without a phone.
      requireAdmin();
      if (forSinger.id && r.singers.has(forSinger.id)) singerId = forSinger.id;
      else singerId = r.upsertGuest(forSinger.name).id;
    }
    const entry = r.addSong(singerId, video, { isHost: isAdmin });
    stats.songAdded(r.code);
    const startNow = !r.nowPlaying;
    if (startNow) r.advance();
    broadcast(r);
    const position = startNow ? 0 : r.upcoming().findIndex((e) => e.id === entry.id) + 1;
    return { position, waitSec: startNow ? null : r.waitTimes().get(entry.id) ?? null, singerName: r.singers.get(singerId).name };
  }));

  socket.on('song:replace', handle(({ entryId, video }) => {
    const r = requireRoom();
    r.replaceSong(entryId, video, { singerId: clientId, isHost: isAdmin });
    broadcast(r);
  }));

  socket.on('song:remove', handle(({ entryId }) => {
    const r = requireRoom();
    r.removeSong(entryId, { singerId: clientId, isHost: isAdmin });
    broadcast(r);
  }));

  socket.on('admin:move', handle(({ entryId, toIndex }) => {
    const r = requireAdmin();
    r.moveSong(entryId, toIndex);
    broadcast(r);
  }));

  // ---- host moderation: rename, remove, block ---------------------------------------

  socket.on('admin:rename', handle(({ singerId, name }) => {
    const r = requireAdmin();
    const singer = r.renameSinger(String(singerId), name);
    // Tell that person's phone, so it shows the new name and stops sending the old one.
    for (const s of io.sockets.sockets.values()) {
      if (s.data.clientId === singerId && presence.get(s.id)?.code === r.code) s.emit('me:renamed', { name: singer.name });
    }
    broadcast(r);
  }));

  // Removes someone from the party and their songs from the queue. With ban, their device (and network address,
  // unless it is the host's own network) can't rejoin for a few hours. The ban only applies to this party.
  socket.on('admin:kick', handle(async ({ singerId, ban }) => {
    const r = requireAdmin();
    const id = String(singerId);
    const singer = r.singers.get(id);
    if (!singer) throw new Error('That person has already left');
    const theirs = [...io.sockets.sockets.values()].filter((s) => s.data.clientId === id && presence.get(s.id)?.code === r.code);
    if (theirs.some((s) => s.data.admin)) throw new Error("You can't remove the host");

    let banned = false;
    if (ban && theirs.length) {
      // Most guests share the host's wifi, so banning that address would lock out the whole party.
      const hostHashes = new Set([r.tvIpHash, ...[...io.sockets.sockets.values()].filter((s) => s.data.admin && presence.get(s.id)?.code === r.code).map((s) => s.data.ipHash)]);
      const ips = theirs.map((s) => s.data.ipHash).filter((h) => h && !hostHashes.has(h));
      r.addBan({ clientId: id, ipHash: ips[0] ?? null, name: singer.name });
      banned = true;
    }
    for (const s of theirs) {
      s.emit('room:kicked', { banned });
      s.disconnect(true);
    }
    r.removeSinger(id);
    broadcast(r);
    return { banned };
  }));

  socket.on('admin:bans', handle(() => {
    const r = requireAdmin();
    r.pruneBans();
    return { bans: r.bans.map((b) => ({ id: b.id, name: b.name, minutesLeft: Math.ceil((b.until - Date.now()) / 60_000), networkToo: Boolean(b.ipHash) })) };
  }));

  socket.on('admin:unban', handle(({ banId }) => {
    const r = requireAdmin();
    r.removeBan(String(banId));
    saveRooms();
  }));

  // Tonight's recap: everyone in the party may see who sang what (it's what the TV already showed).
  socket.on('room:recap', handle(() => ({ recap: requireRoom().recap() })));

  socket.on('admin:fair', handle(() => {
    const r = requireAdmin();
    r.useFairOrder();
    broadcast(r);
  }));

  socket.on('admin:display', handle(({ sidebar, music, musicGenerated, musicVibe, musicFx, control, scanToJoin, maxSongMin, scores }) => {
    const r = requireAdmin();
    // Only change the settings that were sent.
    if (sidebar !== undefined) r.display = { ...r.display, sidebar: Boolean(sidebar) };
    if (music !== undefined) r.display = { ...r.display, music: Boolean(music) };
    if (musicFx !== undefined) r.display = { ...r.display, musicFx: Boolean(musicFx) };
    if (musicGenerated !== undefined) r.display = { ...r.display, musicGenerated: Boolean(musicGenerated) };
    if (musicVibe !== undefined) {
      if (!MUSIC_VIBES.includes(musicVibe)) throw new Error('Unknown music vibe');
      r.display = { ...r.display, musicVibe };
    }
    if (scanToJoin !== undefined) r.display = { ...r.display, scanToJoin: Boolean(scanToJoin) };
    if (scores !== undefined) r.display = { ...r.display, scores: Boolean(scores) };
    if (maxSongMin !== undefined) {
      if (!SONG_LIMITS_MIN.includes(Number(maxSongMin))) throw new Error('Unknown song length limit');
      r.display = { ...r.display, maxSongMin: Number(maxSongMin) };
    }
    if (control !== undefined) {
      if (!['host', 'singer'].includes(control)) throw new Error('Unknown setting');
      r.display = { ...r.display, control };
    }
    broadcast(r);
  }));

  socket.on('player:command', handle(({ action }) => {
    requireControl();
    if (!['play', 'pause', 'restart'].includes(action)) throw new Error('Unknown action');
    sendToTv('player:command', { action });
  }));

  socket.on('song:skip', handle(({ entryId }) => {
    const r = requireControl();
    // entryId guards against two phones pressing skip at once and skipping two songs.
    if (r.nowPlaying && (!entryId || r.nowPlaying.id === entryId)) {
      r.advance();
      broadcast(r);
    }
  }));

  // Sent by the TV when a video finishes or YouTube refuses to play it.
  socket.on('player:ended', handle(({ entryId, error }) => {
    const r = requireRoom();
    if (role !== 'tv' || r.nowPlaying?.id !== entryId) return;
    if (error) io.to(r.code).emit('room:notice', { message: `Couldn't play “${r.nowPlaying.title}” (${error}) — skipping` });
    r.advance();
    broadcast(r);
  }));

  // The TV reports what it's playing; phones show play/pause and the audience screen syncs to it.
  socket.on('player:status', (s) => {
    if (role !== 'tv' || !room) return;
    room.playback = {
      entryId: String(s?.entryId ?? ''),
      videoId: String(s?.videoId ?? ''),
      playing: Boolean(s?.playing),
      time: Number(s?.time) || 0,
      at: Date.now(),
    };
    socket.to(room.code).emit('player:status', room.playback);
    if (room.playback.playing) noteActivity(room); // a song playing counts as the party being active
  });

  // Hosts rate videos: 1 up, -1 down, 0 to take it back. A host phone is one voter; so is each console browser.
  const voter = (voterId) => {
    const id = socket.data.clientId ?? voterId;
    if (!/^[\w-]{8,64}$/.test(String(id))) throw new Error('Bad voter id');
    return String(id);
  };
  socket.on('song:rate', handle(({ videoId, value, voterId }) => {
    requireAdmin();
    if (!isVideoId(videoId)) throw new Error('Bad video id');
    if (!voteLimiter.hit(socket.id)) throw new Error('Slow down a little');
    return ratings.vote(String(videoId), voter(voterId), value);
  }));
  // What this host has already voted on among these videos, so the buttons show it.
  socket.on('song:myratings', handle(({ videoIds, voterId }) => {
    requireAdmin();
    const ids = (Array.isArray(videoIds) ? videoIds : []).slice(0, 60).map(String).filter(isVideoId);
    return { mine: ratings.mine(ids, voter(voterId)) };
  }));

  // The host's bookmarked videos. Only hosts ever see them (they are not part of the room state guests get).
  const sendFavorites = (r) => {
    for (const id of io.sockets.adapter.rooms.get(r.code) ?? []) {
      const s = io.sockets.sockets.get(id);
      if (s?.data.admin) s.emit('room:favorites', { favorites: r.favorites });
    }
    saveRooms();
  };
  socket.on('favorite:list', handle(() => ({ favorites: requireAdmin().favorites })));
  socket.on('favorite:set', handle(({ video, on }) => {
    const r = requireAdmin();
    r.setFavorite(video, Boolean(on));
    sendFavorites(r);
    return { favorites: r.favorites };
  }));

  // Claiming keeps this room's code and QR for next time. Free for now; the host key is the only proof of ownership.
  socket.on('room:claim', handle(() => {
    const r = requireAdmin();
    if (r.claimedAt) return { claimed: true };
    const claimed = [...rooms.values()].filter((x) => x.claimedAt);
    const ipHash = stats.hash(`ip:${clientIp(socket)}`);
    if (claimed.length >= MAX_CLAIMED) throw new Error('No more rooms can be kept right now. Please try again later.');
    if (claimed.filter((x) => x.tvIpHash === ipHash).length >= MAX_CLAIMED_PER_ADDRESS) {
      throw new Error(`You already keep ${MAX_CLAIMED_PER_ADDRESS} rooms from this network. Release one to keep this.`);
    }
    r.claimedAt = Date.now();
    r.tvIpHash ||= ipHash;
    broadcast(r);
    return { claimed: true };
  }));
  socket.on('room:unclaim', handle(() => {
    const r = requireAdmin();
    r.claimedAt = null;
    r.resting = false;
    broadcast(r);
    return { claimed: false };
  }));
  // A fresh QR code: the old one stops working for new phones when "scan to join" is on.
  socket.on('room:rotate', handle(() => {
    const r = requireAdmin();
    const joinToken = r.rotateJoinToken();
    for (const id of io.sockets.adapter.rooms.get(r.code) ?? []) {
      const s = io.sockets.sockets.get(id);
      if (s?.data.admin) s.emit('room:token', { joinToken });
    }
    broadcast(r);
    return { joinToken };
  }));

  // A TV page that hasn't started yet offers itself as a screen for a party started on a phone ({ off: true } withdraws).
  socket.on('screen:offer', handle(({ off } = {}) => {
    if (off) {
      dropScreenCode(socket);
      return {};
    }
    const now = Date.now();
    for (const [c, v] of screenCodes) if (v.expires < now) screenCodes.delete(c);
    let screenCode = socket.data.screenCode;
    if (!screenCode) {
      if (screenCodes.size >= MAX_SCREEN_CODES) throw new Error('Too many screens waiting right now. Try again in a bit.');
      do screenCode = String(randomInt(0, 1_000_000)).padStart(6, '0'); while (screenCodes.has(screenCode));
      socket.data.screenCode = screenCode;
    }
    screenCodes.set(screenCode, { socketId: socket.id, expires: now + SCREEN_CODE_MS });
    return { screenCode };
  }));

  // The host's phone sends its party to the screen showing this code. Wrong codes count as failed joins (guessing).
  socket.on('screen:link', handle(guardJoin('screen:link', ({ screenCode }) => {
    const r = requireAdmin();
    const entry = screenCodes.get(String(screenCode ?? '').replace(/\D/g, ''));
    const target = entry && entry.expires > Date.now() && io.sockets.sockets.get(entry.socketId);
    if (!target) throw new Error("No screen with that code. Check the code on the TV, or reload the TV page for a new one.");
    dropScreenCode(target);
    target.emit('screen:assign', { code: r.code, hostKey: r.hostKey });
    return {};
  })));

  // The TV page says whether it is really the singer screen right now (started, not handed to a Cast device).
  socket.on('screen:ready', ({ ready } = {}) => {
    if (role !== 'tv' || !room) return;
    if (ready) screenSockets.set(socket.id, room.code);
    else screenSockets.delete(socket.id);
    updateScreen(room);
  });

  socket.on('disconnect', () => {
    dropScreenCode(socket);
    presence.delete(socket.id);
    if (screenSockets.delete(socket.id) && room) updateScreen(room);
  });
});

mountAdmin({ app, io, getLive, getHistory: (opts) => stats.history(opts) });

setInterval(() => {
  const cutoff = Date.now() - ROOM_IDLE_MS;
  for (const [code, r] of rooms) {
    if (r.claimedAt) {
      // A claimed room outlives its parties: when one goes idle the room rests, and only lapses after months unused.
      if (r.lastActivity < Date.now() - CLAIM_LAPSE_MS) { rooms.delete(code); stats.endParty(code); }
      else if (r.lastActivity < cutoff && !r.resting && connected(code).tv === 0) { r.resetSession(); stats.endParty(code); }
    } else if (r.lastActivity < cutoff) { rooms.delete(code); stats.endParty(code); }
  }
  saveRooms(); // also drops expired parties from the saved file
}, 10 * 60 * 1000).unref();

await loadCache();
await stats.load();
await ratings.load();

// Bring back the parties a restart interrupted. Each TV and phone reconnects to its party by itself.
for (const r of await roomStore.load()) {
  rooms.set(r.code, r);
  if (!r.resting) stats.startParty({ code: r.code, hostKey: r.hostKey, ip: '' }); // resumes the party's stats record
}
roomStore.getRooms = () => [...rooms.values()];

// Save stats before a restart (deploys restart the app) so nothing from the last few seconds is lost.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await Promise.all([stats.save().catch(() => {}), roomStore.save().catch(() => {}), ratings.save().catch(() => {})]);
    process.exit(0);
  });
}
server.listen(PORT, () => {
  console.log(`\n🎤 karaokefun running`);
  console.log(`   TV screen:  http://localhost:${PORT}/host`);
  console.log(`   Phones join at ${publicBaseUrl()} (shown as a QR code on the TV)`);
  if (process.env.ADMIN_PASSWORD) console.log(`   Admin:      http://localhost:${PORT}/admin`);
  if (!hasApiKey()) console.log('   ⚠ No YOUTUBE_API_KEY set — search is off; people can still paste YouTube links.');
  console.log('');
});
