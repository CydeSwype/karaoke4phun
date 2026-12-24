// Small helpers shared by the TV and phone pages.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function fmtDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Strips the usual karaoke-channel noise so titles fit on a TV. */
function cleanTitle(title) {
  return String(title ?? '')
    .replace(/\s*[\[(](?:[^\])]*?(?:karaoke|instrumental|lyrics?|version|official|hd|4k)[^\])]*)[\])]/gi, '')
    .replace(/\s*[|–-]\s*(?:karaoke|sing king|lyrics).*$/i, '')
    .replace(/\bkaraoke\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim() || title;
}

function toast(message, { error = false, ms = 3500 } = {}) {
  const box = $('#toasts');
  if (!box) return;
  const t = document.createElement('div');
  t.className = `toast${error ? ' error' : ''}`;
  t.textContent = message;
  box.append(t);
  setTimeout(() => { t.classList.add('leaving'); setTimeout(() => t.remove(), 250); }, ms);
}

/** socket.emit that resolves with the server's reply, or rejects with its error. */
function call(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(8000).emit(event, payload, (err, res) => {
      if (err) return reject(new Error('The party server is not responding'));
      if (!res?.ok) {
        return reject(Object.assign(new Error(res?.error || 'Something went wrong'), { notStarted: res?.notStarted, reason: res?.reason }));
      }
      resolve(res);
    });
  });
}

const store = {
  get(key) {
    try { return localStorage.getItem(`k4p:${key}`); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(`k4p:${key}`, value); } catch { /* private mode */ }
  },
};

// Keep the phone pages fixed like an app: iOS Safari ignores user-scalable=no, so block pinch-zoom here too.
['gesturestart', 'gesturechange'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault()));
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

/**
 * Thumbs up/down on search results, for hosts. Votes from all hosts re-rank future searches for everyone (liked
 * versions first, poor ones last). A host's own votes show highlighted; tapping the same thumb again takes it back.
 */
const Votes = {
  mine: {}, // videoId -> 1 | -1, this host's own votes
  controls(v, i) {
    const score = v.rating?.score ?? 0;
    const mine = this.mine[v.videoId] ?? 0;
    return `<span class="votes">
      <button class="vote${mine > 0 ? ' on' : ''}" data-vote="${i}" data-value="1" aria-label="Good karaoke version" title="Good karaoke version">👍</button>
      <button class="vote${mine < 0 ? ' on down' : ''}" data-vote="${i}" data-value="-1" aria-label="Poor karaoke version" title="Poor version, show these lower">👎</button>
      ${score ? `<span class="vote-score">${score > 0 ? '+' : ''}${score}</span>` : ''}
    </span>`;
  },
  async load(socket, results, voterId) {
    try {
      const res = await call(socket, 'song:myratings', { videoIds: results.map((r) => r.videoId), voterId });
      Object.assign(this.mine, res.mine);
    } catch { /* not a host, or offline: the buttons just show no history */ }
  },
  /** Applies the tap on a vote button to the matching result. Returns false if it failed. */
  async cast(socket, results, btn, voterId) {
    const v = results[Number(btn.dataset.vote)];
    const want = Number(btn.dataset.value);
    const value = (this.mine[v.videoId] ?? 0) === want ? 0 : want;
    const res = await call(socket, 'song:rate', { videoId: v.videoId, value, voterId });
    if (value) this.mine[v.videoId] = value;
    else delete this.mine[v.videoId];
    v.rating = { up: res.up, down: res.down, score: res.score };
  },
};

/**
 * "Keep this room": claiming a party room keeps its code and QR for future parties. The host key is the only proof
 * of ownership, so the host is reminded to save their host link. `after()` is called when the QR code changed.
 */
const Claim = {
  line(claimed) {
    return claimed
      ? 'This room is yours. Its code and QR code stay valid between parties, so you can print the QR code. Each new party starts fresh.'
      : 'Keep this code and QR code for next time, so you can reuse the same room every week. Free.';
  },
  async toggle(socket, claimed) {
    return call(socket, claimed ? 'room:unclaim' : 'room:claim');
  },
};

/**
 * The host's favorites: a private bookmark list kept with the room (so the host phone and the console share it, and a
 * kept room holds on to it between parties). Not shared with other hosts and not part of search ranking.
 */
const Favs = {
  list: [],
  ids: new Set(),
  onChange: () => {},
  set(list) {
    this.list = list ?? [];
    this.ids = new Set(this.list.map((f) => f.videoId));
    this.onChange();
  },
  init(socket, onChange) {
    this.onChange = onChange;
    socket.on('room:favorites', ({ favorites }) => this.set(favorites));
  },
  async load(socket) {
    try { this.set((await call(socket, 'favorite:list')).favorites); } catch { /* not a host */ }
  },
  /** A star button for a video. `ref` says where to find it again on click (a data attribute value). */
  star(video, ref, attr = 'data-star') {
    const on = this.ids.has(video.videoId);
    return `<button class="star${on ? ' on' : ''}" ${attr}="${ref}" aria-pressed="${on}" aria-label="${on ? 'Remove from favorites' : 'Add to favorites'}" title="${on ? 'Remove from favorites' : 'Favorite: save for next time'}">${on ? '★' : '☆'}</button>`;
  },
  async toggle(socket, video) {
    const on = !this.ids.has(video.videoId);
    const res = await call(socket, 'favorite:set', { video, on });
    this.set(res.favorites);
    return on;
  },
  /** Rows for the favorites list, filtered by text. */
  rows(filter = '', label = 'Add') {
    const q = filter.trim().toLowerCase();
    const items = this.list.filter((f) => !q || `${f.title} ${f.channel}`.toLowerCase().includes(q));
    if (!this.list.length) return '<li class="faint fav-empty" style="display:block;cursor:default">No favorites yet. Tap ☆ on a song to save it here for next time.</li>';
    if (!items.length) return '<li class="faint fav-empty" style="display:block;cursor:default">No favorites match.</li>';
    return items.map((f) => {
      const i = this.list.indexOf(f);
      const meta = [f.channel, fmtDuration(f.duration)].filter(Boolean).join(' · ');
      return `<li data-fav-preview="${i}">
        <img class="thumb" src="${esc(f.thumbnail)}" alt="Preview" loading="lazy">
        <div><div class="r-title clamp">${esc(f.title)}</div><div class="r-meta">${esc(meta)}</div></div>
        <span class="fav-actions"><button class="btn small" data-fav-add="${i}">${label}</button>${this.star(f, i, 'data-fav-star')}</span>
      </li>`;
    }).join('');
  },
};

/** A rough wait for people, not a timer: "about 12 min". The server's estimate is only ever approximate. */
function fmtWait(sec) {
  if (!Number.isFinite(sec)) return '';
  if (sec < 60) return 'any minute now';
  const min = Math.round(sec / 60);
  if (min < 60) return `about ${min} min`;
  return `about ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

/**
 * Wait-time estimates on the queue. The server sends each song's wait with the room state; between updates the
 * page counts them down itself, so "about 12 min" doesn't sit still for a whole song.
 */
const Waits = {
  at: 0,
  byId: new Map(),
  set(upcoming) {
    this.at = Date.now();
    this.byId = new Map((upcoming ?? []).filter((e) => Number.isFinite(e.waitSec)).map((e) => [e.id, e.waitSec]));
  },
  /** Seconds until this entry starts, or null when there's no estimate (for example, no TV screen yet). */
  get(id, playing = true) {
    const sec = this.byId.get(id);
    if (sec === undefined) return null;
    return Math.max(0, sec - (playing ? (Date.now() - this.at) / 1000 : 0));
  },
  /** A small "· ~12 min" label for a queue row; `[data-eta]` labels are refreshed by `tick()`. */
  label(id) {
    return `<span class="eta" data-eta="${esc(id)}"></span>`;
  },
  tick(root = document, playing = true) {
    for (const el of $$('[data-eta]', root)) {
      const sec = this.get(el.dataset.eta, playing);
      el.textContent = sec === null ? '' : ` · ${sec < 60 ? 'any minute' : `~${Math.round(sec / 60)} min`}`;
    }
  },
};

/** The host's song length limit: "Over the 6 min limit" for a too-long result, or ''. */
function overLimit(video, display) {
  const limit = Number(display?.maxSongMin) || 0;
  return limit && Number.isFinite(video?.duration) && video.duration > limit * 60 ? `Over the ${limit} min limit` : '';
}

/**
 * Notices a song that just finished with a joke score, once per song. Calls `show(entry)` for it.
 * Songs that ended a while ago (seen on reload or reconnect) are skipped.
 */
const Scores = {
  // The newest finished song when the page first got the party's state (null if none had finished yet).
  // undefined until that first state arrives, so songs already sung before the page opened are skipped,
  // but the first song of the night still gets its score.
  seen: undefined,
  check(history, show) {
    const last = history?.[0];
    if (this.seen === undefined) {
      this.seen = last?.id ?? null;
      return;
    }
    if (!last || last.id === this.seen) return;
    this.seen = last.id;
    if (!Number.isFinite(last.score) || Date.now() - last.endedAt > 60_000) return;
    show(last);
  },
};
