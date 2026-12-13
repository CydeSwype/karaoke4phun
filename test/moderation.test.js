import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, call, video } from './helpers.js';

const HOST_KEY = '0123456789abcdef';
let srv;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

let n = 0;
/** A fresh party with a TV, a host phone and a guest named Sam who has queued a song. */
async function party() {
  const code = String.fromCharCode(65 + (n % 26)) + String.fromCharCode(65 + Math.floor(n / 26)) + 'XX';
  n += 1;
  const tv = srv.connect();
  const opened = await call(tv, 'host:open', { code, hostKey: HOST_KEY });
  const join = async (id, name, extra = {}) => {
    const s = srv.connect();
    const res = await call(s, 'remote:join', { code, clientId: id, name, ...extra });
    return { s, res };
  };
  const host = (await join('host-client-0001', 'Host', { hostKey: HOST_KEY })).s;
  const sam = (await join('sam-client-00001', 'Sam')).s;
  await call(sam, 'song:add', { video: video(1) });
  return { code, tv, host, sam, join, joinToken: opened.joinToken };
}

test('the host can rename a guest, and the guest cannot undo it', async () => {
  const { code, host, sam, join } = await party();
  const renamed = new Promise((resolve) => sam.once('me:renamed', resolve));
  assert.equal((await call(sam, 'admin:rename', { singerId: 'sam-client-00001', name: 'Hacker' })).ok, false); // not the host
  assert.equal((await call(host, 'admin:rename', { singerId: 'sam-client-00001', name: '  ' })).ok, false); // empty
  assert.equal((await call(host, 'admin:rename', { singerId: 'sam-client-00001', name: 'Samantha' })).ok, true);
  assert.deepEqual(await renamed, { name: 'Samantha' });
  // The phone reconnects still calling itself Sam: the server keeps the host's choice.
  const again = await join('sam-client-00001', 'Sam');
  assert.equal(again.res.name, 'Samantha');
  assert.ok(code);
});

test('scan to join: new phones need the QR token, people already in can reconnect, the host is exempt', async () => {
  const { code, host, join, joinToken } = await party();
  assert.match(joinToken, /^[a-f0-9]{10}$/);
  assert.equal((await call(host, 'admin:display', { scanToJoin: true })).ok, true);
  assert.equal((await join('late-client-0001', 'Late')).res.ok, false);
  assert.equal((await join('late-client-0001', 'Late', { joinToken: 'ffffffffff' })).res.ok, false);
  assert.equal((await join('late-client-0001', 'Late', { joinToken })).res.ok, true);
  assert.equal((await join('late-client-0001', 'Late')).res.ok, true); // already admitted
  assert.equal((await join('sam-client-00001', 'Sam')).res.ok, true); // was in before the switch
  assert.equal((await join('host-client-0001', 'Host', { hostKey: HOST_KEY })).res.ok, true);
  await call(host, 'admin:display', { scanToJoin: false });
  assert.equal((await join('open-client-0001', 'Open')).res.ok, true);
  assert.ok(code);
});

test('kick removes a guest and their songs; ban keeps them out until unbanned', async () => {
  const { code, host, sam, join } = await party();
  assert.equal((await call(sam, 'admin:kick', { singerId: 'sam-client-00001' })).ok, false); // not the host
  assert.equal((await call(host, 'admin:kick', { singerId: 'host-client-0001' })).ok, false); // can't remove the host

  const kicked = new Promise((resolve) => sam.once('room:kicked', resolve));
  const res = await call(host, 'admin:kick', { singerId: 'sam-client-00001', ban: true });
  assert.deepEqual(res, { ok: true, banned: true });
  assert.deepEqual(await kicked, { banned: true });

  const probe = srv.connect();
  const hostView = new Promise((resolve) => probe.once('room:state', resolve));
  await call(probe, 'audience:join', { code });
  const state = await hostView;
  assert.ok(!state.singers.some((s) => s.id === 'sam-client-00001'));
  assert.equal(state.upcoming.length + (state.nowPlaying ? 1 : 0), 0); // Sam's song is gone

  assert.equal((await join('sam-client-00001', 'Sam')).res.ok, false);
  const { bans } = await call(host, 'admin:bans');
  assert.equal(bans.length, 1);
  assert.equal(bans[0].name, 'Sam');
  assert.ok(bans[0].minutesLeft > 0 && bans[0].minutesLeft <= 180); // a few hours at most
  assert.equal(bans[0].networkToo, false); // Sam shares the host's address here, so only the device is blocked

  assert.equal((await call(host, 'admin:unban', { banId: bans[0].id })).ok, true);
  assert.equal((await join('sam-client-00001', 'Sam')).res.ok, true);
});

test('kick without a ban lets the person come back', async () => {
  const { host, join } = await party();
  assert.equal((await call(host, 'admin:kick', { singerId: 'sam-client-00001' })).banned, false);
  assert.equal((await join('sam-client-00001', 'Sam')).res.ok, true);
});

test('the audience screen only learns the join token if it already had it (so its QR works under scan to join)', async () => {
  const { code, joinToken } = await party();
  const plain = await call(srv.connect(), 'audience:join', { code });
  assert.equal(plain.ok, true);
  assert.equal(plain.joinToken, undefined);
  const wrong = await call(srv.connect(), 'audience:join', { code, joinToken: 'ffffffffff' });
  assert.equal(wrong.joinToken, undefined);
  const right = await call(srv.connect(), 'audience:join', { code, joinToken });
  assert.equal(right.joinToken, joinToken);
});

test('the room knows whether a singer screen is connected, and drops stale playback when it goes', async () => {
  const { tv, sam } = await party();
  const next = (pred) => new Promise((resolve) => {
    const on = (s) => { if (pred(s)) { sam.off('room:state', on); resolve(s); } };
    sam.on('room:state', on);
  });
  // A phone claiming to be a screen is ignored; only the TV counts.
  sam.emit('screen:ready', { ready: true });
  const within = (p, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out: ${what}`)), 3000))]);
  const online = next((s) => s.screenOnline === true);
  tv.emit('screen:ready', { ready: true });
  assert.equal((await within(online, 'screen online')).screenOnline, true);
  tv.emit('player:status', { entryId: 'x', videoId: 'y', playing: true, time: 5 });
  const offline = next((s) => s.screenOnline === false);
  const stopped = new Promise((resolve) => {
    const on = (st) => { if (!st.playing) { sam.off('player:status', on); resolve(st); } };
    sam.on('player:status', on);
  });
  tv.emit('screen:ready', { ready: false });
  assert.equal((await within(offline, 'screen offline')).screenOnline, false);
  assert.equal((await within(stopped, 'playback stopped')).playing, false);
});

test('too many failed join attempts from one address are blocked, even with a right answer', async () => {
  const { code } = await party();
  const s = srv.connect();
  let last;
  for (let i = 0; i < 25; i += 1) last = await call(s, 'remote:join', { code: 'ZZZZ', clientId: `guess-client-${String(i).padStart(4, '0')}`, name: 'x' });
  assert.equal(last.ok, false);
  assert.match(last.error, /Too many tries/);
  const good = await call(s, 'remote:join', { code, clientId: 'real-client-00001', name: 'Real' });
  assert.equal(good.ok, false);
  assert.match(good.error, /Too many tries/);
});
