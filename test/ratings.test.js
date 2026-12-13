import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ratings, rankByRating } from '../server/ratings.js';
import { startServer, call } from './helpers.js';

const V = (n) => `vid${String(n).padStart(8, '0')}`; // 11 characters, like a YouTube id

test('everything starts neutral; one vote per host, which they can change or take back', () => {
  const r = new Ratings({ file: '/nonexistent/ratings.json' });
  assert.deepEqual(r.summary(V(1)), { up: 0, down: 0, score: 0 });
  r.vote(V(1), 'host-aaaaaaaa', 1);
  r.vote(V(1), 'host-aaaaaaaa', 1); // same host again: still one vote
  assert.equal(r.summary(V(1)).score, 1);
  r.vote(V(1), 'host-bbbbbbbb', -1);
  assert.deepEqual(r.summary(V(1)), { up: 1, down: 1, score: 0 });
  r.vote(V(1), 'host-aaaaaaaa', -1); // changed their mind
  assert.deepEqual(r.summary(V(1)), { up: 0, down: 2, score: -2 });
  r.vote(V(1), 'host-aaaaaaaa', 0);
  r.vote(V(1), 'host-bbbbbbbb', 0);
  assert.deepEqual(r.summary(V(1)), { up: 0, down: 0, score: 0 });
  assert.equal(r.votes.size, 0, 'a video with no votes is forgotten');
  assert.throws(() => r.vote('short', 'host-aaaaaaaa', 1), /Bad video id/);
});

test('search results are ranked by score, and unrated ones keep their order', () => {
  const r = new Ratings({ file: '/nonexistent/ratings.json' });
  r.vote(V(3), 'host-aaaaaaaa', 1);
  r.vote(V(2), 'host-aaaaaaaa', -1);
  const ranked = rankByRating([1, 2, 3, 4].map((n) => ({ videoId: V(n), title: `t${n}` })), r);
  assert.deepEqual(ranked.map((x) => x.videoId), [V(3), V(1), V(4), V(2)]);
  assert.equal(ranked[0].rating.score, 1);
  assert.equal(ranked[3].rating.score, -1);
});

test('votes survive a restart and hold no raw voter ids', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'k4p-ratings-'));
  const file = path.join(dir, 'ratings.json');
  const a = new Ratings({ file });
  a.vote(V(1), 'host-secret-id', 1);
  await a.save();
  assert.ok(!(await readFile(file, 'utf8')).includes('host-secret-id'));
  const b = new Ratings({ file });
  await b.load();
  assert.equal(b.summary(V(1)).score, 1);
  assert.deepEqual(b.mine([V(1), V(2)], 'host-secret-id'), { [V(1)]: 1 });
  assert.deepEqual(b.mine([V(1)], 'somebody-else-1'), {});
});

test('only hosts can vote, and the vote shows up in what they have rated', async () => {
  const srv = await startServer();
  try {
    const code = 'RATE';
    const key = '0123456789abcdef';
    await call(srv.connect(), 'host:open', { code, hostKey: key });
    const host = srv.connect();
    await call(host, 'remote:join', { code, clientId: 'host-client-0001', name: 'Host', hostKey: key });
    const guest = srv.connect();
    await call(guest, 'remote:join', { code, clientId: 'guest-client-001', name: 'Guest' });

    assert.equal((await call(guest, 'song:rate', { videoId: V(1), value: 1 })).ok, false);
    const up = await call(host, 'song:rate', { videoId: V(1), value: 1 });
    assert.equal(up.ok, true);
    assert.equal(up.score, 1);
    assert.equal((await call(host, 'song:rate', { videoId: 'nope', value: 1 })).ok, false);
    const mine = await call(host, 'song:myratings', { videoIds: [V(1), V(2)] });
    assert.deepEqual(mine.mine, { [V(1)]: 1 });
    const down = await call(host, 'song:rate', { videoId: V(1), value: -1 }); // same host flips it
    assert.equal(down.score, -1);
  } finally {
    srv.stop();
  }
});
