import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://www.googleapis.com/youtube/v3';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Repeat searches are answered from the cache for a week. */
export const CACHE_FRESH_MS = 7 * DAY_MS;
/** Older results are kept only as a fallback while YouTube search is out, and never past YouTube's 30-day limit. */
export const CACHE_MAX_AGE_MS = 30 * DAY_MS;
/** About 4 KB each, so the file stays around 12 MB at most. The oldest go first. */
export const CACHE_MAX_ENTRIES = 3000;
const CACHE_FILE = () => path.resolve(process.env.DATA_DIR || 'data', 'search-cache.json');

// Searches cost 100 of the default 10,000 daily quota units, so cache them on disk, shared by every party.
const cache = new Map();
let saveTimer = null;
let now = Date.now;
/** For tests: swap the clock and empty the cache and quota state. */
export function _resetForTests({ clock = Date.now } = {}) {
  now = clock;
  cache.clear();
  quotaOutUntil = 0;
  clearTimeout(saveTimer);
}

/**
 * Turns a query into its cache key, so small differences in typing share one cached answer:
 * case, accents, punctuation and spacing are ignored ("Don't Stop Believin'" = "dont stop believin").
 */
export function normalizeQuery(q) {
  return String(q ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2018\u2019`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export async function loadCache() {
  try {
    const raw = JSON.parse(await readFile(CACHE_FILE(), 'utf8'));
    const t = now();
    // Oldest first, so the newest copy wins when two old keys now normalize to the same one.
    const entries = Object.entries(raw).sort((a, b) => a[1].at - b[1].at);
    for (const [k, v] of entries) if (t - v.at < CACHE_MAX_AGE_MS) remember(normalizeQuery(k), v);
  } catch {
    // no cache yet
  }
}

function remember(key, entry) {
  cache.delete(key); // re-insert so the map stays ordered oldest first
  cache.set(key, entry);
  while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

/** Cached results for a key: fresh ones always, older ones (up to 30 days) only when `stale` is allowed. */
function cached(key, { stale = false } = {}) {
  const hit = cache.get(key);
  if (!hit) return null;
  const age = now() - hit.at;
  if (age >= CACHE_MAX_AGE_MS) {
    cache.delete(key);
    return null;
  }
  return age < CACHE_FRESH_MS || stale ? hit.results : null;
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const t = now();
    for (const [k, v] of cache) if (t - v.at >= CACHE_MAX_AGE_MS) cache.delete(k);
    await mkdir(path.dirname(CACHE_FILE()), { recursive: true });
    await writeFile(CACHE_FILE(), JSON.stringify(Object.fromEntries(cache)));
  }, 2000);
  saveTimer.unref?.();
}

// ---- quota ------------------------------------------------------------------------

/** Minutes Los Angeles is ahead of UTC at `ts` (-480 in winter, -420 in summer). YouTube's quota day runs on Pacific time. */
export function pacificOffsetMinutes(ts = Date.now()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(ts).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - Math.floor(ts / 1000) * 1000) / 60_000);
}

/** The next midnight in Los Angeles after `ts`, when YouTube resets the daily quota. */
export function nextPacificMidnight(ts = Date.now()) {
  const offset = pacificOffsetMinutes(ts);
  const local = new Date(ts + offset * 60_000);
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - offset * 60_000;
  // Correct for a daylight-saving change during the night.
  return midnight + (offset - pacificOffsetMinutes(midnight)) * 60_000;
}

/** Once YouTube says the quota is used up, stop asking until it resets, so guests get the paste-a-link fallback at once. */
let quotaOutUntil = 0;
export const quotaOut = () => now() < quotaOutUntil;
export const quotaResetsAt = () => (quotaOut() ? quotaOutUntil : null);

function quotaError() {
  const err = new Error('Song search is resting until tomorrow. Find the song on YouTube and paste its link here instead.');
  err.status = 429;
  err.code = 'quota';
  return err;
}

export const hasApiKey = () => Boolean(process.env.YOUTUBE_API_KEY);

/** Pulls an 11-character video id out of a YouTube URL, or returns null. */
export function parseVideoId(input) {
  const s = String(input ?? '').trim();
  // A bare id only counts if it has a digit, - or _, so an 11-letter search word isn't mistaken for one.
  if (/^[\w-]{11}$/.test(s) && /[\d_-]/.test(s)) return s;
  try {
    const url = new URL(s);
    const host = url.hostname.replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') return url.pathname.slice(1, 12) || null;
    if (host === 'youtube.com') {
      if (url.searchParams.get('v')) return url.searchParams.get('v');
      const m = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/);
      if (m) return m[1];
    }
  } catch {
    // not a URL
  }
  return null;
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseIsoDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '');
  if (!m) return null;
  const [, d = 0, h = 0, min = 0, s = 0] = m.map((x) => Number(x ?? 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

let onApiCall = () => {};
/** Lets the stats module see each real call to YouTube (cached searches never get here). */
export const setApiCallHook = (fn) => { onApiCall = fn; };

async function api(endpoint, params) {
  onApiCall(endpoint);
  const url = new URL(`${API}/${endpoint}`);
  for (const [k, v] of Object.entries({ ...params, key: process.env.YOUTUBE_API_KEY })) url.searchParams.set(k, v);
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason;
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
      quotaOutUntil = nextPacificMidnight(now());
      throw quotaError();
    }
    const err = new Error('Song search isn’t working right now. Find the song on YouTube and paste its link here instead.');
    err.status = 502;
    err.code = 'unavailable';
    err.detail = body?.error?.message || `YouTube API error ${res.status}`;
    throw err;
  }
  return body;
}

export async function search(query, { karaoke = true } = {}) {
  const q = karaoke && !/karaoke|instrumental/i.test(query) ? `${query} karaoke` : query;
  const key = normalizeQuery(q);
  const hit = cached(key);
  if (hit) return hit;

  if (!hasApiKey()) {
    const err = new Error('Song search isn’t set up on this party. Find the song on YouTube and paste its link here instead.');
    err.status = 503;
    err.code = 'off';
    throw err;
  }
  // While search is out, an older answer to the same search beats no answer.
  const fallback = () => cached(key, { stale: true });
  if (quotaOut()) {
    if (fallback()) return fallback();
    throw quotaError();
  }

  try {
    return await fetchResults(key, q);
  } catch (err) {
    if (fallback()) return fallback();
    if (err.code) throw err;
    // A network failure reaching YouTube: same friendly answer as any other outage.
    const out = new Error('Song search isn’t working right now. Find the song on YouTube and paste its link here instead.');
    out.status = 502;
    out.code = 'unavailable';
    out.detail = err.message;
    throw out;
  }
}

async function fetchResults(key, q) {
  const found = await api('search', {
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: '15',
    q,
  });
  const ids = found.items.map((i) => i.id.videoId).filter(Boolean);
  const durations = new Map();
  if (ids.length) {
    const details = await api('videos', { part: 'contentDetails', id: ids.join(',') });
    for (const v of details.items) durations.set(v.id, parseIsoDuration(v.contentDetails?.duration));
  }

  const results = found.items
    .filter((i) => i.id.videoId && i.snippet.liveBroadcastContent === 'none')
    .map((i) => ({
      videoId: i.id.videoId,
      title: decodeEntities(i.snippet.title),
      channel: decodeEntities(i.snippet.channelTitle),
      thumbnail: i.snippet.thumbnails?.medium?.url ?? `https://i.ytimg.com/vi/${i.id.videoId}/mqdefault.jpg`,
      duration: durations.get(i.id.videoId) ?? null,
    }));

  remember(key, { at: now(), results });
  scheduleSave();
  return results;
}

/** Looks up a single video by id. Uses oEmbed, which needs no API key or quota. */
export async function lookup(videoId) {
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(res.status === 401 ? 'That video does not allow embedding' : 'Video not found');
    err.status = 404;
    throw err;
  }
  const o = await res.json();
  return {
    videoId,
    title: o.title,
    channel: o.author_name,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    duration: null,
  };
}
