import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { Room, makeRoomCode, isHostKey } from './room.js';
import { createLimiter, limitRequests } from './ratelimit.js';
import { search, lookup, parseVideoId, loadCache, hasApiKey, setApiCallHook } from './youtube.js';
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

/** The visitor's address for a socket, honouring the proxy's X-Forwarded-For when TRUST_PROXY is set. */
function clientIp(socket) {
  const hops = Number(TRUST_PROXY);
  const forwarded = String(socket.handshake.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (hops > 0 && forwarded.length) return forwarded[Math.max(0, forwarded.length - hops)];
  return socket.handshake.address;
}
const rooms = new Map();
const stats = new Stats();
setApiCallHook((endpoint) => stats.count(endpoint === 'search' ? 'apiSearches' : 'apiLookups'));

// Who is connected to which party right now: socket id -> { code, role }.
const presence = new Map();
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
const newRoomLimiter = createLimiter({ windowMs: 60 * 60_000, max: 10 });
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.resolve('public'), { extensions: ['html'] }));
app.get('/r/:code', (_req, res) => res.sendFile(path.resolve('public/remote.html')));
app.get('/console/:code', (_req, res) => res.sendFile(path.resolve('public/console.html')));
app.get('/a/:code', (_req, res) => res.sendFile(path.resolve('public/audience.html')));
// The Google Cast receiver is the TV screen, running on the Google TV itself.
app.get('/cast', (_req, res) => res.sendFile(path.resolve('public/host.html')));

app.get('/api/config', (_req, res) => res.json({ baseUrl: publicBaseUrl(), searchEnabled: hasApiKey() }));

app.get('/api/qr', limitRequests(qrLimiter, () => stats.count('rateLimited')), async (req, res) => {
  const url = String(req.query.url ?? '').slice(0, 300);
  if (!/^https?:\/\//.test(url)) return res.status(400).end();
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').set('Cache-Control', 'max-age=3600').send(svg);
});

app.get('/api/search', limitRequests(searchLimiter, () => stats.count('rateLimited')), async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 150);
  if (!q) return res.json({ results: [] });
  stats.count('searches');
  try {
    const id = parseVideoId(q);
    const results = id ? [await lookup(id)] : await search(q, { karaoke: req.query.karaoke !== '0' });
    res.json({ results });
  } catch (err) {
    res.status(err.status ?? 500).json({ error: err.message });
  }
});

// ---- realtime -------------------------------------------------------------

function broadcast(room) {
  io.to(room.code).emit('room:state', room.snapshot());
  noteActivity(room);
}

const songsPlayed = (room) => [...room.singers.values()].reduce((n, s) => n + s.sung, 0);
function noteActivity(room) {
  stats.sync(room.code, { songsPlayed: songsPlayed(room), remotesNow: connected(room.code).remotes });
}

/** Everything the admin page shows live. */
function getLive(tzMinutes) {
  const now = Date.now();
  const list = [...rooms.values()].map((r) => {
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
    },
    today: stats.today(tzMinutes),
  };
}

/** Wraps a socket handler so thrown errors go back to the caller instead of crashing. */
const handle = (fn) => async (payload, ack) => {
  const reply = typeof ack === 'function' ? ack : () => {};
  try {
    reply({ ok: true, ...(await fn(payload ?? {})) });
  } catch (err) {
    reply({ ok: false, error: err.message });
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

  socket.on('host:open', handle(({ code, hostKey, strict }) => {
    // Reopen the TV's previous party if it proves it owns it (hostKey). After a server restart,
    // recreate it under the same code and key so phones, including the host's, keep working.
    // strict: the host typed this code, so say if it's taken instead of picking another one.
    const wanted = String(code ?? '').toUpperCase();
    const existing = rooms.get(wanted);
    if (strict && !/^[A-Z]{4}$/.test(wanted)) throw new Error('A party code is 4 letters');
    if (strict && existing && existing.hostKey !== hostKey) throw new Error(`Party ${wanted} is already running on another TV. Pick a different code.`);
    if (existing && existing.hostKey === hostKey) room = existing;
    else {
      if (rooms.size >= MAX_ROOMS || !newRoomLimiter.hit(clientIp(socket))) {
        stats.count('partiesBlocked');
        throw new Error('Too many new parties right now. Try again in a bit.');
      }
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
    room.touch();
    socket.emit('room:state', room.snapshot());
    return { code: room.code, hostKey: room.hostKey };
  }));

  socket.on('remote:join', handle(({ code, clientId: id, name, hostKey }) => {
    const r = rooms.get(String(code ?? '').toUpperCase());
    if (!r) throw new Error('No party with that code — check the code on the TV');
    if (!/^[\w-]{8,64}$/.test(String(id))) throw new Error('Bad client id');
    room = r;
    role = 'remote';
    clientId = id;
    isAdmin = Boolean(hostKey) && hostKey === r.hostKey;
    const singer = room.upsertSinger(clientId, name);
    presence.set(socket.id, { code: room.code, role });
    stats.join(room.code, clientId);
    socket.join(room.code);
    broadcast(room);
    if (room.playback) socket.emit('player:status', room.playback);
    return { name: singer.name, isAdmin };
  }));

  // The host's laptop console: all the host tools, but it isn't a singer itself.
  socket.on('console:join', handle(({ code, hostKey }) => {
    const r = rooms.get(String(code ?? '').toUpperCase());
    if (!r) throw new Error('No party with that code. Is the TV page open?');
    if (!hostKey || hostKey !== r.hostKey) throw new Error('That host link is out of date. Open the console again from the TV page.');
    room = r;
    role = 'console';
    isAdmin = true;
    presence.set(socket.id, { code: room.code, role });
    socket.join(room.code);
    socket.emit('room:state', room.snapshot());
    if (room.playback) socket.emit('player:status', { ...room.playback, age: (Date.now() - room.playback.at) / 1000 });
    return { code: room.code };
  }));

  socket.on('audience:join', handle(({ code }) => {
    const r = rooms.get(String(code ?? '').toUpperCase());
    if (!r) throw new Error('No party with that code');
    room = r;
    role = 'audience';
    presence.set(socket.id, { code: room.code, role });
    socket.join(room.code);
    socket.emit('room:state', room.snapshot());
    // age lets the audience screen work out where the video is now, not when this was reported.
    if (room.playback) socket.emit('player:status', { ...room.playback, age: (Date.now() - room.playback.at) / 1000 });
    return { code: room.code };
  }));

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
    const entry = r.addSong(singerId, video);
    stats.songAdded(r.code);
    const startNow = !r.nowPlaying;
    if (startNow) r.advance();
    broadcast(r);
    const position = startNow ? 0 : r.upcoming().findIndex((e) => e.id === entry.id) + 1;
    return { position, singerName: r.singers.get(singerId).name };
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

  socket.on('admin:fair', handle(() => {
    const r = requireAdmin();
    r.useFairOrder();
    broadcast(r);
  }));

  socket.on('admin:display', handle(({ sidebar, music, control }) => {
    const r = requireAdmin();
    // Only change the settings that were sent.
    if (sidebar !== undefined) r.display = { ...r.display, sidebar: Boolean(sidebar) };
    if (music !== undefined) r.display = { ...r.display, music: Boolean(music) };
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

  socket.on('disconnect', () => presence.delete(socket.id));
});

mountAdmin({ app, io, getLive, getHistory: (opts) => stats.history(opts) });

setInterval(() => {
  const cutoff = Date.now() - ROOM_IDLE_MS;
  for (const [code, r] of rooms) if (r.lastActivity < cutoff) { rooms.delete(code); stats.endParty(code); }
}, 10 * 60 * 1000).unref();

await loadCache();
await stats.load();

// Save stats before a restart (deploys restart the app) so nothing from the last few seconds is lost.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await stats.save().catch(() => {});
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
