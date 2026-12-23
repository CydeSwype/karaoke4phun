import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { existsSync } from 'node:fs';
import { Room, MUSIC_VIBES } from '../server/room.js';
import { startServer, call } from './helpers.js';

// ---- a stand-in for the browser's Web Audio, enough to count what the music builds ----------

class FakeParam {
  constructor(value = 0) {
    this.value = value;
  }
  setValueAtTime(v) { this.value = v; }
  linearRampToValueAtTime(v) { this.value = v; }
  exponentialRampToValueAtTime(v) { this.value = v; }
  setTargetAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
}

class FakeNode {
  constructor(ctx, kind) {
    this.kind = kind;
    this.outputs = new Set();
    ctx.created.push(this);
    for (const p of ['gain', 'frequency', 'Q', 'threshold', 'ratio', 'knee', 'attack', 'release', 'delayTime']) this[p] = new FakeParam();
  }
  connect(node) {
    this.outputs.add(node);
    return node;
  }
  disconnect() {
    this.outputs.clear();
  }
  start() {}
  stop() {}
}

class FakeContext {
  constructor() {
    this.created = [];
    this.currentTime = 0;
    this.sampleRate = 8000; // small buffers keep the test quick
    this.destination = { kind: 'destination' };
  }
  createBuffer(channels, length) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { getChannelData: (c) => data[c] };
  }
  resume() {}
}
for (const kind of ['Gain', 'Oscillator', 'BiquadFilter', 'DynamicsCompressor', 'Convolver', 'Delay', 'BufferSource']) {
  FakeContext.prototype[`create${kind}`] = function create() { return new FakeNode(this, kind); };
}

class FakeAudio {
  constructor() {
    this.src = '';
    this.volume = 1;
    this.paused = true;
    this.listeners = {};
    FakeAudio.made.push(this);
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  end() {
    for (const fn of this.listeners.ended ?? []) fn();
  }
}
FakeAudio.made = [];

const TRACKS = [{ src: '/music/a.mp3' }, { src: '/music/b.mp3' }, { src: '/music/c.mp3' }];

/** Loads public/music.js the way a browser page does, with timers we can run by hand. */
function loadMusic() {
  const timeouts = [];
  const intervals = new Map();
  let nextId = 1;
  const sandbox = {
    window: { AudioContext: FakeContext },
    Audio: FakeAudio,
    fetch: async () => ({ json: async () => TRACKS }),
    setInterval: (fn) => {
      intervals.set(nextId, fn);
      return nextId++;
    },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn) => timeouts.push(fn),
    clearTimeout: () => {},
    Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${readFileSync(new URL('../public/music.js', import.meta.url), 'utf8')}\nglobalThis.MUSIC = MUSIC;`, sandbox);
  return {
    MUSIC: sandbox.MUSIC,
    runTimeouts: () => timeouts.splice(0).forEach((fn) => fn()),
    /** Runs every interval timer `n` times (a fade takes about 20 to 50 ticks). */
    tick: (n = 60) => {
      for (let i = 0; i < n; i++) [...intervals.values()].forEach((fn) => fn());
    },
  };
}
const flush = () => new Promise((res) => setImmediate(res));

const count = (ctx, kind) => ctx.created.filter((n) => n.kind === kind).length;

test('without effects the music builds no echo and no reverb', () => {
  const { MUSIC } = loadMusic();
  const ctx = new FakeContext();
  MUSIC.createEngine(ctx, ctx.destination, { light: true, fx: false }).scheduleUntil(30);
  assert.equal(count(ctx, 'Convolver'), 0);
  assert.equal(count(ctx, 'Delay'), 0);
});

test('with effects on, the echo and reverb are back', () => {
  const { MUSIC } = loadMusic();
  const ctx = new FakeContext();
  MUSIC.createEngine(ctx, ctx.destination, { light: true, fx: true }).scheduleUntil(30);
  assert.equal(count(ctx, 'Convolver'), 1);
  assert.equal(count(ctx, 'Delay'), 1);
});

test('drums share their filters instead of making one for every hit', () => {
  const { MUSIC } = loadMusic();
  const ctx = new FakeContext();
  MUSIC.createEngine(ctx, ctx.destination, { light: true, fx: false }).scheduleUntil(60);
  const hits = count(ctx, 'BufferSource');
  assert.ok(hits > 100, `expected lots of drum hits in a minute, got ${hits}`);
  const drumFilters = ctx.created.filter((n) => n.kind === 'BiquadFilter' && ['highpass', 'bandpass'].includes(n.type));
  assert.equal(drumFilters.length, 2); // one for the hats, one for the snare
});

test('the TV plays recorded music unless the host turns on generated music', async () => {
  FakeAudio.made = [];
  const { MUSIC, runTimeouts } = loadMusic();
  MUSIC.unlock({ light: true });
  assert.equal(MUSIC.source, 'recorded');
  MUSIC.play();
  await flush(); // the track list arrives
  const audio = FakeAudio.made.at(-1);
  assert.ok(TRACKS.some((t) => t.src === audio.src));
  assert.equal(audio.paused, false);

  MUSIC.configure({ generated: true, vibe: 'disco' });
  assert.equal(MUSIC.source, 'generated');
  assert.equal(audio.paused, true); // the recorded player stopped

  MUSIC.configure({ fx: true }); // a new engine with echo and reverb
  assert.deepEqual({ ...MUSIC.options }, { generated: true, fx: true, vibe: 'disco' });
  MUSIC.configure({ vibe: 'no-such-vibe' });
  assert.equal(MUSIC.options.vibe, 'lounge');
  runTimeouts();

  MUSIC.configure({ generated: false });
  assert.equal(MUSIC.source, 'recorded');
});

test('recorded music plays the tracks one after another and fades in and out', () => {
  FakeAudio.made = [];
  const { MUSIC, tick } = loadMusic();
  const player = MUSIC.createRecordedPlayer();
  player.setTracks(TRACKS);
  player.play();
  const audio = player.audio;
  const first = player.track;
  tick();
  assert.equal(audio.volume, 1);
  audio.end();
  assert.equal(player.track, (first + 1) % TRACKS.length);
  assert.equal(audio.src, TRACKS[(first + 1) % TRACKS.length].src);
  player.stop();
  tick();
  assert.equal(audio.volume, 0);
  assert.equal(audio.paused, true);
});

test('every vibe makes music, and the vibes really differ', () => {
  const { MUSIC } = loadMusic();
  const kicksIn30s = {};
  for (const id of Object.keys(MUSIC.VIBES)) {
    const ctx = new FakeContext();
    MUSIC.createEngine(ctx, ctx.destination, { fx: false, vibe: id }).scheduleUntil(30);
    assert.ok(count(ctx, 'Oscillator') > 50, `${id} made almost nothing`);
    // Kicks are the oscillators that sweep down from 130 Hz.
    kicksIn30s[id] = ctx.created.filter((n) => n.kind === 'Oscillator' && n.frequency.value === 42).length;
  }
  assert.ok(kicksIn30s.disco > kicksIn30s.lounge * 1.5, JSON.stringify(kicksIn30s)); // four on the floor
  assert.ok(kicksIn30s.rainy < kicksIn30s.lounge, JSON.stringify(kicksIn30s)); // brushes
});

test('the vibe lists agree: the music, the console menu, the server and the recorded tracks', () => {
  const { MUSIC } = loadMusic();
  const { Vibes } = vm.runInNewContext(`${readFileSync(new URL('../public/vibes.js', import.meta.url), 'utf8')}; ({ Vibes })`);
  const musicIds = [...Object.keys(MUSIC.VIBES)];
  assert.deepEqual([...Vibes.CHOICES.map((v) => v.id)], musicIds);
  assert.deepEqual(MUSIC_VIBES, musicIds);
  for (const v of Vibes.CHOICES) assert.equal(v.name, MUSIC.VIBES[v.id].name);
  assert.equal(Vibes.DEFAULT, MUSIC.DEFAULT_VIBE);

  const tracks = JSON.parse(readFileSync(new URL('../public/music/tracks.json', import.meta.url), 'utf8'));
  assert.deepEqual(tracks.map((t) => t.vibe), musicIds);
  for (const t of tracks) assert.ok(existsSync(new URL(`../public${t.src}`, import.meta.url)), `${t.src} is missing`);
});

test('shuffle always lands on a different vibe, and can reach every other one', () => {
  const { Vibes } = vm.runInNewContext(`${readFileSync(new URL('../public/vibes.js', import.meta.url), 'utf8')}; ({ Vibes })`);
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const next = Vibes.shuffle('lounge');
    assert.notEqual(next, 'lounge');
    seen.add(next);
  }
  assert.equal(seen.size, Vibes.CHOICES.length - 1);
});

// ---- the setting itself ----------------------------------------------------------------------

test('a new party, or one saved before these settings, plays recorded music with no vibe picked yet', () => {
  const fresh = new Room('NEWW').display;
  assert.equal(fresh.musicFx, false);
  assert.equal(fresh.musicGenerated, false);
  assert.equal(fresh.musicVibe, null);
  const saved = new Room('OLDD').toJSON();
  delete saved.display.musicFx;
  delete saved.display.musicGenerated;
  delete saved.display.musicVibe;
  const old = Room.fromJSON(saved).display;
  assert.equal(old.musicFx, false);
  assert.equal(old.musicGenerated, false);
});

test('the host console sets generated music, its vibe and its effects, and guests cannot', async () => {
  const srv = await startServer();
  try {
    const tv = srv.connect();
    const hostKey = 'abcdef0123456789';
    const { code } = await call(tv, 'host:open', { code: 'MUFX', hostKey });
    const consoleSocket = srv.connect();
    assert.equal((await call(consoleSocket, 'console:join', { code, hostKey })).ok, true);
    const guest = srv.connect();
    await call(guest, 'remote:join', { code, clientId: 'guest-client-1', name: 'Gus' });

    assert.equal((await call(guest, 'admin:display', { musicFx: true })).ok, false);

    const next = new Promise((res) => tv.once('room:state', res));
    assert.equal((await call(consoleSocket, 'admin:display', { musicFx: true })).ok, true);
    assert.equal((await next).display.musicFx, true);

    const off = new Promise((res) => tv.once('room:state', res));
    await call(consoleSocket, 'admin:display', { musicFx: false });
    const state = await off;
    assert.equal(state.display.musicFx, false);
    assert.equal(state.display.music, true); // the music itself stays on

    assert.equal((await call(guest, 'admin:display', { musicGenerated: true })).ok, false);
    assert.equal((await call(consoleSocket, 'admin:display', { musicVibe: 'polka' })).ok, false); // not a vibe
    const gen = new Promise((res) => tv.once('room:state', res));
    await call(consoleSocket, 'admin:display', { musicGenerated: true, musicVibe: 'neon' });
    const { display } = await gen;
    assert.equal(display.musicGenerated, true);
    assert.equal(display.musicVibe, 'neon');
  } finally {
    await srv.stop();
  }
});
