import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, jokeScore, AVG_SONG_SEC, CHANGEOVER_SEC, HISTORY_MAX } from '../server/room.js';
import { startServer, call } from './helpers.js';

const song = (n, duration = null) => ({ videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, duration });

function party(...names) {
  const room = new Room('TEST');
  room.screenOnline = true;
  for (const n of names) room.upsertSinger(n, n);
  return room;
}

/** Pretends the TV reported `time` seconds into the current song, `ago` ms before `now`. */
function played(room, time, { now = Date.now(), playing = true } = {}) {
  room.playback = { entryId: room.nowPlaying.id, videoId: room.nowPlaying.videoId, playing, time, at: now };
}

// ---- wait-time estimate ---------------------------------------------------------------

test('wait times add up what is left of the current song and the songs ahead', () => {
  const room = party('A', 'B', 'C');
  room.addSong('A', song(1, 200));
  room.addSong('B', song(2, 180));
  room.addSong('C', song(3, 240));
  room.advance(); // A sings
  const now = Date.now();
  played(room, 50, { now });
  const waits = room.waitTimes(now);
  const [b, c] = room.upcoming();
  assert.equal(waits.get(b.id), 150 + CHANGEOVER_SEC);
  assert.equal(waits.get(c.id), 150 + CHANGEOVER_SEC + 180 + CHANGEOVER_SEC);
});

test('songs with no known length count as an average song', () => {
  const room = party('A', 'B');
  room.addSong('A', song(1)); // pasted link: no length
  room.addSong('B', song(2));
  room.advance();
  played(room, 0);
  const [b] = room.upcoming();
  assert.equal(room.waitTimes().get(b.id), AVG_SONG_SEC + CHANGEOVER_SEC);
});

test('the estimate keeps counting down while the song plays, but not while it is paused', () => {
  const room = party('A', 'B');
  room.addSong('A', song(1, 300));
  room.addSong('B', song(2, 200));
  room.advance();
  const [b] = room.upcoming();
  const t0 = 1_000_000;
  played(room, 100, { now: t0 });
  assert.equal(room.waitTimes(t0 + 60_000).get(b.id), 300 - 160 + CHANGEOVER_SEC);
  played(room, 100, { now: t0, playing: false });
  assert.equal(room.waitTimes(t0 + 60_000).get(b.id), 300 - 100 + CHANGEOVER_SEC);
});

test('no estimates while there is no singer screen, since nothing plays', () => {
  const room = party('A', 'B');
  room.addSong('A', song(1, 200));
  room.addSong('B', song(2, 200));
  room.advance();
  room.screenOnline = false;
  assert.equal(room.waitTimes().size, 0);
  assert.equal(room.snapshot().upcoming[0].waitSec, null);
});

test('the queue sent to phones carries each song’s wait', () => {
  const room = party('A', 'B');
  room.addSong('A', song(1, 200));
  room.addSong('B', song(2, 200));
  room.advance();
  played(room, 0);
  assert.equal(room.snapshot().upcoming[0].waitSec, 200 + CHANGEOVER_SEC);
});

// ---- song length limit ---------------------------------------------------------------

test('with a limit set, guests cannot add or swap in songs that are too long', () => {
  const room = party('A');
  room.display.maxSongMin = 6;
  assert.throws(() => room.addSong('A', song(1, 6 * 60 + 1)), /6:01 long.*limit of 6 minutes/);
  const ok = room.addSong('A', song(2, 6 * 60));
  room.addSong('A', song(3, 100));
  assert.throws(() => room.replaceSong(room.pending[1].id, song(4, 9 * 60), { singerId: 'A' }), /limit/);
  assert.ok(ok);
});

test('the host can still add long songs, and songs with no known length get through', () => {
  const room = party('A');
  room.display.maxSongMin = 5;
  assert.ok(room.addSong('A', song(1, 20 * 60), { isHost: true }));
  assert.ok(room.addSong('A', song(2)));
});

test('no limit by default', () => {
  const room = party('A');
  assert.ok(room.addSong('A', song(1, 30 * 60)));
});

// ---- joke score -------------------------------------------------------------------------

test('joke scores stay between 60 and 100 and come with a line', () => {
  for (const r of [0, 0.25, 0.5, 0.999]) {
    const { score, line } = jokeScore(() => r);
    assert.ok(score >= 60 && score <= 100, `score ${score}`);
    assert.equal(typeof line, 'string');
  }
  assert.equal(jokeScore(() => 0).score, 100);
});

test('a song gets a score once it has been sung for a while, not when skipped straight away', () => {
  const room = party('A', 'B');
  room.addSong('A', song(1, 200));
  room.addSong('B', song(2, 200));
  room.addSong('A', song(3, 200));
  room.advance();
  played(room, 120);
  room.advance(); // A sang most of it
  assert.equal(typeof room.history[0].score, 'number');
  assert.equal(room.history[0].playedSec, 120);
  played(room, 5);
  room.advance(); // B skipped after 5 seconds
  assert.equal(room.history[0].score, undefined);
});

test('the host can turn scores off', () => {
  const room = party('A');
  room.display.scores = false;
  room.addSong('A', song(1, 200));
  room.advance();
  played(room, 150);
  room.advance();
  assert.equal(room.history[0].score, undefined);
});

// ---- night recap --------------------------------------------------------------------------

test('the recap lists songs oldest first with totals per singer', () => {
  const room = party('Ann', 'Bo');
  room.addSong('Ann', song(1, 200));
  room.addSong('Bo', song(2, 180));
  room.addSong('Ann', song(3, 240));
  room.advance();
  for (const sec of [200, 180, 240]) {
    played(room, sec);
    room.advance({ random: () => 0 }); // every score is 100
  }
  const r = room.recap();
  assert.deepEqual(r.songs.map((s) => `${s.singerName}:${s.title}`), ['Ann:Song 1', 'Bo:Song 2', 'Ann:Song 3']);
  assert.deepEqual(r.singers.map((s) => [s.name, s.songs, s.seconds, s.bestScore]), [['Ann', 2, 440, 100], ['Bo', 1, 180, 100]]);
  assert.equal(r.totals.songs, 3);
  assert.equal(r.totals.singers, 2);
  assert.equal(r.totals.seconds, 620);
  assert.equal(r.longest.title, 'Song 3');
  assert.equal(r.topScore.score, 100);
});

test('the recap keeps a singer’s name after they leave, and the night survives a restart', () => {
  const room = party('Ann');
  room.addSong('Ann', song(1, 200));
  room.advance();
  played(room, 150);
  room.advance();
  room.removeSinger('Ann');
  const again = Room.fromJSON(JSON.parse(JSON.stringify(room)));
  assert.equal(again.recap().songs[0].singerName, 'Ann');
});

test('the night keeps up to HISTORY_MAX songs', () => {
  const room = party('A');
  for (let i = 0; i < HISTORY_MAX + 5; i++) {
    room.addSong('A', song(i, 100));
    room.advance();
  }
  room.advance();
  assert.equal(room.history.length, HISTORY_MAX);
  assert.equal(room.snapshot().history.length, 10);
});

// ---- over the socket ----------------------------------------------------------------------

test('the host sets a song length limit and guests see it enforced; anyone can get the recap', async () => {
  const srv = await startServer();
  try {
    const tv = srv.connect();
    const hostKey = 'abcdef0123456789';
    const { code } = await call(tv, 'host:open', { code: 'LMIT', hostKey });
    const host = srv.connect();
    await call(host, 'remote:join', { code, clientId: 'host-client-1', name: 'Host', hostKey });
    const guest = srv.connect();
    await call(guest, 'remote:join', { code, clientId: 'guest-client-1', name: 'Gus' });

    assert.equal((await call(guest, 'admin:display', { maxSongMin: 5 })).ok, false); // guests can't
    assert.equal((await call(host, 'admin:display', { maxSongMin: 4 })).ok, false); // not a choice
    assert.equal((await call(host, 'admin:display', { maxSongMin: 5 })).ok, true);

    const long = await call(guest, 'song:add', { video: song(1, 400) });
    assert.equal(long.ok, false);
    assert.match(long.error, /limit of 5 minutes/);
    assert.equal((await call(host, 'song:add', { video: song(2, 400) })).ok, true); // the host's own song

    const added = await call(guest, 'song:add', { video: song(3, 200) });
    assert.equal(added.position, 1);
    assert.ok('waitSec' in added);

    const { recap } = await call(guest, 'room:recap');
    assert.equal(recap.code, code);
    assert.deepEqual(recap.songs, []);
  } finally {
    await srv.stop();
  }
});
