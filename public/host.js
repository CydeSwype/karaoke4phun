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
// A second, hidden player quietly loads the next song while this one plays, so the switch has no wait
// on a slow connection. The two swap roles at each song change.
let spare = null;
let spareReady = false;
let spareVideoId = null; // what the spare holds (or is loading)
let spareLoaded = false; // it has started and been paused, with the start of the video buffered
const spareFailed = new Set(); // videos the spare couldn't load; those just load normally at their turn
let loadedEntryId = null; // the entry the player is (or is about to be) playing
let intermissionTimer = null;
// On a Google TV / Chromecast, this page is the Cast receiver (/cast): it starts by itself and
// gets the party from the phone or computer that cast it.
const RECEIVER = location.pathname.replace(/\/$/, '') === '/cast';
const ON_CAST_DEVICE = /CrKey/.test(navigator.userAgent);
// A phone showing the singer screen itself (on a cable to the TV, which mirrors it), opened from the host view.
const PHONE_SCREEN = RECEIVER && !ON_CAST_DEVICE
  && (new URLSearchParams(location.hash.slice(1)).get('phone') === '1' || matchMedia('(pointer: coarse)').matches);
// The TV page opened on a phone: offer the host view instead, which is made for phones.
const ON_PHONE = !RECEIVER && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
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
    castChannel?.postMessage({ type: 'room', code: res.code, from: 'tv' }); // a waiting console tab can join now
    offerScreen();
    if (!RECEIVER) CastSender.partyChanged();
    if (switching) toast(`Switched to party ${res.code}. Phones join with the new QR code.`);
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    return false;
  } finally {
    reportScreen();
  }
}

/** Tells the server whether this page is really the singer screen now (so the host sees when none is connected). */
let audienceMode = false; // a Cast device showing the audience view isn't the singer screen
function reportScreen() {
  socket.emit('screen:ready', { ready: started && !casting && !audienceMode });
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
  if (ON_PHONE) {
    $('.host-qr-row').classList.add('hidden'); // a phone can't scan its own screen
    $('#phone-host').href = `/r/${code}#host=${hostKey}&setup=1`;
    $('.phone-row').classList.remove('hidden');
  }
}

// ---- screen codes: a party started on the host's phone comes to this screen ----------------------
// Before it starts, this page shows a 6-digit code. The host types it on their phone (Connect a TV), and the
// server sends this page that party, which it then opens instead of its own.

let linkedFromPhone = false; // this page took a phone's party by screen code, so it stops offering one
function offerScreen() {
  if (RECEIVER || started || casting || linkedFromPhone) return;
  call(socket, 'screen:offer')
    .then(({ screenCode }) => {
      $('#pair-code').textContent = `${screenCode.slice(0, 3)} ${screenCode.slice(3)}`;
      $('.pair-row').classList.remove('hidden');
    })
    .catch(() => $('.pair-row').classList.add('hidden'));
}
function withdrawScreen() {
  $('.pair-row').classList.add('hidden');
  socket.emit('screen:offer', { off: true });
}
socket.on('screen:assign', async ({ code, hostKey } = {}) => {
  code = String(code ?? '').toUpperCase();
  if (started || !/^[A-Z]{4}$/.test(code) || !/^[a-f0-9]{16}$/.test(String(hostKey))) return;
  store.set(`hostKey:${code}`, hostKey);
  store.set('hostCode', code);
  store.set('hostKey', hostKey);
  linkedFromPhone = true;
  withdrawScreen();
  if (!(await openRoom())) return;
  $('#start-btn').textContent = 'Start the TV';
  toast(`Connected to party ${code}. Press Start (or OK on the TV remote) to turn on the sound.`, { ms: 8000 });
  // A smart TV's remote may not reach the button easily, so any key or click starts it.
  const begin = () => $('#start-btn').click();
  document.addEventListener('pointerdown', begin, { once: true });
  document.addEventListener('keydown', begin, { once: true });
});

// Keep the screen on while it's the TV (a phone on a cable, or a laptop, would otherwise dim and sleep).
let wakeLock = null;
async function keepAwake() {
  if (ON_CAST_DEVICE || !('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* not allowed here; nothing to do */ }
}
document.addEventListener('visibilitychange', () => {
  if (started && document.visibilityState === 'visible') keepAwake();
});

$('#switch-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const input = $('#switch-code');
  if (await openRoom(input.value)) input.value = '';
});
$('#switch-new').addEventListener('click', () => openRoom(''));

// Keeping a room: its code and QR survive between parties. Only the host key proves it's ours, so offer to copy the host link.
function renderClaim() {
  const claimed = Boolean(state?.claimed);
  $('#claim-text').textContent = Claim.line(claimed);
  $('#claim-btn').textContent = claimed ? 'Let this room go' : 'Keep this room';
  $('#rotate-btn').classList.toggle('hidden', !claimed);
  $('#copy-host').classList.toggle('hidden', !claimed);
}
$('#claim-btn').addEventListener('click', async () => {
  try {
    const wasClaimed = Boolean(state?.claimed);
    await Claim.toggle(socket, wasClaimed);
    toast(wasClaimed ? 'Room released. It will expire when the party is idle.' : 'Room kept. Copy your host link too, in case you switch computers.');
  } catch (err) { toast(err.message, { error: true }); }
});
$('#rotate-btn').addEventListener('click', async () => {
  try {
    const { joinToken } = await call(socket, 'room:rotate');
    await showLinks(state.code, store.get(`hostKey:${state.code}`) ?? store.get('hostKey'), joinToken);
    toast('New QR code. Anything printed from the old one no longer lets new phones in under "scan to join".');
  } catch (err) { toast(err.message, { error: true }); }
});
$('#copy-host').addEventListener('click', async () => {
  const key = store.get(`hostKey:${state.code}`) ?? store.get('hostKey');
  try {
    await navigator.clipboard.writeText(`${location.origin}/r/${state.code}#host=${key}`);
    toast('Copied. Keep it somewhere safe: it is the only way back into this room from another computer.', { ms: 6000 });
  } catch { toast('Your browser would not let me copy that.', { error: true }); }
});
socket.on('room:token', ({ joinToken }) => showLinks(state.code, store.get(`hostKey:${state.code}`) ?? store.get('hostKey'), joinToken));

socket.on('connect', () => {
  // A receiver that hasn't been told its party yet waits for the cast message.
  if (!RECEIVER || store.get('hostCode')) openRoom();
});
socket.on('disconnect', () => toast('Lost connection to the party server — reconnecting…', { error: true }));
socket.on('room:notice', ({ message }) => toast(message));
socket.on('room:state', (s) => {
  state = s;
  renderClaim();
  renderSidebar();
  syncPlayback();
  syncMusic();
  Scores.check(s.history, showScore);
});

/** The joke score for the song that just ended, shown over the "Next up" card for a few seconds. */
let scoreTimer = null;
function showScore(entry) {
  if (!started) return;
  $('#sp-score').textContent = entry.score;
  $('#sp-who').textContent = entry.singerName;
  $('#sp-line').textContent = entry.line ?? '';
  const pop = $('#score-pop');
  pop.classList.remove('hidden');
  clearTimeout(scoreTimer);
  scoreTimer = setTimeout(() => pop.classList.add('hidden'), 7000);
}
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
  showIntermission(now, () => playNow(now));
}

function stopPlayers() {
  if (playerReady) player.stopVideo();
  if (spareReady) spare.stopVideo();
  spareVideoId = null;
  spareLoaded = false;
}

/** Starts a song on the player: the preloaded spare if it holds this song, otherwise a normal load. */
function playNow(now) {
  if (spareReady && spareLoaded && spareVideoId === now.videoId) {
    const old = player;
    player = spare;
    spare = old;
    spareVideoId = null;
    spareLoaded = false;
    old.stopVideo();
    old.getIframe().style.visibility = 'hidden';
    player.getIframe().style.visibility = 'visible';
    player.unMute();
    player.seekTo(0, true);
    player.playVideo();
    return;
  }
  player.loadVideoById(now.videoId);
}

/** Loads the next song into the spare, once the current one is mostly buffered (so they don't compete for bandwidth). */
function maybePreload() {
  if (!started || casting || !playerReady || !spareReady || !state) return;
  const next = state.upcoming?.[0];
  if (!next || spareFailed.has(next.videoId)) return;
  if (state.nowPlaying) {
    if (player.getPlayerState() !== YT.PlayerState.PLAYING) return;
    if ((player.getVideoLoadedFraction?.() ?? 0) < 0.95) return;
  }
  if (spareVideoId === next.videoId) return;
  spareVideoId = next.videoId;
  spareLoaded = false;
  spare.mute();
  spare.loadVideoById(next.videoId);
}
setInterval(maybePreload, 3000);

// Background music plays whenever nothing is on the player: waiting for the first song, or between songs.
function syncMusic() {
  // Recorded music unless the host turns on generated music; echo, reverb and the vibe apply to generated music.
  MUSIC.configure({
    generated: state?.display?.musicGenerated === true,
    fx: state?.display?.musicFx === true,
    vibe: state?.display?.musicVibe,
  });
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
  const make = (elId, isSpare) => {
    const p = new YT.Player(elId, {
      width: '100%',
      height: '100%',
      playerVars: { autoplay: 1, controls: RECEIVER ? 0 : 1, rel: 0, playsinline: 1, iv_load_policy: 3, fs: 0 },
      events: {
        onReady: () => {
          if (isSpare) {
            spareReady = true;
            p.getIframe().style.visibility = 'hidden';
          } else {
            playerReady = true;
            syncPlayback();
          }
        },
        onStateChange: ({ data }) => {
          if (p !== player) {
            // The spare: once its video starts, pause it there with the start buffered.
            if (data === YT.PlayerState.PLAYING && !spareLoaded && spareVideoId) {
              spareLoaded = true;
              p.pauseVideo();
            }
            return;
          }
          if (data === YT.PlayerState.ENDED) songFinished();
          if ([YT.PlayerState.PLAYING, YT.PlayerState.PAUSED, YT.PlayerState.ENDED].includes(data)) reportStatus();
        },
        onError: ({ data }) => {
          if (p !== player) {
            if (spareVideoId) spareFailed.add(spareVideoId);
            spareVideoId = null;
            spareLoaded = false;
            return;
          }
          songFinished(YT_ERRORS[data] ?? `error ${data}`);
        },
      },
    });
    return p;
  };
  player = make('player', false);
  spare = make('spare', true);
};

function start() {
  if (started) return;
  started = true;
  reportScreen();
  withdrawScreen();
  keepAwake();
  if (PHONE_SCREEN) setTimeout(armTapBar, 500);
  MUSIC.unlock({ light: ON_CAST_DEVICE }); // needs a click to be allowed to make sound (Cast devices allow it anyway)
  syncMusic();
  $('#start').classList.add('hidden');
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.append(s);
}
$('#start-btn').addEventListener('click', () => {
  start();
  announceCasting();
  if (RECEIVER) {
    // A phone on a cable: full screen and sideways, so the TV gets a full picture.
    document.documentElement.requestFullscreen?.()
      .then(() => PHONE_SCREEN && screen.orientation?.lock?.('landscape'))
      .catch(() => {});
  }
});

// A phone showing the singer screen: tap for pause, skip and a way back to the host view. The TV mirrors the
// phone, so the bar hides itself again after a few seconds.
let tapTimer = null;
function armTapBar() {
  document.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('#tap-bar')) return;
    $('#tap-play').textContent = playerReady && player.getPlayerState?.() === YT.PlayerState.PAUSED ? 'Play' : 'Pause';
    $('#tap-bar').classList.remove('hidden');
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => $('#tap-bar').classList.add('hidden'), 5000);
  });
}
$('#tap-play').addEventListener('click', () => {
  if (!playerReady || !state?.nowPlaying) return;
  const paused = player.getPlayerState() === YT.PlayerState.PAUSED;
  paused ? player.playVideo() : player.pauseVideo();
  $('#tap-play').textContent = paused ? 'Pause' : 'Play';
});
$('#tap-skip').addEventListener('click', () => {
  if (state?.nowPlaying) call(socket, 'song:skip', { entryId: state.nowPlaying.id }).catch((e) => toast(e.message, { error: true }));
});
$('#tap-back').addEventListener('click', (ev) => {
  ev.preventDefault();
  if (state?.code) location.href = `/r/${state.code}`; // the host key is already saved on this phone
});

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
  audienceMode = true;
  reportScreen();
  // Stop being a TV: no sound or video of our own while the audience view is up.
  stopPlayers();
  MUSIC.stop();
}
function hideAudience() {
  audienceMode = false;
  $('#audience-frame')?.remove();
}

if (RECEIVER) {
  document.body.classList.add('receiver');
  if (ON_CAST_DEVICE) document.body.classList.add('cast-device');
  // A Cast device starts by itself. A window on a TV plugged into a computer needs one click (for sound).
  if (ON_CAST_DEVICE) start();
  else {
    $('#start-btn').textContent = 'Start the TV';
    $('#start .dim').textContent = PHONE_SCREEN
      ? 'This phone is the singer screen now. Plug it into the TV, turn it sideways, and tap anywhere to start. Tap later for pause, skip and the host controls.'
      : 'This screen is the TV. Click anywhere or press any key to start, with sound and full screen.';
    // Browsers only allow sound and fullscreen after a click or key in this window, so any of them will do.
    const begin = () => $('#start-btn').click();
    document.addEventListener('pointerdown', begin, { once: true });
    document.addEventListener('keydown', begin, { once: true });
  }
  if (ON_CAST_DEVICE) {
    const s = document.createElement('script');
    s.src = 'https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js';
    s.onload = () => {
      const context = cast.framework.CastReceiverContext.getInstance();
      context.addCustomMessageListener(CAST_NS, (ev) => {
        const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        if (data?.type === 'party') {
          // An audience screen asked for this device while it is already the singer screen. Taking it would
          // stop the song that's playing, so decline and tell the sender to pick another device.
          if (data.mode === 'audience' && started && !audienceMode && state?.code) {
            context.sendCustomMessage(CAST_NS, ev.senderId, { type: 'busy' });
            return;
          }
          receiveParty(data);
        }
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
    // On a phone, take the host key out of the address once it's saved (a reload reopens the party from storage).
    if (PHONE_SCREEN && hash.get('key')) history.replaceState(null, '', location.pathname);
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
    if (m?.type === 'stop' && casting && !castExternal) (localTv ? stopLocalTv() : CastSender.stop());
    if (m?.type === 'ask' && !castExternal) announceCasting();
    // The host console (another tab) started a cast: go quiet like we would for our own.
    if (m?.type === 'state' && m.from === 'console') setCasting(m.casting, m.device, true, m.via);
  };
}

/** Tells the host console what this tab is doing: casting (and how), playing the party itself, or nothing. */
function announceCasting() {
  castChannel?.postMessage({
    type: 'state', casting, device: castDevice, via: localTv ? 'display' : 'cast', from: 'tv', playingHere: started && !casting && !RECEIVER,
  });
}

function setCasting(on, deviceName, external = false, via = 'cast') {
  casting = on;
  reportScreen();
  castExternal = on && external;
  if (on) withdrawScreen();
  castDevice = on ? deviceName : '';
  if (!external) announceCasting();
  $('#casting').classList.toggle('hidden', !on);
  if (on) {
    $('#casting-device').textContent = deviceName;
    $('#start').classList.add('hidden');
    clearIntermission();
    clearTimeout(statusTimer);
    loadedEntryId = null;
    stopPlayers();
    MUSIC.stop();
  } else {
    if (!started) $('#start').classList.remove('hidden');
    syncPlayback();
    syncMusic();
  }
}
$('#stop-casting').addEventListener('click', () => {
  if (localTv) stopLocalTv();
  else if (castExternal) castChannel?.postMessage({ type: 'stop' });
  else CastSender.stop();
});

// ---- a TV plugged into this computer (HDMI) ---------------------------------------------------
// Chrome's window-management API lets us put the TV screen on the second display. That window is the
// same page a Cast device runs, so this works like casting: this tab goes quiet and becomes the controls.

let localTv = false;
let tvWindow = null;
let tvWatch = null;

function updateSecondScreen() {
  document.body.classList.toggle('has-second-screen', !RECEIVER && Boolean(window.screen?.isExtended));
}
updateSecondScreen();
window.screen?.addEventListener?.('change', updateSecondScreen);

async function useConnectedTv() {
  if (!window.getScreenDetails) return toast('This needs Chrome or Edge to find the connected TV.', { error: true });
  const code = store.get('hostCode');
  const key = store.get('hostKey');
  if (!code || !key) return toast('The party is still opening. Try again in a moment.', { error: true });
  let details;
  try {
    details = await window.getScreenDetails();
  } catch {
    return toast('Allow “window management” in the address bar so karaokefun can find the TV.', { error: true, ms: 6000 });
  }
  const others = details.screens.filter((s) => s !== details.currentScreen);
  if (!others.length) return toast('No second screen found.', { error: true });
  const target = others.find((s) => !s.isInternal) ?? others[0];
  tvWindow = window.open(
    `/cast#party=${code}&key=${key}`,
    'karaokefun-tv',
    `popup=yes,left=${target.left},top=${target.top},width=${target.width},height=${target.height}`,
  );
  if (!tvWindow) return toast('The browser blocked the TV window. Allow pop-ups for this site and try again.', { error: true, ms: 6000 });
  localTv = true;
  setCasting(true, target.label || 'the connected TV');
  clearInterval(tvWatch);
  tvWatch = setInterval(() => tvWindow?.closed && stopLocalTv(), 1000);
}

function stopLocalTv() {
  clearInterval(tvWatch);
  if (tvWindow && !tvWindow.closed) tvWindow.close();
  tvWindow = null;
  if (localTv) {
    localTv = false;
    setCasting(false);
  }
}
$('#use-tv').addEventListener('click', useConnectedTv);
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
  // Fullscreen works from the start screen too: set it up before pressing Start.
  if (key === 'f') return void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch?.(() => {});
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
  }
});
