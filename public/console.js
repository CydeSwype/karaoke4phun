// The host console: the host's laptop view. Everything the host phone can do (run the queue, add songs for
// anyone, swap versions, change what the TV shows) laid out for a big screen with a keyboard.

const code = location.pathname.split('/').filter(Boolean).pop()?.toUpperCase() ?? '';

// Same host-key handling as the phone: take it out of the URL, remember it for this party. The TV page on this
// computer has already stored it, so opening the console from there needs no key in the address at all.
const hashKey = new URLSearchParams(location.hash.slice(1)).get('host');
if (hashKey) {
  store.set(`hostKey:${code}`, hashKey);
  history.replaceState(null, '', location.pathname);
}
const hostKey = store.get(`hostKey:${code}`) ?? (code === store.get('hostCode') ? store.get('hostKey') : null);

// Console browsers have no phone identity, so rate videos under their own saved id (one vote per video per host).
let voterId = store.get('voterId');
if (!voterId) {
  voterId = crypto.randomUUID();
  store.set('voterId', voterId);
}

const socket = io({ autoConnect: false });
let state = null;
let joined = false;
let joinToken = null;
let joinBase = null;
let playing = true;
let playTime = 0;
let playTimeAt = 0; // when the TV last reported; 0 until it does
let lastResults = [];
let replacing = null; // queue entry whose video is being swapped
let previewing = null; // { video, actionLabel }
let dragId = null;
const addedIds = new Set();
const fail = (e) => toast(e.message, { error: true });

$('#code').textContent = code;
document.title = `karaokefun · Host console · ${code}`;

// ---- connection -----------------------------------------------------------------

function setConn(text, kind) {
  const el = $('#conn');
  el.textContent = text;
  el.className = `conn ${kind}`;
}

// Joining waits for the TV page: until it opens the party, the server has no room for this code. Keep one quiet
// retry going with a growing gap, toast a problem once, and let the header say what we're waiting for.
const joiner = JoinRetry.create({
  attempt: () => call(socket, 'console:join', { code, hostKey }),
  shouldRetry: (err) => socket.connected && err.reason !== 'bad-host-key',
  onOk(res) {
    joinToken = res?.joinToken ?? null;
    renderJoinQr();
    renderAudienceLink();
    joined = true;
    Favs.load(socket);
    setConn('Connected', 'ok');
  },
  onFail(err, { repeat }) {
    setConn(err.reason === 'no-party' ? 'Waiting for the TV page' : 'Not connected', 'bad');
    if (!repeat) toast(err.message, { error: true, ms: 6000 });
  },
});

function join() {
  if (!hostKey) {
    setConn('No host key', 'bad');
    toast('Open the console from the TV page on this computer, or use the host link.', { error: true, ms: 8000 });
    return;
  }
  joiner.start();
}

socket.on('connect', join);
socket.on('disconnect', () => {
  joined = false;
  joiner.stop();
  setConn('Reconnecting…', 'bad');
});
// Try again straight away when the TV page on this computer opens the party, or when the host comes back to this tab.
window.addEventListener('focus', () => joiner.nudge());
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && joiner.nudge());
socket.on('room:notice', ({ message }) => toast(message));
socket.on('player:status', (s) => {
  playing = s.playing;
  playTime = s.time + (s.age ?? 0);
  playTimeAt = Date.now();
  renderPlayPause();
});
socket.on('room:state', (s) => {
  const limitChanged = state && state.display?.maxSongMin !== s.display?.maxSongMin;
  state = s;
  Waits.set(s.upcoming);
  if (limitChanged && lastResults.length) renderResults();
  if (replacing && !s.upcoming.some((e) => e.id === replacing.id)) stopReplacing();
  render();
});
socket.connect();

// ---- rendering ------------------------------------------------------------------

function render() {
  renderClaim();
  renderNow();
  renderQueue();
  renderHistory();
  renderForSinger();
  renderSettings();
  renderSingers();
}

const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function renderNow() {
  const now = state.nowPlaying;
  $('#now-card').classList.toggle('empty', !now);
  $('#now-singer').textContent = now ? now.singerName : 'Nobody yet';
  $('#now-title').textContent = now ? cleanTitle(now.title) : 'Add a song to get things going';
  if (now) $('#now-thumb').src = now.thumbnail;
  $('#now-star').innerHTML = now ? Favs.star(now, 'now', 'data-star-now') : '';
  const noScreen = Boolean(now) && state.screenOnline === false;
  $('#now-eyebrow').textContent = noScreen ? 'Up first' : 'Now singing';
  $('#now-wait').classList.toggle('hidden', !noScreen);
  $$('#controls button').forEach((b) => (b.disabled = !now || noScreen));
  renderTime();
}

function renderTime() {
  const now = state?.nowPlaying;
  if (!now || !playTimeAt || state.screenOnline === false) return void ($('#now-time').textContent = ''); // nothing reported by the TV yet
  const t = playing ? playTime + (Date.now() - playTimeAt) / 1000 : playTime;
  const total = now.duration ? ` / ${mmss(now.duration)}` : '';
  $('#now-time').textContent = `${playing ? 'Playing' : 'Paused'} · ${mmss(Math.max(0, t))}${total}`;
}
setInterval(renderTime, 1000);

function renderPlayPause() {
  const btn = $('#playpause');
  btn.textContent = playing ? '❚❚' : '▶';
  btn.title = playing ? 'Pause (Space)' : 'Play (Space)';
  btn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  renderTime();
}

function renderQueue() {
  const list = state.upcoming;
  $('#queue').innerHTML = list
    .map((e, i) => `
      <li draggable="true" data-id="${esc(e.id)}">
        <span class="n">${i + 1}</span>
        <img class="thumb" src="${esc(e.thumbnail)}" alt="Preview" data-act="preview" loading="lazy" draggable="false">
        <div><div class="who">${esc(e.singerName)}${Waits.label(e.id)}</div><div class="what clamp">${esc(cleanTitle(e.title))}</div></div>
        <div class="row-actions">
          ${Favs.star(e, e.id, 'data-star-q')}
          <button data-act="top" title="Play next" aria-label="Play next" ${i === 0 ? 'disabled' : ''}>⤒</button>
          <button data-act="up" title="Move up" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>▲</button>
          <button data-act="down" title="Move down" aria-label="Move down" ${i === list.length - 1 ? 'disabled' : ''}>▼</button>
          <button data-act="replace" title="Change version" aria-label="Change version">⇄</button>
          <button data-act="remove" class="danger" title="Remove" aria-label="Remove">✕</button>
        </div>
      </li>`)
    .join('');
  $('#queue-empty').classList.toggle('hidden', list.length > 0);
  $('#queue-count').textContent = list.length ? `· ${list.length}` : '';
  const custom = state.mode === 'custom';
  $('#fair-btn').classList.toggle('hidden', !custom);
  $('#order-note').textContent = custom ? 'Custom order: new songs go to the end.' : 'Fair rotation: one song per singer per round.';
  Waits.tick($('#queue'), playing);
}
setInterval(() => state && Waits.tick($('#queue'), playing), 15_000);

function renderHistory() {
  const h = state.history ?? [];
  $('#history-card').classList.toggle('hidden', h.length === 0);
  $('#history').innerHTML = h.map((e, i) => `<li><strong>${esc(e.singerName)}</strong> · ${esc(cleanTitle(e.title))}${Number.isFinite(e.score) ? ` <span class="h-score" title="Joke score">${e.score}</span>` : ''} ${Favs.star(e, i, 'data-star-h')}</li>`).join('');
}

function renderForSinger() {
  $('#for-row').classList.toggle('hidden', Boolean(replacing));
  const sel = $('#for-singer');
  const current = sel.value;
  const singers = [...state.singers].sort((a, b) => a.name.localeCompare(b.name));
  sel.innerHTML = [
    '<option value="">Choose a singer…</option>',
    ...singers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.guest ? ' (no phone)' : ''}</option>`),
    '<option value="new">Someone new…</option>',
  ].join('');
  sel.value = [...sel.options].some((o) => o.value === current) ? current : '';
  $('#new-singer').classList.toggle('hidden', sel.value !== 'new');
}

// ---- generated music vibe: the console remembers the last pick for the next party --------------------

$('#tv-vibe').innerHTML = Vibes.CHOICES.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
const rememberedVibe = () => {
  const id = store.get('musicVibe');
  return Vibes.CHOICES.some((v) => v.id === id) ? id : null;
};
let sentRememberedVibe = false;
function setVibe(id) {
  store.set('musicVibe', id);
  $('#tv-vibe').value = id;
  call(socket, 'admin:display', { musicVibe: id }).catch(fail);
}

function renderSettings() {
  $('#tv-sidebar').checked = state.display?.sidebar !== false;
  $('#tv-music').checked = state.display?.music !== false;
  const generated = state.display?.musicGenerated === true;
  $('#tv-music-gen').checked = generated;
  $('#gen-settings').classList.toggle('hidden', !generated);
  $('#tv-music-fx').checked = state.display?.musicFx === true;
  const vibe = state.display?.musicVibe;
  if (vibe) $('#tv-vibe').value = vibe;
  else if (rememberedVibe() && !sentRememberedVibe) {
    // A new party: carry over the vibe this host picked last time.
    sentRememberedVibe = true;
    setVibe(rememberedVibe());
  } else $('#tv-vibe').value = Vibes.DEFAULT;
  $('#tv-control').value = state.display?.control ?? 'singer';
  $('#tv-scan').checked = !!state.display?.scanToJoin;
  $('#tv-maxlen').value = String(state.display?.maxSongMin ?? 0);
  $('#tv-scores').checked = state.display?.scores !== false;
}

function renderSingers() {
  const singers = [...state.singers].sort((a, b) => b.sung + b.queued - (a.sung + a.queued) || a.name.localeCompare(b.name));
  const max = Math.max(1, ...singers.map((s) => s.sung + s.queued));
  $('#singers').innerHTML = singers.length
    ? singers
        .map((s) => `
          <li>
            <strong>${esc(s.name)}${s.guest ? ' <span class="faint">(no phone)</span>' : ''}</strong>
            <span class="counts">${s.sung} sung · ${s.queued} queued
              <button class="btn ghost small" data-rename="${esc(s.id)}" aria-label="Rename ${esc(s.name)}">✎</button>
              <button class="btn ghost small" data-kick="${esc(s.id)}" aria-label="Remove ${esc(s.name)}">✕</button>
            </span>
            <span class="bar"><i style="width:${Math.round(((s.sung + s.queued) / max) * 100)}%"></i></span>
          </li>`)
        .join('')
    : '<li class="faint">Nobody has joined yet.</li>';
  refreshBans();
}

async function refreshBans() {
  if (!joined) return;
  try {
    const { bans } = await call(socket, 'admin:bans');
    $('#bans-box').classList.toggle('hidden', !bans.length);
    $('#bans').innerHTML = bans
      .map((b) => `<li><strong>${esc(b.name)}</strong>
        <span class="counts">${b.minutesLeft} min left <button class="btn ghost small" data-unban="${esc(b.id)}">Let back in</button></span></li>`)
      .join('');
  } catch {}
}

$('#singers-card').addEventListener('click', (ev) => {
  const rename = ev.target.closest('[data-rename]');
  const kick = ev.target.closest('[data-kick]');
  if (rename) {
    const s = state.singers.find((x) => x.id === rename.dataset.rename);
    const name = prompt('New name', s?.name ?? '');
    if (name && name.trim()) call(socket, 'admin:rename', { singerId: rename.dataset.rename, name: name.trim() }).catch(fail);
  } else if (kick) {
    const s = state.singers.find((x) => x.id === kick.dataset.kick);
    if (!confirm(`Remove ${s?.name ?? 'this singer'} and their queued songs?`)) return;
    const ban = confirm('Also block them from rejoining for a few hours?\n\nOK = block, Cancel = just remove');
    call(socket, 'admin:kick', { singerId: kick.dataset.kick, ban }).then(refreshBans).catch(fail);
  }
});
$('#bans').addEventListener('click', (ev) => {
  const unban = ev.target.closest('[data-unban]');
  if (unban) call(socket, 'admin:unban', { banId: unban.dataset.unban }).then(refreshBans).catch(fail);
});
$('#tv-scan').addEventListener('change', (ev) => call(socket, 'admin:display', { scanToJoin: ev.target.checked }).catch(fail));
$('#tv-maxlen').addEventListener('change', (ev) => call(socket, 'admin:display', { maxSongMin: Number(ev.target.value) }).catch(fail));
$('#tv-scores').addEventListener('change', (ev) => call(socket, 'admin:display', { scores: ev.target.checked }).catch(fail));
$('#recap-btn').addEventListener('click', () => Recap.open(socket));

let audienceBase = null;
function renderAudienceLink() {
  if (audienceBase) $('#audience-link').href = joinToken ? `${audienceBase}#j=${joinToken}` : audienceBase;
}
function renderJoinQr() {
  if (!joinBase) return;
  $('#join-qr').src = `/api/qr?url=${encodeURIComponent(joinToken ? `${joinBase}#j=${joinToken}` : joinBase)}`;
}

function renderClaim() {
  const claimed = Boolean(state?.claimed);
  $('#claim-text').textContent = Claim.line(claimed);
  $('#claim-btn').textContent = claimed ? 'Let this room go' : 'Keep this room';
  $('#rotate-btn').classList.toggle('hidden', !claimed);
  $('#copy-host-link').classList.toggle('hidden', !claimed);
}
$('#claim-btn').addEventListener('click', async () => {
  const wasClaimed = Boolean(state?.claimed);
  try {
    await Claim.toggle(socket, wasClaimed);
    toast(wasClaimed ? 'Room released. It will expire when the party is idle.' : 'Room kept. Copy your host link too, in case you switch computers.');
  } catch (err) { fail(err); }
});
$('#rotate-btn').addEventListener('click', async () => {
  try {
    ({ joinToken } = await call(socket, 'room:rotate'));
    renderJoinQr();
    renderAudienceLink();
    toast('New QR code. Anything printed from the old one no longer lets new phones in under "scan to join".');
  } catch (err) { fail(err); }
});
$('#copy-host-link').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(`${location.origin}/r/${code}#host=${hostKey}`);
    toast('Copied. Keep it somewhere safe: it is the only way back into this room from another computer.', { ms: 6000 });
  } catch { toast('Your browser would not let me copy that.', { error: true }); }
});
socket.on('room:token', (t) => { joinToken = t.joinToken; renderJoinQr(); renderAudienceLink(); });

fetch('/api/config')
  .then((r) => r.json())
  .then(({ baseUrl, searchEnabled }) => {
    const joinUrl = `${baseUrl}/r/${code}`;
    const audienceUrl = `${baseUrl}/a/${code}`;
    joinBase = joinUrl;
    renderJoinQr();
    $('#join-url').textContent = joinUrl.replace(/^https?:\/\//, '');
    audienceBase = audienceUrl;
    renderAudienceLink();
    $('#audience-link').textContent = audienceUrl.replace(/^https?:\/\//, '');
    if (!searchEnabled) {
      $('#q').placeholder = 'Paste a YouTube link';
      $('#search-hint').textContent = 'Search isn’t set up on this server yet. Paste a YouTube link instead.';
      $('#karaoke-only').closest('label').classList.add('hidden');
    }
  });

// ---- playback -------------------------------------------------------------------

const toggleMusic = () => state && call(socket, 'admin:display', { music: state.display?.music === false }).catch(fail);
const toggleSidebar = () => state && call(socket, 'admin:display', { sidebar: state.display?.sidebar === false }).catch(fail);
const togglePlay = () => {
  if (!state?.nowPlaying) return;
  playing = !playing; // optimistic; the TV confirms with player:status
  renderPlayPause();
  call(socket, 'player:command', { action: playing ? 'play' : 'pause' }).catch(fail);
};
const restart = () => state?.nowPlaying && call(socket, 'player:command', { action: 'restart' }).catch(fail);
const skip = () => {
  const now = state?.nowPlaying;
  if (now && confirm(`Skip ${now.singerName}'s song?`)) call(socket, 'song:skip', { entryId: now.id }).catch(fail);
};

$('#controls').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button');
  if (!btn) return;
  if (btn.id === 'playpause') togglePlay();
  else if (btn.dataset.cmd === 'skip') skip();
  else if (btn.dataset.cmd === 'restart') restart();
});

$('#tv-sidebar').addEventListener('change', (ev) => call(socket, 'admin:display', { sidebar: ev.target.checked }).catch(fail));
$('#tv-music').addEventListener('change', (ev) => call(socket, 'admin:display', { music: ev.target.checked }).catch(fail));
$('#tv-music-fx').addEventListener('change', (ev) => call(socket, 'admin:display', { musicFx: ev.target.checked }).catch(fail));
$('#tv-music-gen').addEventListener('change', (ev) => call(socket, 'admin:display', { musicGenerated: ev.target.checked }).catch(fail));
$('#tv-vibe').addEventListener('change', (ev) => setVibe(ev.target.value));
$('#vibe-shuffle').addEventListener('click', () => setVibe(Vibes.shuffle($('#tv-vibe').value)));
$('#tv-control').addEventListener('change', (ev) => call(socket, 'admin:display', { control: ev.target.value }).catch(fail));
$('#fair-btn').addEventListener('click', () => call(socket, 'admin:fair').catch(fail));

// ---- queue: buttons and drag to reorder -----------------------------------------------

// ---- favorites ------------------------------------------------------------------------------------------

const starToggle = (video) => Favs.toggle(socket, video).catch(fail);
function renderFavs() {
  $('#fav-count').textContent = Favs.list.length ? `(${Favs.list.length})` : '';
  $('#fav-list').innerHTML = Favs.rows($('#fav-filter').value, replacing ? 'Use this' : 'Add');
  if (state) { renderNow(); renderQueue(); renderHistory(); }
  if (lastResults.length) renderResults();
}
Favs.init(socket, renderFavs);
$('#fav-filter').addEventListener('input', renderFavs);
$('#fav-list').addEventListener('click', async (ev) => {
  const add = ev.target.closest('[data-fav-add]');
  const star = ev.target.closest('[data-fav-star]');
  const row = ev.target.closest('[data-fav-preview]');
  if (add) { if (!add.disabled) { add.disabled = true; if (!(await addVideo(Favs.list[Number(add.dataset.favAdd)]))) add.disabled = false; } }
  else if (star) starToggle(Favs.list[Number(star.dataset.favStar)]);
  else if (row) openPreview(Favs.list[Number(row.dataset.favPreview)], replacing ? 'Use this version' : 'Add to queue');
});
$('#now-star').addEventListener('click', (ev) => { if (ev.target.closest('[data-star-now]') && state?.nowPlaying) starToggle(state.nowPlaying); });
$('#history').addEventListener('click', (ev) => { const b = ev.target.closest('[data-star-h]'); if (b) starToggle(state.history[Number(b.dataset.starH)]); });

$('#queue').addEventListener('click', (ev) => {
  const sq = ev.target.closest('[data-star-q]');
  if (sq) return void starToggle(state.upcoming.find((e) => e.id === sq.dataset.starQ));
  const btn = ev.target.closest('[data-act]');
  const id = btn?.closest('li')?.dataset.id;
  const idx = state.upcoming.findIndex((e) => e.id === id);
  const entry = state.upcoming[idx];
  if (!entry || btn.disabled) return;
  const act = btn.dataset.act;
  if (act === 'preview') openPreview(entry, null);
  else if (act === 'replace') startReplacing(entry);
  else if (act === 'remove') {
    if (confirm(`Remove ${entry.singerName}'s song “${cleanTitle(entry.title)}”?`)) call(socket, 'song:remove', { entryId: id }).catch(fail);
  } else {
    const toIndex = act === 'top' ? 0 : idx + (act === 'up' ? -1 : 1);
    call(socket, 'admin:move', { entryId: id, toIndex }).catch(fail);
  }
});

const clearDropMarks = () => $$('#queue li').forEach((li) => li.classList.remove('dragging', 'drop-before', 'drop-after'));
$('#queue').addEventListener('dragstart', (ev) => {
  const li = ev.target.closest('li');
  if (!li) return;
  dragId = li.dataset.id;
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('text/plain', dragId);
  li.classList.add('dragging');
});
$('#queue').addEventListener('dragover', (ev) => {
  const li = ev.target.closest('li');
  if (!dragId || !li || li.dataset.id === dragId) return;
  ev.preventDefault();
  const after = ev.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
  $$('#queue li').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  li.classList.add(after ? 'drop-after' : 'drop-before');
});
$('#queue').addEventListener('drop', (ev) => {
  const li = ev.target.closest('li');
  if (!dragId || !li) return;
  ev.preventDefault();
  const list = state.upcoming;
  const from = list.findIndex((e) => e.id === dragId);
  let to = list.findIndex((e) => e.id === li.dataset.id);
  if (ev.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2) to += 1;
  if (from < to) to -= 1; // the dragged song leaves its old slot first
  const id = dragId;
  dragId = null;
  clearDropMarks();
  if (to !== from) call(socket, 'admin:move', { entryId: id, toIndex: to }).catch(fail);
});
$('#queue').addEventListener('dragend', () => {
  dragId = null;
  clearDropMarks();
});

// ---- search and adding songs ------------------------------------------------------------

$('#karaoke-only').checked = store.get('karaokeOnly') !== '0';
$('#karaoke-only').addEventListener('change', (ev) => store.set('karaokeOnly', ev.target.checked ? '1' : '0'));
$('#for-singer').addEventListener('change', () => {
  $('#new-singer').classList.toggle('hidden', $('#for-singer').value !== 'new');
  if ($('#for-singer').value === 'new') $('#new-singer').focus();
});

async function runSearch(q) {
  $('#results').innerHTML = '<li class="faint" style="display:block;cursor:default">Searching…</li>';
  try {
    const karaoke = $('#karaoke-only').checked ? '1' : '0';
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&karaoke=${karaoke}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Search failed');
    lastResults = body.results;
    if (!lastResults.length) {
      $('#results').innerHTML = '<li class="faint" style="display:block;cursor:default">No results. Try different words, or turn off “Karaoke versions only”.</li>';
      return;
    }
    await Votes.load(socket, lastResults, voterId);
    renderResults();
  } catch (err) {
    $('#results').innerHTML = '';
    fail(err);
  }
}

function renderResults() {
  const label = replacing ? 'Use this' : 'Add';
  $('#results').innerHTML = lastResults
    .map((v, i) => {
      const added = !replacing && addedIds.has(v.videoId);
      const meta = [v.channel, fmtDuration(v.duration)].filter(Boolean).join(' · ');
      const tooLong = overLimit(v, state?.display); // the host may still add it
      return `
        <li data-preview="${i}">
          <img class="thumb" src="${esc(v.thumbnail)}" alt="Preview" loading="lazy">
          <div><div class="r-title clamp">${esc(v.title)}</div><div class="r-meta">${esc(meta)} · ${tooLong ? `<span class="too-long" title="Guests can't add this one. You can.">${esc(tooLong)}</span>` : 'click to preview'}</div>${Votes.controls(v, i)} ${Favs.star(v, i)}</div>
          <button class="btn small${added ? ' added' : ''}" data-add="${i}">${added ? 'Added' : label}</button>
        </li>`;
    })
    .join('');
}

$('#search-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const q = $('#q').value.trim();
  if (q) runSearch(q);
});

/** Who a new song is for: { id } or { name }, or null (with a message) if the host hasn't picked yet. */
function chosenSinger() {
  const v = $('#for-singer').value;
  if (!v) {
    toast('Choose who this song is for first.', { error: true });
    $('#for-singer').focus();
    return null;
  }
  if (v === 'new') {
    const name = $('#new-singer').value.trim();
    if (!name) {
      toast('Type the new singer’s name.', { error: true });
      $('#new-singer').focus();
      return null;
    }
    return { name };
  }
  return { id: v };
}

async function addVideo(video) {
  if (replacing) return replaceWith(video);
  const forSinger = chosenSinger();
  if (!forSinger) return false;
  try {
    const { position, waitSec, singerName } = await call(socket, 'song:add', { video, forSinger });
    addedIds.add(video.videoId);
    const when = Number.isFinite(waitSec) ? `, ${waitSec < 60 ? 'any minute now' : fmtWait(waitSec)}` : '';
    toast(position === 0 ? `Playing now for ${singerName} 🎤` : `Added for ${singerName}: #${position} in line${when}`);
    if (forSinger.name) $('#new-singer').value = ''; // they exist now; pick them from the list next time
    renderResults();
    return true;
  } catch (err) {
    fail(err);
    return false;
  }
}

$('#results').addEventListener('click', async (ev) => {
  const star = ev.target.closest('[data-star]');
  if (star) return void starToggle(lastResults[Number(star.dataset.star)]);
  const vote = ev.target.closest('[data-vote]');
  if (vote) {
    await Votes.cast(socket, lastResults, vote, voterId).catch(fail);
    renderResults();
    return;
  }
  const btn = ev.target.closest('[data-add]');
  if (btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    if (!(await addVideo(lastResults[Number(btn.dataset.add)]))) btn.disabled = false;
    return;
  }
  const row = ev.target.closest('[data-preview]');
  if (row) openPreview(lastResults[Number(row.dataset.preview)], replacing ? 'Use this version' : 'Add to queue');
});

// ---- replacing a queued song's version ----------------------------------------------------

function startReplacing(entry) {
  replacing = entry;
  $('#replace-what').textContent = `${cleanTitle(entry.title)} (${entry.singerName})`;
  $('#replace-banner').classList.remove('hidden');
  $('#add-title').textContent = 'Change version';
  renderForSinger();
  $('#q').value = cleanTitle(entry.title);
  runSearch($('#q').value);
}

function stopReplacing() {
  replacing = null;
  $('#replace-banner').classList.add('hidden');
  $('#add-title').textContent = 'Add a song';
  if (state) renderForSinger();
  renderResults();
}

async function replaceWith(video) {
  try {
    await call(socket, 'song:replace', { entryId: replacing.id, video });
    toast(`Swapped in the new version for ${replacing.singerName}`);
    stopReplacing();
    return true;
  } catch (err) {
    fail(err);
    return false;
  }
}
$('#replace-cancel').addEventListener('click', stopReplacing);

// ---- preview ----------------------------------------------------------------------------

function openPreview(video, actionLabel) {
  previewing = { video, actionLabel };
  const src = `https://www.youtube.com/embed/${encodeURIComponent(video.videoId)}?autoplay=1&rel=0`;
  $('#preview-frame').innerHTML = `<iframe src="${src}" title="Preview" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  $('#preview-title').textContent = video.title;
  $('#preview-meta').textContent = [video.channel, fmtDuration(video.duration)].filter(Boolean).join(' · ');
  $('#preview-action').textContent = actionLabel ?? '';
  $('#preview-action').classList.toggle('hidden', !actionLabel);
  $('#preview').classList.remove('hidden');
}

function closePreview() {
  previewing = null;
  $('#preview-frame').innerHTML = ''; // stops playback
  $('#preview').classList.add('hidden');
}
$('#preview-close').addEventListener('click', closePreview);
$('#preview').addEventListener('click', (ev) => ev.target.id === 'preview' && closePreview());
$('#preview-action').addEventListener('click', async () => {
  if (await addVideo(previewing.video)) closePreview();
});

// ---- keyboard -----------------------------------------------------------------------------

Shortcuts.init([
  ['/', 'Search for a song'],
  ['Space', 'Pause / play on the TV'],
  ['N / →', 'Skip the current song'],
  ['R', 'Restart the current song'],
  ['S', 'Show or hide the TV’s queue sidebar'],
  ['M', 'Turn between-song music on or off'],
  ['Esc', 'Close the preview or this list'],
]);
document.addEventListener('keydown', (ev) => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === 'Escape') {
    if (previewing) closePreview();
    else if (replacing) stopReplacing();
    return;
  }
  if (ev.target.closest('input, textarea, select') || previewing) return;
  const key = ev.key.toLowerCase();
  if (key === '/') {
    ev.preventDefault();
    $('#q').focus();
    $('#q').select();
  } else if (key === ' ') {
    ev.preventDefault();
    togglePlay();
  } else if (key === 'n' || key === 'arrowright') skip();
  else if (key === 'r') restart();
  else if (key === 's') toggleSidebar();
  else if (key === 'm') toggleMusic();
});

// ---- screens: the singer screen and the audience screen ------------------------------------
// The console is mission control for what's showing where. It can start the singer screen on a Chromecast or
// a display plugged into this computer, send the audience screen to another Chromecast (through a small helper
// window, since each browser tab can only hold one cast), see what's connected, and disconnect any of it.
// Tabs on this computer talk over a BroadcastChannel.

const castCh = 'BroadcastChannel' in window ? new BroadcastChannel('karaokefun-cast') : null;
const screens = {
  tv: { on: false, device: '', via: '', owner: '', playingHere: false },
  aud: { on: false, device: '', via: '', owner: '' },
};
let tvWindow = null; // the TV window we opened on a connected display
let audWindow = null; // the audience window we opened on a connected display
let audWatch = null;
let tvWatch = null;

function renderScreens() {
  const { tv, aud } = screens;
  const extended = Boolean(window.screen?.isExtended);
  $('#screen-tv-status').textContent = tv.on
    ? tv.via === 'display'
      ? `Showing on ${tv.device} (connected display)`
      : `Playing on ${tv.device} (Chromecast)`
    : tv.playingHere
      ? 'The TV tab on this computer is playing the party.'
      : 'Not on a TV from here yet.';
  $('#screen-tv').classList.toggle('on', tv.on);
  $('#tv-cast').classList.toggle('hidden', tv.on);
  $('#tv-display').classList.toggle('hidden', tv.on || !extended);
  $('#tv-stop').classList.toggle('hidden', !tv.on);
  $('#screen-aud-status').textContent = aud.on
    ? aud.via === 'display'
      ? `Showing on ${aud.device} (connected display)`
      : `Showing on ${aud.device} (Chromecast). Keep the small cast window open.`
    : 'Not on a second screen.';
  $('#screen-aud').classList.toggle('on', aud.on);
  $('#aud-open').classList.toggle('hidden', aud.on);
  $('#aud-display').classList.toggle('hidden', aud.on || !extended);
  $('#aud-stop').classList.toggle('hidden', !aud.on);
}

/** The singer screen changed hands: remember it and tell the TV tab (so it goes quiet or wakes up). */
function setTv(on, device, via, owner) {
  screens.tv = { ...screens.tv, on, device: on ? device : '', via: on ? via : '', owner: on ? owner : '' };
  renderScreens();
  if (owner === 'console') castCh?.postMessage({ type: 'state', casting: on, device: screens.tv.device, via, from: 'console' });
}

CastSender.init({
  party: () => (hostKey ? { code, hostKey } : null),
  onChange: (on, device) => setTv(on, device, 'cast', 'console'),
});

async function useDisplay() {
  if (!window.getScreenDetails) return toast('This needs Chrome or Edge to find the connected display.', { error: true });
  if (!hostKey) return toast('Open the console from the TV page on this computer first.', { error: true });
  let details;
  try {
    details = await window.getScreenDetails();
  } catch {
    return toast('Allow “window management” in the address bar so karaokefun can find the display.', { error: true, ms: 6000 });
  }
  const others = details.screens.filter((s) => s !== details.currentScreen);
  if (!others.length) return toast('No second screen found.', { error: true });
  const target = others.find((s) => !s.isInternal) ?? others[0];
  tvWindow = window.open(
    `/cast#party=${code}&key=${hostKey}`,
    'karaokefun-tv',
    `popup=yes,left=${target.left},top=${target.top},width=${target.width},height=${target.height}`,
  );
  if (!tvWindow) return toast('The browser blocked the TV window. Allow pop-ups for this site and try again.', { error: true, ms: 6000 });
  setTv(true, target.label || 'the connected display', 'display', 'console');
  toast('Click the TV screen once to start it (sound needs a click).', { ms: 6000 });
  clearInterval(tvWatch);
  tvWatch = setInterval(() => tvWindow?.closed && stopTv(), 1000);
}

function stopTv() {
  if (screens.tv.owner === 'console') {
    clearInterval(tvWatch);
    if (tvWindow) {
      if (!tvWindow.closed) tvWindow.close();
      tvWindow = null;
      setTv(false, '', '', 'console');
    } else CastSender.stop();
  } else castCh?.postMessage({ type: 'stop' }); // the TV tab holds this one
}

/** Picks which second display to use: the only one, or asks when there are several. */
async function pickDisplay(what) {
  if (!window.getScreenDetails) return void toast('This needs Chrome or Edge to find the connected display.', { error: true });
  let details;
  try {
    details = await window.getScreenDetails();
  } catch {
    return void toast('Allow “window management” in the address bar so karaokefun can find the display.', { error: true, ms: 6000 });
  }
  const others = details.screens.filter((s) => s !== details.currentScreen);
  if (!others.length) return void toast('No second screen found.', { error: true });
  if (others.length === 1) {
    if (screens.tv.via === 'display' && !confirm(`Your only second screen is already showing the singer screen. Put the ${what} there too? It will cover it.`)) return;
    return others[0];
  }
  const answer = prompt(`Which screen for the ${what}?\n${others.map((s, i) => `${i + 1}: ${s.label || `Display ${i + 1}`}`).join('\n')}`, '1');
  return others[Number(answer) - 1];
}

async function useAudienceDisplay() {
  const target = await pickDisplay('audience screen');
  if (!target) return;
  audWindow = window.open(
    `/a/${code}?fs=1${joinToken ? `#j=${joinToken}` : ''}`,
    'karaokefun-audience-display',
    `popup=yes,left=${target.left},top=${target.top},width=${target.width},height=${target.height}`,
  );
  if (!audWindow) return void toast('The browser blocked the window. Allow pop-ups for this site and try again.', { error: true, ms: 6000 });
  screens.aud = { on: true, device: target.label || 'the connected display', via: 'display', owner: 'console' };
  renderScreens();
  toast('Click that screen once for full screen.', { ms: 5000 });
  clearInterval(audWatch);
  audWatch = setInterval(() => audWindow?.closed && stopAudience(), 1000);
}

function stopAudience() {
  if (audWindow) {
    clearInterval(audWatch);
    if (!audWindow.closed) audWindow.close();
    audWindow = null;
    screens.aud = { on: false, device: '', via: '', owner: '' };
    renderScreens();
  } else castCh?.postMessage({ type: 'stop-audience' });
}

function openAudienceCast() {
  const win = window.open(
    `/audience-cast?code=${encodeURIComponent(code)}${joinToken ? `#j=${joinToken}` : ''}`,
    'karaokefun-audience-cast',
    'popup=yes,width=440,height=360',
  );
  if (!win) toast('The browser blocked the cast window. Allow pop-ups for this site and try again.', { error: true, ms: 6000 });
}

if (castCh) {
  castCh.onmessage = (ev) => {
    const m = ev.data;
    if (m?.type === 'state' && m.from === 'tv') {
      screens.tv = { on: m.casting, device: m.device, via: m.via, owner: m.casting ? 'tv' : '', playingHere: Boolean(m.playingHere) };
      renderScreens();
    }
    if (m?.type === 'audience') {
      screens.aud = { on: m.on, device: m.device, via: 'cast', owner: m.on ? 'cast-window' : '' };
      renderScreens();
    }
    if (m?.type === 'stop') CastSender.stop(); // a no-op unless this tab holds the session
    if (m?.type === 'room' && m.code === code) joiner.nudge(); // the TV page just opened this party
  };
  castCh.postMessage({ type: 'ask' });
}

// The host phone's QR code carries the host key, so it stays hidden until asked for (this screen may be shared).
$('#host-qr-toggle').addEventListener('click', () => {
  const box = $('#host-qr-box');
  const show = box.classList.contains('hidden');
  if (show) {
    if (!joinBase || !hostKey) return toast('Not ready yet. Try again in a moment.', { error: true });
    $('#host-qr').src = `/api/qr?url=${encodeURIComponent(`${joinBase}#host=${hostKey}`)}`;
  } else $('#host-qr').removeAttribute('src');
  box.classList.toggle('hidden', !show);
  $('#host-qr-toggle').textContent = show ? 'Hide host phone QR' : 'Show host phone QR';
});

// The same host key works on any device: the phone view on a phone, this console on a laptop.
if (hostKey) $('#phone-view').href = `/r/${code}#host=${hostKey}`;
$('#copy-console-link').addEventListener('click', async () => {
  if (!hostKey) return toast('Not ready yet. Try again in a moment.', { error: true });
  try {
    await navigator.clipboard.writeText(`${location.origin}/console/${code}#host=${hostKey}`);
    toast('Copied. Anyone with this link can run the party, so only send it to yourself.', { ms: 5000 });
  } catch {
    toast('Your browser would not let me copy that.', { error: true });
  }
});

$('#tv-display').addEventListener('click', useDisplay);
$('#tv-cast').addEventListener('click', async () => {
  if (!(await CastSender.request())) toast('Casting needs Chrome on a computer. On a phone, use the Cast button on the TV page instead.', { error: true, ms: 6000 });
});
$('#tv-stop').addEventListener('click', stopTv);
$('#aud-open').addEventListener('click', openAudienceCast);
$('#aud-stop').addEventListener('click', stopAudience);
$('#aud-display').addEventListener('click', useAudienceDisplay);
window.screen?.addEventListener?.('change', renderScreens);
renderScreens();
