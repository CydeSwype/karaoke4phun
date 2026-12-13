import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  search, loadCache, normalizeQuery, nextPacificMidnight, pacificOffsetMinutes, quotaOut, _resetForTests,
  CACHE_FRESH_MS, CACHE_MAX_AGE_MS, CACHE_MAX_ENTRIES,
} from '../server/youtube.js';
import { startServer } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;
const realFetch = globalThis.fetch;
let clock;
let calls;
/** What the fake YouTube answers next: 'ok', 'quota' or 'down'. */
let youtube;

function fakeYouTube(url) {
  const u = new URL(url);
  const endpoint = u.pathname.split('/').pop();
  calls.push({ endpoint, q: u.searchParams.get('q') });
  if (youtube === 'down') return Promise.reject(new TypeError('fetch failed'));
  if (youtube === 'quota') {
    return Promise.resolve(new Response(JSON.stringify({ error: { errors: [{ reason: 'quotaExceeded' }] } }), { status: 403 }));
  }
  const body = endpoint === 'search'
    ? { items: [{ id: { videoId: 'abcdefghij1' }, snippet: { title: `${u.searchParams.get('q')} &amp; more`, channelTitle: 'Sing King', liveBroadcastContent: 'none', thumbnails: {} } }] }
    : { items: [{ id: 'abcdefghij1', contentDetails: { duration: 'PT3M30S' } }] };
  return Promise.resolve(new Response(JSON.stringify(body)));
}

beforeEach(() => {
  clock = Date.parse('2026-12-13T19:00:00Z'); // 11 AM Pacific
  calls = [];
  youtube = 'ok';
  process.env.YOUTUBE_API_KEY = 'test-key';
  process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'kf-search-'));
  globalThis.fetch = fakeYouTube;
  _resetForTests({ clock: () => clock });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.YOUTUBE_API_KEY;
});

const searches = () => calls.filter((c) => c.endpoint === 'search').length;

test('cache keys ignore case, accents, punctuation and spacing', () => {
  assert.equal(normalizeQuery('Don’t Stop  Believin\'!'), normalizeQuery('dont stop believin'));
  assert.equal(normalizeQuery('Beyoncé – Halo'), 'beyonce halo');
  assert.equal(normalizeQuery('AC/DC Thunderstruck'), 'ac dc thunderstruck');
  assert.notEqual(normalizeQuery('hello adele'), normalizeQuery('adele'));
});

test('repeat searches, even typed differently, use the cache and spend no quota', async () => {
  const first = await search('Hotel California');
  assert.equal(first[0].duration, 210);
  assert.equal(first[0].title, 'Hotel California karaoke & more');
  await search('hotel  california!');
  await search('HOTEL CALIFORNIA karaoke');
  assert.equal(searches(), 1);
});

test('cached results are reused for a week, then fetched again', async () => {
  await search('Wonderwall');
  clock += CACHE_FRESH_MS - 1000;
  await search('Wonderwall');
  assert.equal(searches(), 1);
  clock += 2000;
  await search('Wonderwall');
  assert.equal(searches(), 2);
});

test('once the quota is used up, YouTube is not asked again until midnight Pacific', async () => {
  youtube = 'quota';
  await assert.rejects(search('Africa'), (err) => err.code === 'quota' && err.status === 429 && /paste/i.test(err.message));
  assert.equal(quotaOut(), true);
  await assert.rejects(search('Toxic'), { code: 'quota' });
  assert.equal(searches(), 1, 'the second search never reached YouTube');

  youtube = 'ok';
  clock = Date.parse('2026-12-14T08:00:01Z'); // just after midnight Pacific
  assert.equal(quotaOut(), false);
  await search('Toxic');
  assert.equal(searches(), 2);
});

test('while search is out, a search someone ran in the last 30 days still answers from the cache', async () => {
  await search('Mr. Brightside');
  clock += 20 * DAY; // past fresh, within the 30-day limit
  youtube = 'quota';
  const res = await search('mr brightside');
  assert.equal(res[0].videoId, 'abcdefghij1');
  youtube = 'down';
  assert.equal((await search('Mr Brightside'))[0].videoId, 'abcdefghij1');
});

test('nothing older than 30 days is ever served', async () => {
  await search('Valerie');
  clock += CACHE_MAX_AGE_MS + 1000;
  youtube = 'quota';
  await assert.rejects(search('Valerie'), { code: 'quota' });
});

test('a network failure gives the friendly paste-a-link message, not a raw error', async () => {
  youtube = 'down';
  await assert.rejects(search('Dancing Queen'), (err) => err.code === 'unavailable' && /paste its link/.test(err.message) && err.detail === 'fetch failed');
});

test('no API key: a clear code so phones switch to pasting links', async () => {
  delete process.env.YOUTUBE_API_KEY;
  await assert.rejects(search('Zombie'), { code: 'off', status: 503 });
});

test('the cache file is loaded under the new keys, and expired or excess entries are dropped', async () => {
  const at = clock - DAY;
  const raw = {
    'old style key karaoke': { at: clock - 40 * DAY, results: [{ videoId: 'x' }] },
    'Shallow   Karaoke': { at, results: [{ videoId: 'shallow0001' }] },
  };
  writeFileSync(path.join(process.env.DATA_DIR, 'search-cache.json'), JSON.stringify(raw));
  await loadCache();
  assert.equal((await search('shallow'))[0].videoId, 'shallow0001');
  youtube = 'quota';
  await assert.rejects(search('old style key'), { code: 'quota' });

  _resetForTests({ clock: () => clock });
  youtube = 'ok';
  for (let i = 0; i <= CACHE_MAX_ENTRIES; i++) await search(`song ${i}`);
  calls = [];
  await search('song 0'); // the oldest was pushed out
  await search(`song ${CACHE_MAX_ENTRIES}`);
  assert.equal(searches(), 1);
});

test('the quota day follows Pacific time, daylight saving included', () => {
  assert.equal(pacificOffsetMinutes(Date.parse('2026-12-13T19:00:00Z')), -480);
  assert.equal(pacificOffsetMinutes(Date.parse('2026-07-01T19:00:00Z')), -420);
  const iso = (ts) => new Date(nextPacificMidnight(Date.parse(ts))).toISOString();
  assert.equal(iso('2026-12-13T19:00:00Z'), '2026-12-14T08:00:00.000Z');
  assert.equal(iso('2026-12-14T07:59:00Z'), '2026-12-14T08:00:00.000Z'); // 11:59 PM PST
  assert.equal(iso('2026-07-01T19:00:00Z'), '2026-07-02T07:00:00.000Z');
  assert.equal(iso('2026-03-08T05:00:00Z'), '2026-03-08T08:00:00.000Z'); // night before clocks go forward
  assert.equal(iso('2026-10-31T08:00:00Z'), '2026-11-01T07:00:00.000Z'); // night before clocks go back
});

test('the server tells phones the search status and answers search failures with a code', async () => {
  const srv = await startServer(); // no API key
  try {
    const base = `http://localhost:${srv.port}`;
    globalThis.fetch = realFetch;
    const config = await (await fetch(`${base}/api/config`)).json();
    assert.deepEqual(config.search, { status: 'off' });
    const res = await fetch(`${base}/api/search?q=${encodeURIComponent('total eclipse of the heart')}`);
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.code, 'off');
    assert.match(body.error, /paste its link/);
  } finally {
    await srv.stop();
  }
});
