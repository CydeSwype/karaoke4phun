// The TV screen: plays the queue through the YouTube player and shows who's up.

const INTERMISSION_SECONDS = 6;
const YT_ERRORS = {
  2: 'bad video id',
  5: 'player error',
  100: 'video removed or private',
  101: 'owner blocks embedding',
  150: 'owner blocks embedding',
  153: 'player blocked by browser settings',
};

const socket = io();
let state = null;
let started = false;
let player = null;
let playerReady = false;
let loadedEntryId = null; // the entry the player is (or is about to be) playing
let intermissionTimer = null;
// On a Google TV / Chromecast, this page is the Cast receiver (/cast): it starts by itself and
// gets the party from the phone or computer that cast it.
const RECEIVER = location.pathname.replace(/\/$/, '') === '/cast';
const ON_CAST_DEVICE = /CrKey/.test(navigator.userAgent);
let castPlaying = true; // what the cast TV last reported, so Space can toggle it
let casting = false; // this computer has handed the party to a Google TV

// ---- room ------------------------------------------------------------------

const newHostKey = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Opens this TV's party. With no argument, reopens the last one (or starts a new one).
 * switchTo: a 4-letter code the host picked, or '' for a new random code.
 */
async function openRoom(switchTo) {
  const switching = typeof switchTo === 'string';
  const code = switching ? switchTo.trim().toUpperCase() : store.get('hostCode');
  // Remember each party's host key, so switching back to an earlier code of ours works.
  const hostKey = code
    ? store.get(`hostKey:${code}`) ?? (code === store.get('hostCode') ? store.get('hostKey') : null) ?? newHostKey()
    : null;
  try {
    const res = await call(socket, 'host:open', { code: code || null, hostKey, strict: switching && Boolean(code) });
    store.set('hostCode', res.code);
    store.set('hostKey', res.hostKey);
    store.set(`hostKey:${res.code}`, res.hostKey);
    await showLinks(res.code, res.hostKey, res.joinToken);
    if (!RECEIVER) CastSender.partyChanged();
    if (switching) toast(`Switched to party ${res.code}. Phones join with the new QR code.`);
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    return false;
  }
}

async function showLinks(code, hostKey, joinToken) {
  const { baseUrl } = await fetch('/api/config').then((r) => r.json());
  const joinUrl = `${baseUrl}/r/${code}`;
  const hostUrl = `${joinUrl}#host=${hostKey}`;
  const audienceUrl = `${baseUrl}/a/${code}`;
  const qr = (url) => `/api/qr?url=${encodeURIComponent(url)}`;
  const bare = (url) => url.replace(/^https?:\/\//, '');
  $$('.room-code').forEach((n) => (n.textContent = code));
  $$('.join-url').forEach((n) => (n.textContent = bare(joinUrl)));
  // The QR code carries a token that "scan to join" parties require; the typed address doesn't.
  $$('.qr').forEach((img) => (img.src = qr(joinToken ? `${joinUrl}#j=${joinToken}` : joinUrl)));
  $$('.host-qr').forEach((img) => (img.src = qr(hostUrl)));
  $$('.audience-qr').forEach((img) => (img.src = qr(joinToken ? `${audienceUrl}#j=${joinToken}` : audienceUrl)));
  $('.audience-url').textContent = bare(audienceUrl);
  $$('.open-console').forEach((a) => (a.href = `/console/${code}`));
}

$('#switch-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const input = $('#switch-code');
  if (await openRoom(input.value)) input.value = '';
});
$('#switch-new').addEventListener('click', () => openRoom(''));

socket.on('connect', () => {
  // A receiver that hasn't been told its party yet waits for the cast message.
  if (!RECEIVER || store.get('hostCode')) openRoom();
});
socket.on('disconnect', () => toast('Lost connection to the party server — reconnecting…', { error: true }));
socket.on('room:notice', ({ message }) => toast(message));
socket.on('room:state', (s) => {
  state = s;
  renderSidebar();
  syncPlayback();
  syncMusic();
});
socket.on('player:command', ({ action }) => {
  if (!playerReady || casting || !state?.nowPlaying) return;
  if (action === 'pause') player.pauseVideo();
  if (action === 'play') player.playVideo();
  if (action === 'restart') {
    player.seekTo(0, true);
    player.playVideo();
  }
});

// ---- rendering ----------------------------------------------------------------

function renderSidebar() {
  const now = state.nowPlaying;
  $('#now-singer').textContent = now ? now.singerName : '—';
  $('#now-title').textContent = now ? cleanTitle(now.title) : 'Nobody yet';

  $('#up-next').innerHTML = state.upcoming
    .map((e, i) => `
      <li>
        <span class="n">${i + 1}</span>
        <div><div class="who">${esc(e.singerName)}</div><div class="what clamp">${esc(cleanTitle(e.title))}</div></div>
        <button class="x" data-remove="${esc(e.id)}" title="Remove">✕</button>
      </li>`)
    .join('');
  $('#next-count').textContent = state.upcoming.length ? `· ${state.upcoming.length}` : '';
  $('#empty-next').classList.toggle('hidden', state.upcoming.length > 0);
  $('#idle').classList.toggle('hidden', Boolean(now));
  $('.join').classList.toggle('hidden', !now); // the idle screen already shows a big QR code
  $('#layout').classList.toggle('no-side', state.display?.sidebar === false);
}

$('#up-next').addEventListener('click', (ev) => {
  const id = ev.target.closest('[data-remove]')?.dataset.remove;
  if (id) call(socket, 'song:remove', { entryId: id }).catch((e) => toast(e.message, { error: true }));
});

// ---- playback -------------------------------------------------------------------

function syncPlayback() {
  if (!started || !playerReady || casting) return;
  const now = state?.nowPlaying;
  if (!now) {
    clearIntermission();
    loadedEntryId = null;
    player.stopVideo();
    clearTimeout(statusTimer);
    socket.emit('player:status', { entryId: null, playing: false });
    return;
  }
  if (now.id === loadedEntryId) return;
  loadedEntryId = now.id;
  player.stopVideo();
  showIntermission(now, () => player.loadVideoById(now.videoId));
}

// Background music plays whenever nothing is on the player: waiting for the first song, or between songs.
function syncMusic() {
  const gap = !state?.nowPlaying || intermissionTimer !== null;
  if (started && !casting && gap && state?.display?.music !== false) MUSIC.play();
  else MUSIC.stop();
}

function showIntermission(entry, then) {
  clearIntermission();
  clearTimeout(statusTimer);
  socket.emit('player:status', { entryId: null, playing: false }); // nothing on screen yet
  $('#im-singer').textContent = entry.singerName;
  $('#im-title').textContent = cleanTitle(entry.title);
  $('#intermission').classList.remove('hidden');
  let left = INTERMISSION_SECONDS;
  $('#im-count').textContent = left;
  intermissionTimer = setInterval(() => {
    left -= 1;
    $('#im-count').textContent = left;
    if (left <= 0) {
      clearIntermission();
      then();
    }
  }, 1000);
  syncMusic();
}

function clearIntermission() {
  clearInterval(intermissionTimer);
  intermissionTimer = null;
  $('#intermission').classList.add('hidden');
  syncMusic();
}

let statusTimer = null;
function reportStatus() {
  if (!playerReady || casting) return;
  const playing = player.getPlayerState() === YT.PlayerState.PLAYING;
  socket.emit('player:status', {
    entryId: loadedEntryId,
    videoId: state?.nowPlaying?.videoId,
    playing,
    time: player.getCurrentTime?.() ?? 0,
  });
  // While playing, keep reporting so the audience screen stays in sync.
  clearTimeout(statusTimer);
  if (playing) statusTimer = setTimeout(reportStatus, 2000);
}

function songFinished(error) {
  if (!loadedEntryId || casting) return;
  call(socket, 'player:ended', { entryId: loadedEntryId, error }).catch(() => {});
}

// Called by the YouTube IFrame API script once it loads.
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    playerVars: { autoplay: 1, controls: RECEIVER ? 0 : 1, rel: 0, playsinline: 1, iv_load_policy: 3, fs: 0 },
    events: {
      onReady: () => {
        playerReady = true;
        syncPlayback();
      },
      onStateChange: ({ data }) => {
        if (data === YT.PlayerState.ENDED) songFinished();
        if ([YT.PlayerState.PLAYING, YT.PlayerState.PAUSED, YT.PlayerState.ENDED].includes(data)) reportStatus();
      },
      onError: ({ data }) => songFinished(YT_ERRORS[data] ?? `error ${data}`),
    },
  });
};

function start() {
  if (started) return;
  started = true;
  MUSIC.unlock(); // needs a click to be allowed to make sound (Cast devices allow it anyway)
  syncMusic();
  $('#start').classList.add('hidden');
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.append(s);
}
$('#start-btn').addEventListener('click', start);

// ---- Google Cast ------------------------------------------------------------------

/** Joins the party a sender told us about: a cast message, or #party=CODE&key=KEY for testing. */
function receiveParty({ code, hostKey, mode, joinToken } = {}) {
  code = String(code ?? '').toUpperCase();
  if (mode === 'audience') return showAudience(code, joinToken);
  hideAudience();
  if (!/^[A-Z]{4}$/.test(code) || !/^[a-f0-9]{16}$/.test(String(hostKey))) return;
  store.set(`hostKey:${code}`, hostKey);
  if (store.get('hostCode') === code && store.get('hostKey') === hostKey && state?.code === code) return;
  store.set('hostCode', code);
  store.set('hostKey', hostKey);
  openRoom(code);
}

/** A Cast device can also be a second screen: it shows the audience view of the party instead of the TV view. */
function showAudience(code, joinToken) {
  if (!/^[A-Z]{4}$/.test(code)) return;
  let frame = $('#audience-frame');
  if (!frame) {
    frame = document.createElement('iframe');
    frame.id = 'audience-frame';
    frame.allow = 'autoplay; encrypted-media';
    document.body.append(frame);
  }
  const src = `/a/${code}${/^[a-f0-9]{10}$/.test(String(joinToken)) ? `#j=${joinToken}` : ''}`;
  if (frame.getAttribute('src') !== src) frame.src = src;
  // Stop being a TV: no sound or video of our own while the audience view is up.
  if (playerReady) player.stopVideo();
  MUSIC.stop();
}
function hideAudience() {
  $('#audience-frame')?.remove();
}

if (RECEIVER) {
  document.body.classList.add('receiver');
  start();
  if (ON_CAST_DEVICE) {
    const s = document.createElement('script');
    s.src = 'https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js';
    s.onload = () => {
      const context = cast.framework.CastReceiverContext.getInstance();
      context.addCustomMessageListener(CAST_NS, (ev) => {
        const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        if (data?.type === 'party') receiveParty(data);
      });
      const options = new cast.framework.CastReceiverOptions();
      options.customNamespaces = { [CAST_NS]: cast.framework.system.MessageType.JSON };
      options.disableIdleTimeout = true; // stay up between songs; there's no Cast media session
      options.skipPlayersLoad = true; // we use YouTube's player, not Cast's
      context.start(options);
    };
    document.head.append(s);
  } else {
    // Testing in a normal browser: /cast#party=CODE&key=KEY
    const hash = new URLSearchParams(location.hash.slice(1));
    receiveParty({ code: hash.get('party'), hostKey: hash.get('key'), mode: hash.get('mode'), joinToken: hash.get('j') });
  }
} else {
  CastSender.init({
    party: () => (store.get('hostCode') ? { code: store.get('hostCode'), hostKey: store.get('hostKey') } : null),
    onChange: (on, device) => setCasting(on, device),
  });
}

/** While a Google TV has the party, this computer goes quiet so there aren't two TVs playing. */
const castChannel = 'BroadcastChannel' in window ? new BroadcastChannel('karaokefun-cast') : null;
let castDevice = '';
let castExternal = false; // the cast was started from the host console tab, which owns it
if (castChannel) {
  // The host console (another tab on this computer) shows a Stop casting button and can ask us to stop.
  castChannel.onmessage = (ev) => {
    const m = ev.data;
    if (m?.type === 'stop' && casting && !castExternal) CastSender.stop();
    if (m?.type === 'ask' && casting && !castExternal) castChannel.postMessage({ type: 'state', casting, device: castDevice, from: 'tv' });
    // The host console (another tab) started a cast: go quiet like we would for our own.
    if (m?.type === 'state' && m.from === 'console') setCasting(m.casting, m.device, true);
  };
}

function setCasting(on, deviceName, external = false) {
  casting = on;
  castExternal = on && external;
  castDevice = on ? deviceName : '';
  if (!external) castChannel?.postMessage({ type: 'state', casting: on, device: castDevice, from: 'tv' });
  $('#casting').classList.toggle('hidden', !on);
  if (on) {
    $('#casting-device').textContent = deviceName;
    $('#start').classList.add('hidden');
    clearIntermission();
    clearTimeout(statusTimer);
    loadedEntryId = null;
    if (playerReady) player.stopVideo();
    MUSIC.stop();
  } else {
    if (!started) $('#start').classList.remove('hidden');
    syncPlayback();
    syncMusic();
  }
}
$('#stop-casting').addEventListener('click', () => (castExternal ? castChannel?.postMessage({ type: 'stop' }) : CastSender.stop()));
socket.on('player:status', (s) => { castPlaying = s.playing; });

// ---- keyboard ---------------------------------------------------------------------

if (!document.body.classList.contains('receiver')) {
  Shortcuts.init([
    ['Space', 'Pause / play'],
    ['N / →', 'Skip to the next song'],
    ['S', 'Show or hide the queue sidebar'],
    ['M', 'Turn between-song music on or off'],
    ['H', 'Host and audience links, change party code'],
    ['C', 'Open the host console (queue, add songs, settings)'],
    ['F', 'Fullscreen'],
  ]);
}

document.addEventListener('keydown', (ev) => {
  if (ev.target.closest('input')) return;
  const key = ev.key.toLowerCase();
  if (key === 'h') return $('#links').classList.toggle('hidden');
  if (key === 'escape') return $('#links').classList.add('hidden');
  if (key === 'c' && state?.code) return void window.open(`/console/${state.code}`, '_blank', 'noopener');
  // While casting, this page never "starts": the Google TV is the screen, and these keys steer it.
  if (!started && !casting) return;
  if (key === 's' && state) {
    call(socket, 'admin:display', { sidebar: state.display?.sidebar === false }).catch(() => {});
  }
  if (key === 'm' && state) {
    call(socket, 'admin:display', { music: state.display?.music === false }).catch(() => {});
  }
  if (key === ' ' && casting) {
    ev.preventDefault();
    call(socket, 'player:command', { action: castPlaying ? 'pause' : 'play' }).catch(() => {});
    castPlaying = !castPlaying; // the TV confirms with its next player:status
  } else if (key === ' ' && playerReady) {
    ev.preventDefault();
    player.getPlayerState() === YT.PlayerState.PLAYING ? player.pauseVideo() : player.playVideo();
  } else if ((key === 'n' || key === 'arrowright') && state?.nowPlaying) {
    call(socket, 'song:skip', { entryId: state.nowPlaying.id }).catch(() => {});
  } else if (key === 'f') {
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});
