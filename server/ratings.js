import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

// Thumbs up and down on karaoke videos, cast by hosts (phones with the host key, and the console) across all
// parties. Everything starts neutral. A video's score is its ups minus its downs, and search results are re-ordered
// by it: liked versions float up, disliked ones sink. Only a short hash of each voter's id is kept (so one host
// has one vote per video, and can change it), never the id itself.

const SAVE_DELAY_MS = 2000;
const MAX_VIDEOS = 50_000;
export const isVideoId = (s) => /^[\w-]{11}$/.test(String(s));

const voterHash = (id) => createHash('sha256').update(`karaokefun-voter|${id}`).digest('hex').slice(0, 12);

export class Ratings {
  constructor({ file = path.resolve('data/ratings.json') } = {}) {
    this.file = file;
    this.votes = new Map(); // videoId -> Map(voterHash -> 1 | -1)
    this.timer = null;
  }

  /** Records a vote: 1 up, -1 down, 0 to take a vote back. Returns the video's new summary. */
  vote(videoId, voterId, value) {
    if (!isVideoId(videoId)) throw new Error('Bad video id');
    const v = Math.sign(Number(value)) || 0;
    const who = voterHash(voterId);
    let byVoter = this.votes.get(videoId);
    if (!byVoter) {
      if (v === 0) return this.summary(videoId);
      if (this.votes.size >= MAX_VIDEOS) throw new Error('Too many rated videos');
      byVoter = new Map();
      this.votes.set(videoId, byVoter);
    }
    if (v === 0) byVoter.delete(who);
    else byVoter.set(who, v);
    if (!byVoter.size) this.votes.delete(videoId);
    this.saveSoon();
    return this.summary(videoId);
  }

  summary(videoId) {
    let up = 0;
    let down = 0;
    for (const v of this.votes.get(videoId)?.values() ?? []) v > 0 ? (up += 1) : (down += 1);
    return { up, down, score: up - down };
  }

  /** What one voter has said about each of these videos: { videoId: 1 | -1 }. */
  mine(videoIds, voterId) {
    const who = voterHash(voterId);
    const out = {};
    for (const id of videoIds) {
      const v = this.votes.get(id)?.get(who);
      if (v) out[id] = v;
    }
    return out;
  }

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      for (const [id, byVoter] of Object.entries(raw.votes ?? {})) {
        if (isVideoId(id)) this.votes.set(id, new Map(Object.entries(byVoter).filter(([, v]) => v === 1 || v === -1)));
      }
    } catch {
      /* no file yet */
    }
  }

  saveSoon() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save().catch((err) => console.error('ratings save failed:', err.message));
    }, SAVE_DELAY_MS);
    this.timer.unref?.();
  }

  async save() {
    clearTimeout(this.timer);
    this.timer = null;
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const votes = Object.fromEntries([...this.votes].map(([id, m]) => [id, Object.fromEntries(m)]));
    await writeFile(tmp, JSON.stringify({ votes }), { mode: 0o600 });
    await rename(tmp, this.file);
  }
}

/**
 * Adds each result's rating and re-orders by score, highest first. Unrated videos all score 0 and keep the order
 * YouTube gave them (the sort is stable), so a few votes nudge the list without scrambling it.
 */
export function rankByRating(results, ratings) {
  return results
    .map((r) => ({ ...r, rating: ratings.summary(r.videoId) }))
    .sort((a, b) => b.rating.score - a.rating.score);
}
