import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, CLAIM_LAPSE_MS } from '../server/room.js';
import { RoomStore } from '../server/roomStore.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer, call } from './helpers.js';

const KEY = '0123456789abcdef';

test('resting a kept room clears the party but keeps the room, and survives saving', () => {
  const r = new Room('KEEP', KEY);
  r.claimedAt = Date.now();
  r.upsertSinger('guest-one-1234', 'Sam');
  const token = r.joinToken;
  r.display.scanToJoin = true;
  r.resetSession();
  assert.equal(r.singers.size, 0);
  assert.equal(r.resting, true);
  assert.equal(r.joinToken, token, 'the QR stays the same');
  assert.equal(r.display.scanToJoin, true, 'settings stay');
  const back = Room.fromJSON(JSON.parse(JSON.stringify(r)));
  assert.equal(back.resting, true);
  assert.ok(back.claimedAt);
  assert.notEqual(r.rotateJoinToken(), token);
});

test('kept rooms are loaded for months; ordinary parties only for the idle window', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'k4p-claim-'));
  const file = path.join(dir, 'rooms.json');
  const now = Date.now();
  const kept = new Room('KEEP', KEY);
  kept.claimedAt = now - 1000;
  kept.lastActivity = now - 30 * 24 * 3600_000;
  const lapsed = new Room('OLDK', 'abcdef0123456789');
  lapsed.claimedAt = now - 1000;
  lapsed.lastActivity = now - CLAIM_LAPSE_MS - 1000;
  const plain = new Room('PLAN', '1111111111111111');
  plain.lastActivity = now - 30 * 24 * 3600_000;
  await writeFile(file, JSON.stringify({ rooms: [kept, lapsed, plain] }));
  const loaded = await new RoomStore({ file, idleMs: 12 * 3600_000 }).load();
  assert.deepEqual(loaded.map((r) => r.code), ['KEEP']);
});

test('keeping a room over the wire: claim, rotate and release are host-only', async () => {
  const srv = await startServer();
  try {
    const tv = srv.connect();
    const opened = await call(tv, 'host:open', { code: 'KEEP', hostKey: KEY });
    const guest = srv.connect();
    assert.equal((await call(guest, 'room:claim')).ok, false);
    assert.equal((await call(tv, 'room:claim')).claimed, true);
    const rotated = await call(tv, 'room:rotate');
    assert.notEqual(rotated.joinToken, opened.joinToken);
    assert.equal((await call(tv, 'room:unclaim')).claimed, false);
  } finally {
    await srv.stop();
  }
});

test('a rested kept room makes guests wait, and opens when the host comes back', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'kf-claim-'));
  const rested = new Room('KEEP', KEY);
  rested.claimedAt = Date.now();
  rested.resetSession();
  await writeFile(path.join(dataDir, 'rooms.json'), JSON.stringify({ rooms: [rested] }));
  const srv = await startServer({ dataDir });
  try {
    const guest = srv.connect();
    const early = await call(guest, 'remote:join', { code: 'KEEP', clientId: 'guest-client-001', name: 'Sam' });
    assert.equal(early.ok, false);
    assert.equal(early.notStarted, true);
    const tv = srv.connect();
    const opened = await call(tv, 'host:open', { code: 'KEEP', hostKey: KEY });
    assert.equal(opened.claimed, true);
    const joined = await call(guest, 'remote:join', { code: 'KEEP', clientId: 'guest-client-001', name: 'Sam' });
    assert.equal(joined.ok, true);
  } finally {
    await srv.stop();
  }
});

test('favorites are host-only, kept with the room through a reset, and capped', async () => {
  const r = new Room('FAVS', KEY);
  const v = (n) => ({ videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, channel: 'C', duration: 200 });
  r.setFavorite(v(1), true);
  r.setFavorite(v(2), true);
  r.setFavorite(v(1), true); // again: moves to the top, no duplicate
  assert.deepEqual(r.favorites.map((f) => f.title), ['Song 1', 'Song 2']);
  r.resetSession();
  assert.equal(r.favorites.length, 2, 'a rested room keeps its favorites');
  assert.equal(Room.fromJSON(JSON.parse(JSON.stringify(r))).favorites.length, 2);
  r.setFavorite(v(2), false);
  assert.equal(r.favorites.length, 1);
  assert.throws(() => r.setFavorite({ videoId: 'bad' }, true), /Invalid video/);

  const srv = await startServer();
  try {
    const tv = srv.connect();
    await call(tv, 'host:open', { code: 'FAVS', hostKey: KEY });
    const guest = srv.connect();
    await call(guest, 'remote:join', { code: 'FAVS', clientId: 'guest-client-001', name: 'Sam' });
    assert.equal((await call(guest, 'favorite:set', { video: v(1), on: true })).ok, false);
    assert.equal((await call(guest, 'favorite:list')).ok, false);
    const pushed = new Promise((res) => tv.once('room:favorites', res));
    const res = await call(tv, 'favorite:set', { video: v(1), on: true });
    assert.equal(res.favorites.length, 1);
    assert.equal((await pushed).favorites[0].videoId, v(1).videoId);
    assert.equal((await call(tv, 'favorite:list')).favorites.length, 1);
  } finally {
    await srv.stop();
  }
});
