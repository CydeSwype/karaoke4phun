import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

// Anonymous usage stats, kept so the owner can see how much the app is used and spot abuse.
// What is stored per party: when it started and was last active, how many different phones joined, the peak number
// connected at once, how many songs were queued and played, and short one-way hashes of the TV's host key and
// network address. Never stored: names, song titles, raw addresses or device ids.

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const RETENTION_DAYS = 400;
const RESUME_WINDOW_MS = 12 * HOUR; // a TV coming back after a server restart continues the same party
const KEEP_JOINER_HASHES_MS = 7 * DAY; // only needed to dedupe while a party can still be resumed
const SAVE_DELAY_MS = 3000;

const short = (s) => String(s ?? '').slice(0, 6);

/** YYYY-MM-DD for a timestamp, shifted by the viewer's timezone offset in minutes (as from getTimezoneOffset, negated). */
export function dayKey(ts, tzMinutes = 0) {
  return new Date(ts + tzMinutes * 60_000).toISOString().slice(0, 10);
}

export class Stats {
  constructor({ file = path.resolve('data/stats.json'), now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.salt = randomBytes(8).toString('hex');
    this.parties = []; // oldest first
    this.hours = {}; // ISO hour -> { searches, apiSearches, apiLookups, rateLimited, partiesBlocked }
    this.live = new Map(); // room code -> the record of the party running under it
    this.saveTimer = null;
    this.offenders = new Map(); // 'reason|address' -> who keeps getting blocked or failing; memory only, reset on restart
  }

  hash(value) {
    return createHash('sha256').update(`${this.salt}|${value}`).digest('hex').slice(0, 10);
  }

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      this.salt = raw.salt ?? this.salt;
      this.parties = raw.parties ?? [];
      this.hours = raw.hours ?? {};
    } catch {
      // first run
    }
    // Anything still open when we stopped was ended by the restart.
    for (const p of this.parties) {
      if (!p.endedAt) {
        p.endedAt = p.lastActivityAt;
        p.endedBy = 'restart';
      }
    }
    this.#prune();
  }

  // ---- recording ------------------------------------------------------------

  /** A party was created (or recreated after a restart). Returns its record. */
  startParty({ code, hostKey, ip }) {
    const now = this.now();
    const hostHash = this.hash(`host:${hostKey}`);
    const resumable = [...this.parties].reverse().find(
      (p) => p.code === code && p.hostHash === hostHash && p.endedBy === 'restart' && now - p.lastActivityAt < RESUME_WINDOW_MS,
    );
    let record = resumable;
    if (record) {
      record.endedAt = null;
      record.endedBy = null;
      record.lastActivityAt = now;
    } else {
      record = {
        id: randomBytes(4).toString('hex'),
        code,
        hostHash,
        ipHash: this.hash(`ip:${ip}`),
        startedAt: now,
        lastActivityAt: now,
        endedAt: null,
        endedBy: null,
        joiners: 0,
        joinerHashes: [],
        peakRemotes: 0,
        songsAdded: 0,
        songsPlayed: 0,
      };
      this.parties.push(record);
    }
    this.live.set(code, record);
    this.#scheduleSave();
    return record;
  }

  /** A phone joined. Counts each device once per party. */
  join(code, clientId) {
    const r = this.live.get(code);
    if (!r) return;
    const h = this.hash(`client:${clientId}`);
    if (!r.joinerHashes.includes(h)) {
      r.joinerHashes.push(h);
      r.joiners = r.joinerHashes.length;
    }
    r.lastActivityAt = this.now();
    this.#scheduleSave();
  }

  songAdded(code) {
    const r = this.live.get(code);
    if (!r) return;
    r.songsAdded += 1;
    this.#scheduleSave();
  }

  /** Called whenever a room changes: refreshes activity, songs played and the peak connected count. */
  sync(code, { songsPlayed, remotesNow }) {
    const r = this.live.get(code);
    if (!r) return;
    r.lastActivityAt = this.now();
    r.songsPlayed = Math.max(r.songsPlayed, songsPlayed ?? 0);
    r.peakRemotes = Math.max(r.peakRemotes, remotesNow ?? 0);
    this.#scheduleSave();
  }

  endParty(code) {
    const r = this.live.get(code);
    if (!r) return;
    r.endedAt = r.lastActivityAt;
    r.endedBy = 'idle';
    this.live.delete(code);
    this.#scheduleSave();
  }

  /** Adds to an hourly counter: 'searches', 'apiSearches', 'apiLookups', 'rateLimited', 'partiesBlocked'. */
  count(kind, n = 1) {
    const key = new Date(this.now()).toISOString().slice(0, 13);
    const bucket = (this.hours[key] ??= {});
    bucket[kind] = (bucket[kind] ?? 0) + n;
    this.#scheduleSave();
  }

  /**
   * Records one blocked or failed request for the admin's debugging view. `kind` is also counted per hour as
   * `blocked:<kind>` (or `failed:<kind>` for failures), so the daily totals can say what is being blocked.
   * Only a short hash of the address is kept, plus what they were trying to do. Held in memory, not saved.
   */
  noteBlock(kind, ip, detail = '', { failure = false } = {}) {
    this.count(`${failure ? 'failed' : 'blocked'}:${kind}`);
    const address = short(this.hash(ip));
    const key = `${failure ? 'failed' : 'blocked'}:${kind}|${address}`;
    const now = this.now();
    const o = this.offenders.get(key) ?? { kind: `${failure ? 'failed' : 'blocked'}:${kind}`, address, count: 0, first: now, last: now, detail: '' };
    o.count += 1;
    o.last = now;
    o.detail = String(detail).slice(0, 160);
    this.offenders.delete(key); // keep the map ordered by recency so the oldest can be dropped
    this.offenders.set(key, o);
    if (this.offenders.size > 300) this.offenders.delete(this.offenders.keys().next().value);
  }

  /** The noisiest blocked or failing visitors since the server last restarted, busiest first. */
  topOffenders(limit = 25) {
    return [...this.offenders.values()].sort((a, b) => b.count - a.count).slice(0, limit);
  }

  /** Blocked and failed counts by kind over the last `hours` hours, oldest first: [{ hour, total, kinds }]. */
  hourly(hours = 48) {
    const out = [];
    const now = this.now();
    for (let i = hours - 1; i >= 0; i--) {
      const hour = new Date(now - i * HOUR).toISOString().slice(0, 13);
      const kinds = {};
      let total = 0;
      for (const [k, v] of Object.entries(this.hours[hour] ?? {})) {
        if (!/^(blocked|failed):/.test(k)) continue;
        kinds[k] = v;
        if (k.startsWith('blocked:')) total += v;
      }
      out.push({ hour, total, kinds });
    }
    return out;
  }

  // ---- reading --------------------------------------------------------------

  /** Totals for the day containing now, in the viewer's timezone. */
  today(tzMinutes = 0) {
    const today = dayKey(this.now(), tzMinutes);
    const out = { parties: 0, joiners: 0, songsPlayed: 0, searches: 0, apiSearches: 0, apiLookups: 0, rateLimited: 0, partiesBlocked: 0, byKind: {} };
    for (const p of this.parties) {
      if (dayKey(p.startedAt, tzMinutes) !== today) continue;
      out.parties += 1;
      out.joiners += p.joiners;
      out.songsPlayed += p.songsPlayed;
    }
    for (const [hour, c] of Object.entries(this.hours)) {
      if (dayKey(Date.parse(`${hour}:00:00Z`), tzMinutes) !== today) continue;
      for (const k of ['searches', 'apiSearches', 'apiLookups', 'rateLimited', 'partiesBlocked']) out[k] += c[k] ?? 0;
      for (const [k, v] of Object.entries(c)) if (/^(blocked|failed):/.test(k)) out.byKind[k] = (out.byKind[k] ?? 0) + v;
    }
    // YouTube's default quota is 10,000 units/day: a search costs 100, a video lookup 1.
    out.quotaUnits = out.apiSearches * 100 + out.apiLookups;
    return out;
  }

  /** Aggregates for the history view: per-day rows, totals compared to the previous period, recent parties, top addresses. */
  history({ days = 30, tzMinutes = 0 } = {}) {
    days = Math.max(1, Math.min(RETENTION_DAYS, Math.floor(days)));
    const now = this.now();
    const todayKey = dayKey(now, tzMinutes);
    const dayList = [];
    for (let i = days - 1; i >= 0; i--) dayList.push(dayKey(now - i * DAY, tzMinutes));
    const rows = new Map(dayList.map((d) => [d, { day: d, parties: 0, activeParties: 0, joiners: 0, peakRemotes: 0, songsPlayed: 0, minutes: [], newHosts: 0, searches: 0, apiSearches: 0, rateLimited: 0, partiesBlocked: 0, byKind: {} }]));
    const prevRows = new Set();
    for (let i = days * 2 - 1; i >= days; i--) prevRows.add(dayKey(now - i * DAY, tzMinutes));

    // When each host was first seen, across all data, to spot new vs returning TVs.
    const firstSeen = new Map();
    for (const p of this.parties) if (!firstSeen.has(p.hostHash)) firstSeen.set(p.hostHash, dayKey(p.startedAt, tzMinutes));

    const inRange = [];
    let prevParties = 0;
    let prevActive = 0;
    for (const p of this.parties) {
      const d = dayKey(p.startedAt, tzMinutes);
      if (prevRows.has(d)) {
        prevParties += 1;
        if (p.joiners > 0) prevActive += 1;
      }
      const row = rows.get(d);
      if (!row) continue;
      inRange.push(p);
      row.parties += 1;
      if (p.joiners > 0) row.activeParties += 1;
      row.joiners += p.joiners;
      row.peakRemotes = Math.max(row.peakRemotes, p.peakRemotes);
      row.songsPlayed += p.songsPlayed;
      if (p.joiners > 0) row.minutes.push(duration(p, now) / 60_000);
      if (firstSeen.get(p.hostHash) === d) row.newHosts += 1;
    }
    for (const [hour, c] of Object.entries(this.hours)) {
      const row = rows.get(dayKey(Date.parse(`${hour}:00:00Z`), tzMinutes));
      if (!row) continue;
      row.searches += c.searches ?? 0;
      row.apiSearches += c.apiSearches ?? 0;
      row.rateLimited += c.rateLimited ?? 0;
      row.partiesBlocked += c.partiesBlocked ?? 0;
      for (const [k, v] of Object.entries(c)) if (/^(blocked|failed):/.test(k)) row.byKind[k] = (row.byKind[k] ?? 0) + v;
    }

    const active = inRange.filter((p) => p.joiners > 0);
    const mins = active.map((p) => duration(p, now) / 60_000).sort((a, b) => a - b);
    const hostDays = new Map(); // host -> set of days they ran a party
    for (const p of inRange) {
      if (!hostDays.has(p.hostHash)) hostDays.set(p.hostHash, new Set());
      hostDays.get(p.hostHash).add(dayKey(p.startedAt, tzMinutes));
    }
    const perIp = new Map();
    for (const p of inRange) perIp.set(p.ipHash, (perIp.get(p.ipHash) ?? 0) + 1);

    return {
      today: todayKey,
      days: [...rows.values()].map((r) => ({ ...r, avgMinutes: r.minutes.length ? mean(r.minutes) : 0, minutes: undefined })),
      totals: {
        parties: inRange.length,
        activeParties: active.length, // at least one phone joined
        joiners: inRange.reduce((n, p) => n + p.joiners, 0),
        songsPlayed: inRange.reduce((n, p) => n + p.songsPlayed, 0),
        medianMinutes: median(mins),
        distinctHosts: hostDays.size,
        returningHosts: [...hostDays.values()].filter((s) => s.size > 1).length,
        previousParties: prevParties,
        previousActiveParties: prevActive,
      },
      hourly: this.hourly(48),
      offenders: this.topOffenders(25),
      topAddresses: [...perIp].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([ip, parties]) => ({ address: short(ip), parties })),
      recent: [...this.parties].reverse().slice(0, 40).map((p) => ({
        code: p.code,
        startedAt: p.startedAt,
        minutes: duration(p, now) / 60_000,
        joiners: p.joiners,
        peakRemotes: p.peakRemotes,
        songsPlayed: p.songsPlayed,
        host: short(p.hostHash),
        address: short(p.ipHash),
        open: !p.endedAt,
      })),
    };
  }

  // ---- persistence ----------------------------------------------------------

  #prune() {
    const now = this.now();
    const cutoff = now - RETENTION_DAYS * DAY;
    this.parties = this.parties.filter((p) => p.startedAt >= cutoff);
    for (const p of this.parties) if (p.endedAt && now - p.lastActivityAt > KEEP_JOINER_HASHES_MS) p.joinerHashes = [];
    const hourCutoff = new Date(cutoff).toISOString().slice(0, 13);
    for (const h of Object.keys(this.hours)) if (h < hourCutoff) delete this.hours[h];
  }

  #scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save().catch((err) => console.error('stats save failed:', err.message));
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  async save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.#prune();
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ salt: this.salt, parties: this.parties, hours: this.hours }));
    await rename(tmp, this.file); // atomic, so a crash never leaves half a file
  }
}

function duration(p, now) {
  return (p.endedAt ?? Math.min(now, p.lastActivityAt)) - p.startedAt;
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (sorted) => (sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : 0);
