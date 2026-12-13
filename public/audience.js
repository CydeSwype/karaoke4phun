// The audience screen: a second display that mirrors the main TV's video (muted by default,
// since the main TV has the sound) with a ticker of who's singing now and the next three up.

const code = location.pathname.split('/').filter(Boolean).pop()?.toUpperCase() ?? '';
const SEEK_DRIFT_SECONDS = 2.5; // further than this off: jump
const CATCH_UP_DRIFT_SECONDS = 0.5; // a little behind: play slightly faster until caught up
const MARQUEE_PX_PER_SECOND = 90;

const socket = io();
let state = null;
let playback = null; // latest report from the main TV
let playbackReceivedAt = 0;
let player = null;
let playerReady = false;
let loadedVideoId = null;
let wantPlaying = false;
let muted = true;
let waitingSince = 0; // when this screen started waiting for the main TV to play the current song
const WAITING_HINT_MS = 15_000;

$('#code').textContent = code;

// An audience link from the host carries the join token, so its QR code still works when the party
// is set to "scan to join". The server only hands the token back if it matches.
const hashToken = new URLSearchParams(location.hash.slice(1)).get('j');
let joinToken = hashToken || null;
let joinBase = null;
if (hashToken) history.replaceState(null, '', location.pathname);
function renderQr() {
  if (!joinBase) return;
  const url = joinToken ? `${joinBase}#j=${joinToken}` : joinBase;
  $$('.qr').forEach((img) => (img.src = `/api/qr?url=${encodeURIComponent(url)}`));
}

async function joinAudience() {
  try {
    const res = await call(socket, 'audience:join', { code, joinToken });
    joinToken = res?.joinToken ?? null;
    renderQr();
  } catch (err) {
    if (err.notStarted) {
      toast(err.message, { ms: 5000 });
      setTimeout(() => socket.connected && joinAudience(), 6000);
      return;
    }
    toast(`${err.message}. Check the address on the main TV (press H there).`, { error: true, ms: 10000 });
  }
}
socket.on('connect', joinAudience);
socket.on('room:state', (s) => {
  state = s;
  renderTicker();
  sync();
});
socket.on('player:status', (s) => {
  playback = s;
  playbackReceivedAt = Date.now() - (s.age ?? 0) * 1000;
  sync();
});

fetch('/api/config')
  .then((r) => r.json())
  .then(({ baseUrl }) => {
    const joinUrl = `${baseUrl}/r/${code}`;
    joinBase = joinUrl;
    renderQr();
    $('.join-url').textContent = joinUrl.replace(/^https?:\/\//, '');
  });

// ---- what's on screen ---------------------------------------------------------------

function sync() {
  if (!state) return;
  const now = state.nowPlaying;
  const onScreen = now && playback?.entryId === now.id; // the main TV is showing this song
  $('#idle').classList.toggle('hidden', Boolean(now));
  document.body.classList.toggle('idle-shown', !now);
  $('#intermission').classList.toggle('hidden', !now || onScreen);
  if (now && !onScreen) {
    $('#im-singer').textContent = now.singerName;
    $('#im-title').textContent = cleanTitle(now.title);
  }
  // The TV normally starts within a few seconds. If it doesn't (its tab is closed, or in the
  // background where the browser pauses it), say so instead of showing "Next up" forever.
  waitingSince = now && !onScreen ? waitingSince || Date.now() : 0;
  $('#im-waiting').classList.toggle('hidden', !waitingSince || Date.now() - waitingSince < WAITING_HINT_MS);

  if (!playerReady) return;
  if (!onScreen) {
    wantPlaying = false;
    if (loadedVideoId) player.pauseVideo();
    return;
  }

  wantPlaying = playback.playing;
  const target = playback.time + (playback.playing ? (Date.now() - playbackReceivedAt) / 1000 : 0);
  if (loadedVideoId !== playback.videoId) {
    loadedVideoId = playback.videoId;
    player.loadVideoById({ videoId: playback.videoId, startSeconds: target });
    return;
  }
  const isPlaying = player.getPlayerState() === YT.PlayerState.PLAYING;
  const drift = target - player.getCurrentTime(); // positive: this screen is behind the main TV
  if (wantPlaying && isPlaying && drift > CATCH_UP_DRIFT_SECONDS && drift <= SEEK_DRIFT_SECONDS) setRate(1.25);
  else {
    setRate(1);
    if (Math.abs(drift) > (wantPlaying ? SEEK_DRIFT_SECONDS : 0.5) || (drift < -0.8 && wantPlaying)) player.seekTo(target, true);
  }
  if (wantPlaying && !isPlaying) player.playVideo();
  if (!wantPlaying && isPlaying) player.pauseVideo();
}

let rate = 1;
function setRate(r) {
  if (r === rate) return;
  rate = r;
  try { player.setPlaybackRate(r); } catch { /* some videos only allow normal speed */ }
}

function renderTicker() {
  const now = state.nowPlaying;
  $('#now-singer').textContent = now ? now.singerName : '—';
  $('#now-title').textContent = now ? cleanTitle(now.title) : 'Nobody singing yet';

  const next = state.upcoming.slice(0, 3);
  const track = $('#marquee-track');
  const group = next.length
    ? `<span class="label">Up next</span>${next
        .map((e, i) => `<span><span class="n">${i + 1}</span><span class="who">${esc(e.singerName)}</span> <span class="what">· ${esc(cleanTitle(e.title))}</span></span>`)
        .join('<span class="sep">✦</span>')}`
    : `<span class="label">Up next</span><span class="what">Nobody yet. Scan the code and pick a song!</span>`;
  // Two copies side by side so the scroll loops seamlessly.
  track.innerHTML = `<div class="marquee-group">${group}</div><div class="marquee-group" aria-hidden="true">${group}</div>`;
  const width = track.firstElementChild.offsetWidth;
  track.style.setProperty('--marquee-duration', `${Math.max(12, width / MARQUEE_PX_PER_SECOND)}s`);
  track.classList.remove('scrolling');
  void track.offsetWidth; // restart the animation from the start
  track.classList.add('scrolling');
}

// ---- player ---------------------------------------------------------------------------

window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    // Muted so the browser lets it autoplay, and so it doesn't echo the main TV.
    playerVars: { autoplay: 1, mute: 1, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0 },
    events: {
      onReady: () => {
        playerReady = true;
        player.mute();
        sync();
      },
      onStateChange: ({ data }) => {
        if (data === YT.PlayerState.PLAYING && !wantPlaying) player.pauseVideo();
      },
    },
  });
};
const yt = document.createElement('script');
yt.src = 'https://www.youtube.com/iframe_api';
document.head.append(yt);

// Re-check sync every second. This is all local to this screen (the main TV still reports every 2 seconds),
// so it keeps the audience screen close without adding any load to the singer screen.
setInterval(sync, 1000);

// ---- sound toggle (shown when the mouse moves) --------------------------------------------

const soundBtn = $('#sound');
let quietTimer = null;
function showSoundButton() {
  soundBtn.classList.remove('quiet');
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => soundBtn.classList.add('quiet'), 3000);
}
document.addEventListener('mousemove', showSoundButton);
showSoundButton();
soundBtn.addEventListener('click', () => {
  if (!playerReady) return;
  muted = !muted;
  muted ? player.mute() : player.unMute();
  soundBtn.textContent = muted ? '🔇 Sound off' : '🔊 Sound on';
});

// ---- show this screen on another Cast device ------------------------------------------------
// Only from a normal tab (not when this page is itself running inside a Cast receiver).
if (window.top === window) {
  CastSender.init({ as: 'audience', party: () => ({ code, mode: 'audience', joinToken }) });
}

// Opened by the host console on a connected display: one click or key press goes fullscreen (browsers need it).
if (new URLSearchParams(location.search).get('fs')) {
  const goFullscreen = () => document.documentElement.requestFullscreen?.().catch(() => {});
  document.addEventListener('pointerdown', goFullscreen, { once: true });
  document.addEventListener('keydown', goFullscreen, { once: true });
}

Shortcuts.init([['F', 'Fullscreen']]);
document.addEventListener('keydown', (ev) => {
  if (ev.key.toLowerCase() === 'f') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
});
