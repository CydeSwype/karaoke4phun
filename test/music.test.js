import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Room } from '../server/room.js';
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

/** Loads public/music.js the way a browser page does, with timers we can run by hand. */
function loadMusic() {
  const timeouts = [];
  const sandbox = {
    window: { AudioContext: FakeContext },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn) => timeouts.push(fn),
    clearTimeout: () => {},
    Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${readFileSync(new URL('../public/music.js', import.meta.url), 'utf8')}\nglobalThis.MUSIC = MUSIC;`, sandbox);
  return { MUSIC: sandbox.MUSIC, runTimeouts: () => timeouts.splice(0).forEach((fn) => fn()) };
}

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

test('the live player starts with effects off and swaps engines when the host turns them on', () => {
  const { MUSIC, runTimeouts } = loadMusic();
  MUSIC.unlock({ light: true });
  assert.equal(MUSIC.effects, false);
  MUSIC.play();
  MUSIC.setEffects(true);
  assert.equal(MUSIC.effects, true);
  runTimeouts(); // the old engine's fade-out finishes and it is unhooked
  MUSIC.setEffects(true); // no change, nothing new built
  MUSIC.setEffects(false);
  assert.equal(MUSIC.effects, false);
});

// ---- the setting itself ----------------------------------------------------------------------

test('echo and reverb are off for a new party and for one saved before the setting existed', () => {
  assert.equal(new Room('NEWW').display.musicFx, false);
  const saved = new Room('OLDD').toJSON();
  delete saved.display.musicFx;
  assert.equal(Room.fromJSON(saved).display.musicFx, false);
});

test('the host console turns the music effects on and off, and guests cannot', async () => {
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
  } finally {
    await srv.stop();
  }
});
