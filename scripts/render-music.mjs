// Records the between-song music to MP3 files, for TVs too slow to generate it live (a first-generation
// Chromecast crackles). Runs public/music.js unchanged in an offline audio context, so the files sound
// like the live music, dry (no echo or reverb). One track per vibe, each about two and a half minutes, with a
// fixed seed, so a re-run makes the same files.
//
//   npm install --no-save node-web-audio-api   (an offline Web Audio for Node; not an app dependency)
//   node scripts/render-music.mjs              (needs ffmpeg with libmp3lame on the PATH)
//
// Writes public/music/<vibe>.mp3 and public/music/tracks.json.

import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const { OfflineAudioContext } = await import('node-web-audio-api');

const TRACK_SEC = 150; // roughly; each track is a whole number of bars
const TAIL_SEC = 4; // let the last notes ring, then fade
const SAMPLE_RATE = 44100;
const LEVEL = 0.55; // the live player's level, so recorded and live music are equally loud
const OUT = path.resolve('public/music');

/** A small seeded random number generator (mulberry32), so each track is the same on every run. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Loads public/music.js with its own Math.random, the way a browser page loads it. */
function loadMusic(seed) {
  const math = Object.create(Math);
  math.random = seeded(seed);
  const sandbox = { window: {}, Math: math, setInterval, clearInterval, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(`${readFileSync('public/music.js', 'utf8')}\nglobalThis.MUSIC = MUSIC;`, sandbox);
  return sandbox.MUSIC;
}

/** 16-bit mono WAV from a Float32Array. */
function wav(samples, rate) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  return buf;
}

mkdirSync(OUT, { recursive: true });
const work = path.join(tmpdir(), `kf-music-${process.pid}`);
mkdirSync(work, { recursive: true });
const tracks = [];

const vibes = Object.entries(loadMusic(1).VIBES);
for (const [i, [vibe, { bpm, name: vibeName }]] of vibes.entries()) {
  const seed = 1000 + i * 17;
  const bars = Math.round((TRACK_SEC * bpm) / 240 / 4) * 4; // whole four-bar phrases
  const musicSec = (bars * 4 * 60) / bpm;
  const seconds = musicSec + TAIL_SEC;
  const ctx = new OfflineAudioContext(1, Math.ceil(seconds * SAMPLE_RATE), SAMPLE_RATE);
  const engine = loadMusic(seed).createEngine(ctx, ctx.destination, { light: false, fx: false, vibe });
  engine.master.gain.value = LEVEL;
  engine.restart(0, 0.05);
  engine.scheduleUntil(musicSec);
  const rendered = await ctx.startRendering();
  const samples = rendered.getChannelData(0);

  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const name = `${vibe}.mp3`;
  const wavPath = path.join(work, `${vibe}.wav`);
  writeFileSync(wavPath, wav(samples, SAMPLE_RATE));
  // A short fade in (no click) and a fade over the ringing tail.
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', wavPath,
    '-af', `afade=t=in:d=0.05,afade=t=out:st=${(seconds - TAIL_SEC).toFixed(2)}:d=${TAIL_SEC}`,
    '-codec:a', 'libmp3lame', '-b:a', '96k', '-ac', '1', path.join(OUT, name),
  ]);
  tracks.push({ src: `/music/${name}`, vibe, name: vibeName, seconds: Math.round(seconds) });
  console.log(`${name}: ${seconds.toFixed(1)} s, peak ${(20 * Math.log10(peak)).toFixed(1)} dBFS`);
}

writeFileSync(path.join(OUT, 'tracks.json'), `${JSON.stringify(tracks, null, 2)}\n`);
rmSync(work, { recursive: true, force: true });
