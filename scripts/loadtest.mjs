// Load test: starts 10 parties and joins 300 phones (30 each) over about 3 minutes, each adding one song,
// then holds every connection for a minute and prints connect, join and add-song times.
//
//   node scripts/loadtest.mjs                         # against a local server on port 3000
//   node scripts/loadtest.mjs https://karaokefun.app  # against the live site
//
// It never searches YouTube, so it uses no API quota. Joins are paced under the per-address join limit, but the
// 10 parties count against this address's new-party limit (30 an hour), and they show in the admin stats.
// The fake parties sit idle until the server drops them after about 12 hours.
import { io } from 'socket.io-client';
const URL = process.argv[2] || 'http://localhost:3000';
const PARTIES = 10, PHONES_PER = 30, JOIN_GAP_MS = 560, HOLD_MS = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = { connectMs: [], joinMs: [], addMs: [], errors: {}, states: 0, httpMs: [] };
const err = (k) => { stats.errors[k] = (stats.errors[k] || 0) + 1; };
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
const sockets = [];
function connect() {
  return new Promise((resolve) => {
    const t = Date.now();
    const s = io(URL, { transports: ['websocket'], reconnection: false, timeout: 15000 });
    s.on('connect', () => { stats.connectMs.push(Date.now() - t); resolve(s); });
    s.on('connect_error', (e) => { err('connect:' + e.message); resolve(null); });
    s.on('room:state', () => { stats.states++; });
    sockets.push(s);
  });
}
const call = (s, ev, payload) => new Promise((resolve) => {
  const t = Date.now();
  const to = setTimeout(() => resolve({ ok: false, error: 'ack timeout', ms: Date.now() - t }), 15000);
  s.emit(ev, payload, (res) => { clearTimeout(to); resolve({ ...res, ms: Date.now() - t }); });
});
let httpRunning = true;
(async () => { while (httpRunning) { const t = Date.now(); try { const r = await fetch(URL + '/'); await r.text(); stats.httpMs.push(Date.now() - t); if (!r.ok) err('http:' + r.status); } catch (e) { err('http:' + e.message); } await sleep(2000); } })();
const start = Date.now();
const parties = [];
for (let i = 0; i < PARTIES; i++) {
  const s = await connect(); if (!s) continue;
  const r = await call(s, 'host:open', {});
  if (r.ok) parties.push(r.code); else err('host:' + r.error);
  await sleep(500);
}
console.log('parties', parties.length, parties.join(','));
const run = id => async (code, n) => {
  const s = await connect(); if (!s) return;
  const j = await call(s, 'remote:join', { code, clientId: 'loadtest-' + id, name: 'Load test ' + n });
  if (!j.ok) return err('join:' + j.error);
  stats.joinMs.push(j.ms);
  const a = await call(s, 'song:add', { video: { videoId: 'dQw4w9WgXcQ', title: 'Load test song', channel: 'Load test', duration: 200 } });
  if (!a.ok) return err('add:' + a.error);
  stats.addMs.push(a.ms);
};
const tasks = [];
let n = 0;
for (let k = 0; k < PHONES_PER; k++) for (const code of parties) {
  n++;
  const id = Math.random().toString(36).slice(2, 12) + n;
  tasks.push(run(id)(code, n));
  await sleep(JOIN_GAP_MS);
}
await Promise.all(tasks);
console.log('all joined after', Math.round((Date.now() - start) / 1000), 's; holding', HOLD_MS / 1000, 's');
const connectedNow = () => sockets.filter((s) => s.connected).length;
await sleep(HOLD_MS);
const stillUp = connectedNow();
httpRunning = false;
for (const s of sockets) s.close();
console.log(JSON.stringify({
  durationSec: Math.round((Date.now() - start) / 1000), sockets: sockets.length, stillConnectedAtEnd: stillUp,
  joins: stats.joinMs.length, songsAdded: stats.addMs.length, roomStateEvents: stats.states,
  connectMs: { p50: pct(stats.connectMs, .5), p95: pct(stats.connectMs, .95), max: pct(stats.connectMs, 1) },
  joinAckMs: { p50: pct(stats.joinMs, .5), p95: pct(stats.joinMs, .95), max: pct(stats.joinMs, 1) },
  addAckMs: { p50: pct(stats.addMs, .5), p95: pct(stats.addMs, .95), max: pct(stats.addMs, 1) },
  homePageMs: { n: stats.httpMs.length, p50: pct(stats.httpMs, .5), p95: pct(stats.httpMs, .95), max: pct(stats.httpMs, 1) },
  errors: stats.errors,
}, null, 2));
process.exit(0);
