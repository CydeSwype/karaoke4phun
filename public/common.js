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
      if (!res?.ok) return reject(new Error(res?.error || 'Something went wrong'));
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
