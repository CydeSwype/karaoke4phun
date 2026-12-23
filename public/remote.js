// The phone remote: pick a name, search YouTube, preview and queue songs, control playback.
// Opened from the TV's host QR code (#host=…), it also gets host tools: reorder the queue,
// add songs for other people, swap versions, and control what the TV shows.

const code = location.pathname.split('/').filter(Boolean).pop()?.toUpperCase() ?? '';
let clientId = store.get('clientId');
if (!clientId) {
  clientId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  store.set('clientId', clientId);
}

// Take the host key out of the URL so it isn't shared by accident, and remember it for this party.
const hashParams = new URLSearchParams(location.hash.slice(1));
const hashKey = hashParams.get('host');
if (hashKey) store.set(`hostKey:${code}`, hashKey);
// The QR code also carries a join token, which parties set to "scan to join" require.
const hashToken = hashParams.get('j');
if (hashToken) store.set(`joinToken:${code}`, hashToken);
// A party just started from this phone (the home page's Host button): show the TV setup steps once joined.
let showSetup = hashParams.get('setup') === '1';
if (hashKey || hashToken) history.replaceState(null, '', location.pathname);
const hostKey = store.get(`hostKey:${code}`);
const joinToken = store.get(`joinToken:${code}`);

const socket = io({ autoConnect: false });
let state = null;
let joined = false;
let isAdmin = false;
let playing = true;
let lastResults = [];
let replacing = null; // queue entry whose video is being swapped
let openActions = null; // queue entry whose action row is open
let previewing = null; // { video, action }
const addedIds = new Set();

$('#code').textContent = code;

// ---- joining --------------------------------------------------------------------

async function join(name) {
  try {
    const res = await call(socket, 'remote:join', { code, clientId, name, hostKey, joinToken });
    store.set('name', res.name);
    $('#waiting').classList.add('hidden');
    joined = true;
    isAdmin = res.isAdmin;
    if (hostKey && !isAdmin) toast('That host link is out of date. Scan the host QR code on the TV again (press H).', { error: true, ms: 6000 });
    $('#me').textContent = res.name;
    $('#me').classList.remove('hidden');
    $('#host-badge').classList.toggle('hidden', !isAdmin);
    $('#host-tab').classList.toggle('hidden', !isAdmin);
    renderSearchStatus();
    // The same host on a laptop: point them at the big-screen view of the same controls (same key, nothing to sign in to).
    if (isAdmin && matchMedia('(min-width: 900px) and (pointer: fine)').matches) {
      $('#console-link').href = `/console/${code}#host=${hostKey}`;
      $('#console-banner').classList.remove('hidden');
    }
    if (isAdmin) {
      CastSender.init({
        party: () => ({ code, hostKey }),
        onChange: (on, device) => {
          phoneCast = { on, device: on ? device : '' };
          renderTvSetup();
        },
      });
      store.set('phoneParty', code); // the home page offers "Back to party" on this phone
      if (showSetup) openTvSetup();
      showSetup = false;
    }
    if (isAdmin) {
      $('#fav-panel').classList.remove('hidden');
      Favs.load(socket);
    }
    $('#name-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    if (state) render();
    Install.offer();
  } catch (err) {
    if (err.notStarted) {
      // A kept room whose host hasn't started tonight's party: wait here and try again until they do.
      $('#name-screen').classList.add('hidden');
      $('#app').classList.add('hidden');
      $('#waiting').classList.remove('hidden');
      setTimeout(() => socket.connected && join(name), 5000);
      return;
    }
    // Already in the party: the TV may just not have reconnected after a server restart, so retry quietly.
    if (joined) setTimeout(() => socket.connected && join(name), 3000);
    else {
      toast(err.message, { error: true, ms: 6000 });
      $('#other-party').classList.remove('hidden');
    }
  }
}

function askName() {
  $('#app').classList.add('hidden');
  $('#name-screen').classList.remove('hidden');
  $('#name-input').value = store.get('name') ?? '';
  $('#name-input').focus();
}

$('#name-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const name = $('#name-input').value.trim();
  if (name) join(name);
});
$('#me').addEventListener('click', askName);

socket.on('connect', () => {
  const name = store.get('name');
  if (name) join(name);
  else askName();
});
socket.on('disconnect', () => toast('Reconnecting to the party…', { error: true }));
socket.on('room:notice', ({ message }) => toast(message));
socket.on('me:renamed', ({ name }) => {
  store.set('name', name);
  $('#me').textContent = name;
  toast(`The host changed your name to ${name}`);
});
socket.on('room:kicked', ({ banned }) => {
  joined = false;
  socket.disconnect(); // no automatic rejoining
  $('#app').classList.add('hidden');
  $('#name-screen').classList.add('hidden');
  $('#kicked').classList.remove('hidden');
  $('#kicked-note').textContent = banned ? "You can't rejoin this party for a while." : 'You can ask the host to let you back in.';
});
socket.on('player:status', (s) => {
  playing = s.playing;
  renderPlayPause();
});
socket.on('room:state', (s) => {
  const limitChanged = state && state.display?.maxSongMin !== s.display?.maxSongMin;
  state = s;
  Waits.set(s.upcoming);
  if (limitChanged && lastResults.length) renderResults();
  // The joke score for your own song, as it ends (the TV shows everyone's).
  Scores.check(s.history, (e) => e.singerId === clientId && toast(`🎤 You scored ${e.score}! ${e.line}`, { ms: 6000 }));
  if (replacing && !s.upcoming.some((e) => e.id === replacing.id)) stopReplacing();
  render();
});
socket.connect();

// ---- rendering ------------------------------------------------------------------

function render() {
  renderTvSetup();
  renderNow();
  renderQueue();
  renderForSinger();
  if (isAdmin) renderHostTab();
}

function renderNow() {
  const now = state.nowPlaying;
  const noScreen = Boolean(now) && state.screenOnline === false;
  $('#controls').classList.toggle('hidden', !canControl() || noScreen);
  $('#now-eyebrow').textContent = noScreen ? 'Up first' : 'Now singing';
  $('#now-wait').classList.toggle('hidden', !noScreen);
  $('#now-card').classList.toggle('empty', !now);
  $('#now-singer').textContent = now ? now.singerName : 'Nobody yet';
  $('#now-title').textContent = now ? cleanTitle(now.title) : 'Add a song to get things going';
  if (now) $('#now-thumb').src = now.thumbnail;
}

// Mirrors the server's rule: the host, or the current singer unless the host limited it to themselves.
function canControl() {
  const mode = state?.display?.control ?? 'singer';
  return isAdmin || (mode === 'singer' && state?.nowPlaying?.singerId === clientId);
}

function renderPlayPause() {
  const btn = $('#playpause');
  btn.textContent = playing ? '❚❚' : '▶';
  btn.title = playing ? 'Pause' : 'Play';
  btn.setAttribute('aria-label', btn.title);
}

function renderQueue() {
  const list = state.upcoming;
  $('#queue').innerHTML = list
    .map((e, i) => {
      const mine = e.singerId === clientId;
      const canEdit = mine || isAdmin;
      const open = openActions === e.id;
      const actions = !open ? '' : `
        <div class="actions">
          ${isAdmin ? `
            <button data-act="up" ${i === 0 ? 'disabled' : ''}>▲ Up</button>
            <button data-act="down" ${i === list.length - 1 ? 'disabled' : ''}>▼ Down</button>
            <button data-act="top" ${i === 0 ? 'disabled' : ''}>Play next</button>` : ''}
          <button data-act="preview">Preview</button>
          <button data-act="replace">Change version</button>
          <button data-act="remove" class="danger">Remove</button>
        </div>`;
      return `
        <li class="${mine ? 'mine' : ''}" data-id="${esc(e.id)}">
          <span class="n">${i + 1}</span>
          <img class="thumb" src="${esc(e.thumbnail)}" alt="Preview" data-act="preview" loading="lazy">
          <div><div class="who">${esc(mine ? `${e.singerName} (you)` : e.singerName)}${Waits.label(e.id)}</div><div class="what clamp">${esc(cleanTitle(e.title))}</div></div>
          ${canEdit ? `<button class="more" data-act="more" aria-label="Song options" aria-expanded="${open}">⋯</button>` : '<span></span>'}
          ${actions}
        </li>`;
    })
    .join('');
  $('#queue-empty').classList.toggle('hidden', list.length > 0);
  $('#queue-badge').textContent = list.length;
  $('#queue-badge').classList.toggle('hidden', list.length === 0);

  const banner = $('#order-banner');
  banner.classList.toggle('hidden', !isAdmin || state.mode !== 'custom');
  banner.innerHTML = '<div>Custom order: new songs go to the end.</div><button class="btn ghost small" data-act="fair">Use fair rotation</button>';

  $('#recap-btn').classList.toggle('hidden', !state.history?.length);
  renderWaits();
}

/** Your place in line, with roughly how long until you sing, and the queue's wait labels. */
function renderWaits() {
  if (!state) return;
  Waits.tick($('#queue'), playing);
  const list = state.upcoming;
  const myNext = list.findIndex((e) => e.singerId === clientId);
  const singingNow = state.nowPlaying?.singerId === clientId;
  const turn = $('#my-turn');
  turn.classList.toggle('hidden', !singingNow && myNext === -1);
  const wait = myNext === -1 ? null : Waits.get(list[myNext].id, playing);
  const when = wait === null ? '' : wait < 60 ? ', any minute now' : `, in ${fmtWait(wait)}`;
  if (singingNow) turn.innerHTML = "🎤 <strong>You're up!</strong> Grab the mic.";
  else if (myNext === 0) turn.innerHTML = `You're <strong>next</strong>${when}. Get ready!`;
  else if (myNext > 0) turn.innerHTML = `Your next song is <strong>#${myNext + 1}</strong> in line${when}.`;
}
setInterval(renderWaits, 15_000);

function renderForSinger() {
  $('#for-row').classList.toggle('hidden', !isAdmin || Boolean(replacing));
  if (!isAdmin) return;
  const sel = $('#for-singer');
  const current = sel.value || 'me';
  const others = state.singers.filter((s) => s.id !== clientId).sort((a, b) => a.name.localeCompare(b.name));
  sel.innerHTML = [
    '<option value="me">Me</option>',
    ...others.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.guest ? ' (no phone)' : ''}</option>`),
    '<option value="new">Someone new…</option>',
  ].join('');
  sel.value = [...sel.options].some((o) => o.value === current) ? current : 'me';
}

// ---- the singer screen: getting it onto a TV (host) ------------------------------------------
// Three ways from a phone: cast to a Chromecast (Chrome on Android), a cable from this phone (the phone shows
// the singer screen and the TV mirrors it), or a TV page on a smart TV's browser or a laptop, linked by the
// 6-digit screen code it shows.

let phoneCast = { on: false, device: '' };
let castWaited = false;
setTimeout(() => { castWaited = true; renderTvSetup(); }, 4000);
new MutationObserver(() => renderTvSetup()).observe(document.body, { attributes: true, attributeFilter: ['class'] });

function renderTvSetup() {
  if (!isAdmin) {
    $('#tv-banner').classList.add('hidden');
    return;
  }
  const online = state?.screenOnline === true;
  $('#tv-banner').classList.toggle('hidden', online || state?.screenOnline !== false);
  const status = $('#tv-setup-status');
  status.textContent = online
    ? `✓ The TV is connected. Guests scan the QR code on it, or go to ${location.host} and type ${code}.`
    : 'No TV connected yet. Songs wait in the queue until one is. Pick whichever way suits your TV:';
  status.classList.toggle('on', online);
  const advice = TvSetup.castAdvice({
    ua: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    castReady: CastSender.ready(),
    devicesFound: document.body.classList.contains('cast-ready'),
    casting: phoneCast.on,
    device: phoneCast.device,
    waited: castWaited,
  });
  $('#cast-note').textContent = advice.note;
  $('#cast-pick').classList.toggle('hidden', !advice.canCast);
  $('#cast-stop').classList.toggle('hidden', !advice.casting);
  $('#tv-setup-done').textContent = online ? 'Done' : 'Later';
  $('#screen-desc').textContent = phoneCast.on
    ? `Casting to ${phoneCast.device}.`
    : online
      ? 'Connected.'
      : 'Not on a TV yet. Songs wait until it is.';
  $('#screen-btn').textContent = online ? 'TV options' : 'Connect a TV';
}

function openTvSetup() {
  $('#tv-address').textContent = `${location.host}/tv`;
  renderTvSetup();
  $('#tv-setup').classList.remove('hidden');
}
const closeTvSetup = () => $('#tv-setup').classList.add('hidden');
$('#tv-banner-btn').addEventListener('click', openTvSetup);
$('#screen-btn').addEventListener('click', openTvSetup);
$('#tv-setup-x').addEventListener('click', closeTvSetup);
$('#tv-setup-done').addEventListener('click', closeTvSetup);
$('#tv-setup').addEventListener('click', (ev) => ev.target.id === 'tv-setup' && closeTvSetup());

$('#cast-pick').addEventListener('click', async () => {
  if (!(await CastSender.request())) toast('Casting needs Chrome on Android or a computer.', { error: true });
});
$('#cast-stop').addEventListener('click', () => CastSender.stop());

// The cable: this phone opens the singer screen itself (the same page a Chromecast runs), and the TV mirrors it.
$('#use-phone-tv').addEventListener('click', () => {
  location.href = `/cast#party=${code}&key=${hostKey}&phone=1`;
});
$('#copy-host-link').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(`${location.origin}/r/${code}#host=${hostKey}`);
    toast('Copied. Anyone with this link can run the party, so only send it to yourself or a co-host.', { ms: 6000 });
  } catch {
    toast('Your browser would not let me copy that.', { error: true });
  }
});

$('#screen-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const screenCode = TvSetup.screenCode($('#screen-code').value);
  if (!screenCode) return toast('The screen code is the 6 digits on the TV.', { error: true });
  try {
    await call(socket, 'screen:link', { screenCode });
    $('#screen-code').value = '';
    toast('Sent to that screen. Press Start on it (or OK on the TV remote) to turn on the sound.', { ms: 6000 });
  } catch (err) {
    toast(err.message, { error: true, ms: 6000 });
  }
});

function renderHostTab() {
  $('#tv-sidebar').checked = state.display?.sidebar !== false;
  $('#tv-music').checked = state.display?.music !== false;
  $('#tv-control').value = state.display?.control ?? 'singer';
  $('#tv-scan').checked = !!state.display?.scanToJoin;
  $('#tv-maxlen').value = String(state.display?.maxSongMin ?? 0);
  $('#tv-scores').checked = state.display?.scores !== false;
  const custom = state.mode === 'custom';
  $('#order-desc').textContent = custom
    ? 'Custom order you set. New songs go to the end.'
    : 'Fair rotation: everyone gets one song per round.';
  $('#fair-btn').classList.toggle('hidden', !custom);

  const singers = [...state.singers].sort((a, b) => b.sung + b.queued - (a.sung + a.queued) || a.name.localeCompare(b.name));
  const max = Math.max(1, ...singers.map((s) => s.sung + s.queued));
  $('#singers').innerHTML = singers.length
    ? singers
        .map((s) => `
          <li>
            <strong>${esc(s.name)}${s.guest ? ' <span class="faint">(no phone)</span>' : ''}</strong>
            <span class="counts">${s.sung} sung · ${s.queued} queued
              <button class="btn ghost small" data-rename="${esc(s.id)}" aria-label="Rename ${esc(s.name)}">✎</button>
              ${s.id === clientId ? '' : `<button class="btn ghost small" data-kick="${esc(s.id)}" aria-label="Remove ${esc(s.name)}">✕</button>`}
            </span>
            <span class="bar"><i style="width:${Math.round(((s.sung + s.queued) / max) * 100)}%"></i></span>
          </li>`)
        .join('')
    : '<li class="faint">Nobody has joined yet.</li>';

  refreshBans();

  const url = `${location.origin}/a/${code}`;
  $('#audience-link').href = url;
  $('#audience-link').textContent = url.replace(/^https?:\/\//, '');
}

function renderResults() {
  const label = replacing ? 'Use this' : 'Add';
  $('#results').innerHTML = lastResults
    .map((v, i) => {
      const added = !replacing && addedIds.has(v.videoId);
      const meta = [v.channel, fmtDuration(v.duration)].filter(Boolean).join(' · ');
      // Over the host's song length limit: guests can't add it; the host is just warned.
      const tooLong = overLimit(v, state?.display);
      const blocked = tooLong && !isAdmin;
      return `
        <li data-preview="${i}">
          <img class="thumb" src="${esc(v.thumbnail)}" alt="Preview" loading="lazy">
          <div><div class="r-title clamp">${esc(v.title)}</div><div class="r-meta">${esc(meta)} · ${tooLong ? `<span class="too-long">${esc(tooLong)}</span>` : '<span class="dim">tap to preview</span>'}</div>${isAdmin ? Votes.controls(v, i) + ' ' + Favs.star(v, i) : ''}</div>
          <button class="btn small add${added ? ' added' : ''}" data-add="${i}" ${blocked ? 'disabled' : ''}>${blocked ? 'Too long' : added ? 'Added' : label}</button>
        </li>`;
    })
    .join('');
}

// ---- tabs -----------------------------------------------------------------------

function showTab(name) {
  $$('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === name);
    t.setAttribute('aria-selected', t.dataset.tab === name);
  });
  for (const t of ['search', 'queue', 'host']) $(`#tab-${t}`).classList.toggle('hidden', t !== name);
}
$$('.tab').forEach((tab) => tab.addEventListener('click', () => showTab(tab.dataset.tab)));

// ---- search ---------------------------------------------------------------------

// Song search runs on a daily YouTube quota. When it's out (or not set up), guests find the song on YouTube
// themselves and paste its link, which costs no quota. `search` is { status: 'ok'|'low'|'out'|'off', resetsAt }.
let searchState = { status: 'ok' };

function setSearchState(next) {
  if (next?.status) searchState = next;
  renderSearchStatus();
}

function renderSearchStatus() {
  const { status } = searchState;
  const down = status === 'out' || status === 'off';
  const banner = $('#search-status');
  let msg = '';
  if (status === 'out') {
    msg = isAdmin
      ? 'Song search is used up for today and comes back at midnight Pacific. Guests can still add songs by pasting YouTube links, and searches someone already ran still work.'
      : 'Song search is resting until tomorrow. You can still add any song by pasting its YouTube link.';
  } else if (status === 'low' && isAdmin) {
    msg = 'Song search is running low today. If it runs out, guests can still paste YouTube links.';
  }
  banner.textContent = msg;
  banner.classList.toggle('hidden', !msg);
  banner.classList.toggle('warn', Boolean(msg));
  if (status === 'off') {
    $('#q').placeholder = 'Paste a YouTube link';
    $('#search-hint').textContent = 'Search isn’t set up on this party yet. Find the karaoke video on YouTube, tap Share → Copy link, and paste it here.';
    $('.toggle').classList.add('hidden');
  } else {
    $('#q').placeholder = status === 'out' ? 'Paste a YouTube link (or try a search)' : 'Song or artist';
    $('#search-hint').textContent = '';
  }
  showPasteHelp(down);
}

/** Makes the paste-a-link row big, with an optional reason above it, or shrinks it back to a one-line tip. */
function showPasteHelp(prominent, why = '') {
  $('#paste-help').classList.toggle('prominent', prominent);
  $('#paste-steps').classList.toggle('hidden', !prominent);
  $('#paste-why').textContent = why;
  $('#paste-why').classList.toggle('hidden', !why);
}

/** Points "Find it on YouTube" at what they typed, so the YouTube app opens on the right search. */
function updateYouTubeLink() {
  const typed = $('#q').value.trim();
  const words = typed && !parseVideoLink(typed) ? typed : '';
  const karaoke = $('#karaoke-only').checked && !/karaoke|instrumental/i.test(words) ? ' karaoke' : '';
  $('#yt-search').href = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${words}${karaoke}`.trim() || 'karaoke')}`;
}

/** True for text that looks like a YouTube video link (the server does the real check). */
const parseVideoLink = (text) => /^\s*https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(text);

fetch('/api/config')
  .then((r) => r.json())
  .then(({ searchEnabled, search }) => setSearchState(search ?? { status: searchEnabled ? 'ok' : 'off' }))
  .catch(() => {});

$('#q').addEventListener('input', updateYouTubeLink);
// Pasting a YouTube link adds it straight away: no need to press Search.
$('#q').addEventListener('paste', () => setTimeout(() => {
  const v = $('#q').value.trim();
  if (parseVideoLink(v)) {
    $('#q').blur();
    runSearch(v);
  }
}));

$('#paste-btn').addEventListener('click', async () => {
  let text = '';
  try {
    text = (await navigator.clipboard.readText()).trim();
  } catch {
    // The browser didn't let us read the clipboard; they can paste by hand.
  }
  if (parseVideoLink(text)) {
    $('#q').value = text;
    updateYouTubeLink();
    runSearch(text);
    return;
  }
  $('#q').value = '';
  $('#q').focus();
  showPasteHelp(true);
  toast(text
    ? 'That doesn’t look like a YouTube link. On YouTube, tap Share → Copy link, then try again.'
    : 'Long-press the box above and tap Paste to drop in the YouTube link.', { ms: 6000 });
});

$('#karaoke-only').checked = store.get('karaokeOnly') !== '0';
$('#karaoke-only').addEventListener('change', (ev) => {
  store.set('karaokeOnly', ev.target.checked ? '1' : '0');
  updateYouTubeLink();
});

async function runSearch(q) {
  $('#results').innerHTML = '<li class="faint" style="display:block">Searching…</li>';
  try {
    const karaoke = $('#karaoke-only').checked ? '1' : '0';
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&karaoke=${karaoke}`);
    const body = await res.json();
    if (body.search) setSearchState(body.search);
    if (!res.ok) {
      // Search is out or broken: don't show an error, show the way around it.
      if (['quota', 'off', 'unavailable'].includes(body.code)) {
        $('#results').innerHTML = '';
        showPasteHelp(true, body.error);
        return;
      }
      throw new Error(body.error || 'Search failed');
    }
    if (searchState.status === 'ok' || searchState.status === 'low') showPasteHelp(false);
    lastResults = body.results;
    if (!lastResults.length) {
      $('#results').innerHTML = '<li class="faint" style="display:block">No results. Try different words, turn off “Karaoke versions only”, or find it on YouTube and paste the link.</li>';
      return;
    }
    if (isAdmin) await Votes.load(socket, lastResults);
    renderResults();
  } catch (err) {
    $('#results').innerHTML = '';
    toast(err.message, { error: true, ms: 6000 });
  }
}

$('#search-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  $('#q').blur();
  runSearch(q);
});

/** Works out who a new song is for. Returns undefined for "me", or null if the host cancelled. */
function chosenSinger() {
  if (!isAdmin) return undefined;
  const v = $('#for-singer').value;
  if (v === 'me') return undefined;
  if (v === 'new') {
    const name = prompt('Who is this song for?')?.trim();
    return name ? { name } : null;
  }
  return { id: v };
}

async function addVideo(video) {
  if (replacing) return replaceWith(video);
  const forSinger = chosenSinger();
  if (forSinger === null) return false;
  if (!forSinger && addedIds.has(video.videoId) && !confirm('You already added this one. Add it again?')) return false;
  try {
    const { position, waitSec, singerName } = await call(socket, 'song:add', { video, forSinger });
    if (!forSinger) addedIds.add(video.videoId);
    const who = forSinger ? `${singerName} is` : "you're";
    const when = Number.isFinite(waitSec) ? `, ${waitSec < 60 ? 'any minute now' : `${fmtWait(waitSec)} away`}` : '';
    toast(position === 0 ? `Playing now for ${singerName} 🎤` : `Added — ${who} #${position} in line${when}`);
    if ($('#for-singer').value === 'new') renderForSinger();
    renderResults();
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    return false;
  }
}

// ---- favorites (host only) -------------------------------------------------------------------------------

function renderFavs() {
  $('#fav-count').textContent = Favs.list.length ? `(${Favs.list.length})` : '';
  $('#fav-list').innerHTML = Favs.rows($('#fav-filter').value, replacing ? 'Use this' : 'Add');
  if (lastResults.length) renderResults();
}
Favs.init(socket, renderFavs);
$('#fav-filter').addEventListener('input', renderFavs);
const starToggle = (video) => Favs.toggle(socket, video).catch((e) => toast(e.message, { error: true }));
$('#fav-list').addEventListener('click', async (ev) => {
  const add = ev.target.closest('[data-fav-add]');
  const star = ev.target.closest('[data-fav-star]');
  const row = ev.target.closest('[data-fav-preview]');
  if (add) { if (!add.disabled) { add.disabled = true; if (!(await addVideo(Favs.list[Number(add.dataset.favAdd)]))) add.disabled = false; } }
  else if (star) starToggle(Favs.list[Number(star.dataset.favStar)]);
  else if (row) openPreview(Favs.list[Number(row.dataset.favPreview)], replacing ? 'Use this version' : 'Add to queue');
});

$('#results').addEventListener('click', async (ev) => {
  const star = ev.target.closest('[data-star]');
  if (star) return void starToggle(lastResults[Number(star.dataset.star)]);
  const vote = ev.target.closest('[data-vote]');
  if (vote) {
    await Votes.cast(socket, lastResults, vote).catch((e) => toast(e.message, { error: true }));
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
  // anywhere else on the row opens the preview
  const row = ev.target.closest('[data-preview]');
  if (row) openPreview(lastResults[Number(row.dataset.preview)], replacing ? 'Use this version' : 'Add to queue');
});

// ---- replacing a queued song's version ---------------------------------------------

function startReplacing(entry) {
  replacing = entry;
  openActions = null;
  $('#replace-what').textContent = `${cleanTitle(entry.title)} (${entry.singerName})`;
  $('#replace-banner').classList.remove('hidden');
  renderForSinger();
  showTab('search');
  $('#q').value = cleanTitle(entry.title);
  runSearch($('#q').value);
}

function stopReplacing() {
  replacing = null;
  $('#replace-banner').classList.add('hidden');
  if (state) renderForSinger();
  renderResults();
}

async function replaceWith(video) {
  try {
    await call(socket, 'song:replace', { entryId: replacing.id, video });
    toast(`Swapped in the new version for ${replacing.singerName}`);
    stopReplacing();
    showTab('queue');
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    return false;
  }
}

$('#replace-cancel').addEventListener('click', stopReplacing);

// ---- preview (this phone only) --------------------------------------------------------

function openPreview(video, actionLabel) {
  previewing = { video, actionLabel };
  const src = `https://www.youtube.com/embed/${encodeURIComponent(video.videoId)}?autoplay=1&playsinline=1&rel=0`;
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
Shortcuts.init([['Esc', 'Close the video preview']]);
document.addEventListener('keydown', (ev) => ev.key === 'Escape' && previewing && closePreview());
$('#preview-action').addEventListener('click', async () => {
  const { video } = previewing;
  if (await addVideo(video)) closePreview();
});

// ---- queue actions --------------------------------------------------------------------

$('#tab-queue').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-act]');
  if (!btn || btn.disabled) return;
  const act = btn.dataset.act;
  if (act === 'fair') return call(socket, 'admin:fair').catch((e) => toast(e.message, { error: true }));

  const id = btn.closest('li')?.dataset.id;
  const idx = state.upcoming.findIndex((e) => e.id === id);
  const entry = state.upcoming[idx];
  if (!entry) return;
  const fail = (e) => toast(e.message, { error: true });

  if (act === 'more') {
    openActions = openActions === id ? null : id;
    renderQueue();
  } else if (act === 'preview') {
    openPreview(entry, null);
  } else if (act === 'replace') {
    startReplacing(entry);
  } else if (act === 'remove') {
    const whose = entry.singerId === clientId ? 'your song' : `${entry.singerName}'s song`;
    if (confirm(`Remove ${whose} “${cleanTitle(entry.title)}”?`)) call(socket, 'song:remove', { entryId: id }).catch(fail);
  } else if (act === 'up' || act === 'down' || act === 'top') {
    const toIndex = act === 'top' ? 0 : idx + (act === 'up' ? -1 : 1);
    call(socket, 'admin:move', { entryId: id, toIndex }).catch(fail);
  }
});

// ---- host tab -------------------------------------------------------------------------

$('#tv-sidebar').addEventListener('change', (ev) =>
  call(socket, 'admin:display', { sidebar: ev.target.checked }).catch((e) => toast(e.message, { error: true })),
);
$('#tv-control').addEventListener('change', (ev) =>
  call(socket, 'admin:display', { control: ev.target.value }).catch((e) => toast(e.message, { error: true })),
);
$('#tv-music').addEventListener('change', (ev) =>
  call(socket, 'admin:display', { music: ev.target.checked }).catch((e) => toast(e.message, { error: true })),
);
$('#tv-scan').addEventListener('change', (ev) =>
  call(socket, 'admin:display', { scanToJoin: ev.target.checked }).catch((e) => toast(e.message, { error: true })),
);
$('#tv-maxlen').addEventListener('change', (ev) =>
  call(socket, 'admin:display', { maxSongMin: Number(ev.target.value) }).catch((e) => toast(e.message, { error: true })),
);
$('#tv-scores').addEventListener('change', (ev) =>
  call(socket, 'admin:display', { scores: ev.target.checked }).catch((e) => toast(e.message, { error: true })),
);
$('#recap-btn').addEventListener('click', () => Recap.open(socket));

async function refreshBans() {
  if (!isAdmin) return;
  try {
    const { bans } = await call(socket, 'admin:bans');
    $('#bans-box').classList.toggle('hidden', !bans.length);
    $('#bans').innerHTML = bans
      .map((b) => `<li><strong>${esc(b.name)}</strong>
        <span class="counts">${b.minutesLeft} min left<button class="btn ghost small" data-unban="${esc(b.id)}">Let back in</button></span></li>`)
      .join('');
  } catch {}
}

$('#tab-host').addEventListener('click', async (ev) => {
  const fail = (e) => toast(e.message, { error: true });
  const rename = ev.target.closest('[data-rename]');
  const kick = ev.target.closest('[data-kick]');
  const unban = ev.target.closest('[data-unban]');
  if (rename) {
    const s = state.singers.find((x) => x.id === rename.dataset.rename);
    const name = prompt('New name', s?.name ?? '');
    if (name && name.trim()) call(socket, 'admin:rename', { singerId: rename.dataset.rename, name: name.trim() }).catch(fail);
  } else if (kick) {
    const s = state.singers.find((x) => x.id === kick.dataset.kick);
    if (!confirm(`Remove ${s?.name ?? 'this singer'} and their queued songs?`)) return;
    const ban = confirm('Also block them from rejoining for a few hours?\n\nOK = block, Cancel = just remove');
    call(socket, 'admin:kick', { singerId: kick.dataset.kick, ban }).then(refreshBans).catch(fail);
  } else if (unban) {
    call(socket, 'admin:unban', { banId: unban.dataset.unban }).then(refreshBans).catch(fail);
  }
});

$('#fair-btn').addEventListener('click', () => call(socket, 'admin:fair').catch((e) => toast(e.message, { error: true })));

// ---- playback controls ------------------------------------------------------------------

$('#controls').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button');
  if (!btn || !state?.nowPlaying) return;
  if (btn.id === 'playpause') {
    playing = !playing; // optimistic; the TV confirms with player:status
    renderPlayPause();
    call(socket, 'player:command', { action: playing ? 'play' : 'pause' }).catch((e) => toast(e.message, { error: true }));
  } else if (btn.dataset.cmd === 'skip') {
    const now = state.nowPlaying;
    if (now.singerId !== clientId && !confirm(`Skip ${now.singerName}'s song?`)) return;
    call(socket, 'song:skip', { entryId: now.id }).catch((e) => toast(e.message, { error: true }));
  } else if (btn.dataset.cmd === 'restart') {
    call(socket, 'player:command', { action: 'restart' }).catch((e) => toast(e.message, { error: true }));
  }
});
