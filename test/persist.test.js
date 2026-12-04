import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer, call, video } from './helpers.js';
import { Room } from '../server/room.js';
import { RoomStore } from '../server/roomStore.js';

const HOST_KEY = 'fedcba9876543210';

test('a restart keeps the party: queue, singers, settings and bans survive', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'kf-persist-'));
  let srv = await startServer({ dataDir });
  const tv = srv.connect();
  const { joinToken } = await call(tv, 'host:open', { code: 'KEEP', hostKey: HOST_KEY });
  const host = srv.connect();
  await call(host, 'remote:join', { code: 'KEEP', clientId: 'host-client-0001', name: 'Host', hostKey: HOST_KEY });
  const sam = srv.connect();
  await call(sam, 'remote:join', { code: 'KEEP', clientId: 'sam-client-00001', name: 'Sam' });
  for (const i of [1, 2, 3]) await call(sam, 'song:add', { video: video(i) });
  await call(host, 'admin:display', { music: false, scanToJoin: true });
  await call(host, 'admin:rename', { singerId: 'sam-client-00001', name: 'Samantha' });
  const bob = srv.connect();
  await call(bob, 'remote:join', { code: 'KEEP', clientId: 'bob-client-00001', name: 'Bob', joinToken });
  await call(host, 'admin:kick', { singerId: 'bob-client-00001', ban: true });

  await srv.stop('SIGTERM'); // a deploy: the server saves on the way out

  srv = await startServer({ dataDir });
  const tv2 = srv.connect();
  const state = new Promise((resolve) => tv2.once('room:state', resolve));
  const reopened = await call(tv2, 'host:open', { code: 'KEEP', hostKey: HOST_KEY });
  const s = await state;
  assert.equal(reopened.code, 'KEEP');
  assert.equal(reopened.joinToken, joinToken); // the QR code on the TV still works
  assert.equal(s.nowPlaying.title, 'Song 1');
  assert.equal(s.upcoming.length, 2);
  assert.equal(s.nowPlaying.singerName, 'Samantha');
  assert.equal(s.display.music, false);
  assert.equal(s.display.scanToJoin, true);

  // The banned device is still banned; a returning singer reconnects without the token.
  const bob2 = srv.connect();
  assert.equal((await call(bob2, 'remote:join', { code: 'KEEP', clientId: 'bob-client-00001', name: 'Bob', joinToken })).ok, false);
  const sam2 = srv.connect();
  assert.equal((await call(sam2, 'remote:join', { code: 'KEEP', clientId: 'sam-client-00001', name: 'Sam' })).ok, true);
  await srv.stop();
});

test('saved parties idle for too long are not brought back, and the file holds no raw addresses', async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'kf-store-')), 'rooms.json');
  const fresh = new Room('NEWW', HOST_KEY);
  fresh.upsertSinger('a-client-0001', 'Ann');
  const stale = new Room('OLDD', HOST_KEY);
  stale.lastActivity = Date.now() - 13 * 3600_000;
  const store = new RoomStore({ file, idleMs: 12 * 3600_000 });
  store.getRooms = () => [fresh, stale];
  await store.save();
  const loaded = await store.load();
  assert.deepEqual(loaded.map((r) => r.code), ['NEWW']);
  assert.equal(loaded[0].singers.get('a-client-0001').name, 'Ann');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /\d+\.\d+\.\d+\.\d+/);
  assert.deepEqual(await new RoomStore({ file: file + '.missing', idleMs: 1 }).load(), []);
});
