import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Stats, dayKey } from '../server/stats.js';

const HOUR = 3600_000;
const T0 = Date.parse('2026-12-01T20:00:00Z');

async function fresh() {
  const dir = await mkdtemp(path.join(tmpdir(), 'k4f-stats-'));
  const clock = { t: T0 };
  const stats = new Stats({ file: path.join(dir, 'stats.json'), now: () => clock.t });
  return { stats, clock, file: path.join(dir, 'stats.json') };
}

test('counts each joining device once per party', async () => {
  const { stats } = await fresh();
  stats.startParty({ code: 'ABCD', hostKey: 'k1', ip: '1.1.1.1' });
  stats.join('ABCD', 'phone-1');
  stats.join('ABCD', 'phone-1'); // reconnect
  stats.join('ABCD', 'phone-2');
  assert.equal(stats.live.get('ABCD').joiners, 2);
});

test('tracks peak phones, songs and duration', async () => {
  const { stats, clock } = await fresh();
  stats.startParty({ code: 'ABCD', hostKey: 'k1', ip: '1.1.1.1' });
  stats.join('ABCD', 'phone-1');
  stats.songAdded('ABCD');
  clock.t += 45 * 60_000;
  stats.sync('ABCD', { songsPlayed: 3, remotesNow: 6 });
  stats.sync('ABCD', { songsPlayed: 3, remotesNow: 4 });
  const h = stats.history({ days: 1 });
  assert.equal(h.totals.parties, 1);
  assert.equal(h.totals.activeParties, 1);
  assert.equal(h.totals.medianMinutes, 45);
  assert.equal(h.days[0].peakRemotes, 6);
  assert.equal(h.days[0].songsPlayed, 3);
});

test('a TV returning after a restart continues the same party instead of starting a new one', async () => {
  const { stats, clock, file } = await fresh();
  stats.startParty({ code: 'ABCD', hostKey: 'k1', ip: '1.1.1.1' });
  stats.join('ABCD', 'phone-1');
  await stats.save();

  clock.t += 5 * 60_000;
  const restarted = new Stats({ file, now: () => clock.t });
  await restarted.load();
  assert.equal(restarted.parties[0].endedBy, 'restart');
  restarted.startParty({ code: 'ABCD', hostKey: 'k1', ip: '1.1.1.1' });
  restarted.join('ABCD', 'phone-1'); // same phone reconnecting
  assert.equal(restarted.parties.length, 1);
  assert.equal(restarted.parties[0].joiners, 1);
  assert.equal(restarted.parties[0].endedAt, null);

  // A different host reusing the code is a different party.
  restarted.endParty('ABCD');
  restarted.parties[0].endedBy = 'restart';
  restarted.startParty({ code: 'ABCD', hostKey: 'someone-else', ip: '2.2.2.2' });
  assert.equal(restarted.parties.length, 2);
});

test('records no names, songs or raw addresses', async () => {
  const { stats, file } = await fresh();
  stats.startParty({ code: 'ABCD', hostKey: 'secret-host-key', ip: '203.0.113.9' });
  stats.join('ABCD', 'secret-client-id');
  await stats.save();
  const text = await readFile(file, 'utf8');
  for (const s of ['203.0.113.9', 'secret-host-key', 'secret-client-id']) assert.ok(!text.includes(s), `${s} was written to disk`);
});

test('counts hourly activity and works out YouTube quota used today', async () => {
  const { stats, clock } = await fresh();
  stats.count('searches', 5);
  stats.count('apiSearches', 2);
  stats.count('apiLookups', 2);
  clock.t += 2 * HOUR;
  stats.count('rateLimited');
  const today = stats.today();
  assert.equal(today.searches, 5);
  assert.equal(today.quotaUnits, 202);
  assert.equal(today.rateLimited, 1);
});

test('history reports growth against the previous period and spots returning TVs', async () => {
  const { stats, clock } = await fresh();
  const day = 24 * HOUR;
  // Previous 7 days: one party. This week: two parties from the same TV on different days, one from a new TV.
  clock.t = T0 - 10 * day;
  stats.startParty({ code: 'AAAA', hostKey: 'tv1', ip: 'a' }); stats.join('AAAA', 'p1'); stats.endParty('AAAA');
  clock.t = T0 - 3 * day;
  stats.startParty({ code: 'BBBB', hostKey: 'tv1', ip: 'a' }); stats.join('BBBB', 'p1'); stats.endParty('BBBB');
  clock.t = T0 - day;
  stats.startParty({ code: 'CCCC', hostKey: 'tv1', ip: 'a' }); stats.join('CCCC', 'p1'); stats.endParty('CCCC');
  clock.t = T0;
  stats.startParty({ code: 'DDDD', hostKey: 'tv2', ip: 'b' }); // nobody joins
  const h = stats.history({ days: 7 });
  assert.equal(h.totals.parties, 3);
  assert.equal(h.totals.activeParties, 2);
  assert.equal(h.totals.previousParties, 1);
  assert.equal(h.totals.distinctHosts, 2);
  assert.equal(h.totals.returningHosts, 1);
  assert.equal(h.topAddresses[0].parties, 2);
});

test('day keys follow the viewer timezone', () => {
  const ts = Date.parse('2026-12-02T03:00:00Z');
  assert.equal(dayKey(ts, 0), '2026-12-02');
  assert.equal(dayKey(ts, -5 * 60), '2026-12-01');
});

test('blocked requests are broken down by reason, with the noisiest visitors listed by hashed address', () => {
  const stats = new Stats({ file: '/nonexistent/stats.json', now: () => Date.parse('2026-12-12T10:30:00Z') });
  for (let i = 0; i < 5; i++) stats.noteBlock('join-after-fails', '1.2.3.4', 'remote:join code=ABCD');
  stats.noteBlock('qr', '5.6.7.8', 'GET /api/qr');
  stats.noteBlock('join', '1.2.3.4', 'remote:join error=nope', { failure: true });

  const today = stats.today(0);
  assert.equal(today.byKind['blocked:join-after-fails'], 5);
  assert.equal(today.byKind['blocked:qr'], 1);
  assert.equal(today.byKind['failed:join'], 1);

  const top = stats.topOffenders();
  assert.equal(top[0].kind, 'blocked:join-after-fails');
  assert.equal(top[0].count, 5);
  assert.ok(!JSON.stringify(top).includes('1.2.3.4'), 'raw addresses are never kept');

  const hour = stats.hourly(2).at(-1);
  assert.equal(hour.total, 6, 'failures are listed but not counted as blocked');
  assert.equal(hour.kinds['failed:join'], 1);
});
