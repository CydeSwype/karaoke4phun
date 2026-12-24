import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The joke score pop-up check is a plain browser script; run it in a sandbox with stub page globals.
const source = readFileSync(new URL('../public/common.js', import.meta.url), 'utf8');
const load = () => {
  const stub = { addEventListener() {} };
  return vm.runInNewContext(`${source}; ({ Scores })`, { document: stub, window: stub, navigator: {}, location: {} }).Scores;
};
const song = (id, extra = {}) => ({ id, score: 90, line: 'Nice!', endedAt: Date.now(), ...extra });

test('the first song of the night gets its score when the page opened before any song finished', () => {
  const Scores = load();
  const shown = [];
  Scores.check([], (e) => shown.push(e.id)); // page opens: nothing sung yet
  Scores.check([], (e) => shown.push(e.id)); // more updates while the first song plays
  Scores.check([song('a')], (e) => shown.push(e.id)); // first song ends
  assert.deepEqual(shown, ['a']);
  Scores.check([song('b'), song('a')], (e) => shown.push(e.id));
  assert.deepEqual(shown, ['a', 'b']);
});

test('songs that finished before the page opened are not shown again', () => {
  const Scores = load();
  const shown = [];
  Scores.check([song('a')], (e) => shown.push(e.id)); // reload after song a ended
  Scores.check([song('a')], (e) => shown.push(e.id));
  assert.deepEqual(shown, []);
  Scores.check([song('b'), song('a')], (e) => shown.push(e.id));
  assert.deepEqual(shown, ['b']);
});

test('each song is shown once, and songs without a score or that ended long ago are skipped', () => {
  const Scores = load();
  const shown = [];
  Scores.check(undefined, (e) => shown.push(e.id));
  Scores.check([song('a', { score: null })], (e) => shown.push(e.id)); // skipped straight away, no score
  Scores.check([song('b', { endedAt: Date.now() - 120_000 }), song('a')], (e) => shown.push(e.id));
  Scores.check([song('c'), song('b')], (e) => shown.push(e.id));
  Scores.check([song('c'), song('b')], (e) => shown.push(e.id));
  assert.deepEqual(shown, ['c']);
});
