import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { startServer, call } from './helpers.js';

// The console's join loop is a plain browser script; run it in a sandbox with a fake clock.
const source = readFileSync(new URL('../public/join-retry.js', import.meta.url), 'utf8');
const { JoinRetry } = vm.runInNewContext(`${source}; ({ JoinRetry })`);

function fakeClock() {
  let t = 0;
  let nextId = 1;
  const pending = new Map(); // id -> { at, fn }
  return {
    now: () => t,
    timers: {
      setTimeout(fn, ms) {
        const id = nextId++;
        pending.set(id, { at: t + ms, fn });
        return id;
      },
      clearTimeout(id) {
        pending.delete(id);
      },
    },
    pendingCount: () => pending.size,
    /** Moves time forward, running each timer that comes due (and letting its promise settle). */
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...pending].filter(([, p]) => p.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].fn();
        await flush();
      }
      t = end;
    },
  };
}
const flush = () => new Promise((r) => setImmediate(r));
const noParty = () => Object.assign(new Error('No party with that code. Is the TV page open?'), { reason: 'no-party' });

function setup({ attempt, shouldRetry } = {}) {
  const clock = fakeClock();
  const log = { tries: [], fails: [], oks: 0 };
  const joiner = JoinRetry.create({
    attempt: async () => {
      log.tries.push(clock.now());
      return attempt ? attempt(log.tries.length) : Promise.reject(noParty());
    },
    shouldRetry,
    onOk: () => (log.oks += 1),
    onFail: (err, info) => log.fails.push({ message: err.message, ...info }),
    now: clock.now,
    timers: clock.timers,
  });
  return { clock, log, joiner };
}

test('while the TV page is closed, retries back off to a minute and the toast shows once', async () => {
  const { clock, log, joiner } = setup();
  joiner.start();
  await flush();
  await clock.advance(10 * 60_000);

  // 0, 3, 9, 21, 45, 93 s, then every 60 s: well under the server's 20 failed joins per 10 minutes.
  assert.deepEqual(log.tries.slice(0, 6), [0, 3000, 9000, 21000, 45000, 93000]);
  assert.equal(log.tries[7] - log.tries[6], 60_000);
  assert.ok(log.tries.length <= 15, `${log.tries.length} tries in 10 minutes`);
  // Only the first failure is new; every later one is the same problem again (no new toast).
  assert.equal(log.fails.filter((f) => !f.repeat).length, 1);
  assert.equal(clock.pendingCount(), 1); // never more than one retry waiting
});

test('reconnects and repeated starts never stack up retry loops', async () => {
  const { clock, log, joiner } = setup();
  for (let i = 0; i < 5; i++) joiner.start(); // a flurry of socket reconnects
  await flush();
  await flush();
  assert.ok(log.tries.length <= 2, `${log.tries.length} tries for one flurry`); // the one in flight, plus one rerun
  assert.equal(clock.pendingCount(), 1);
  await clock.advance(5 * 60_000);
  assert.equal(clock.pendingCount(), 1);
  // One loop: no two tries at the same moment after the flurry.
  const later = log.tries.slice(2);
  assert.equal(new Set(later).size, later.length);
  // A reconnect reports the same problem as a repeat, so it doesn't toast again.
  assert.equal(log.fails.filter((f) => !f.repeat).length, 1);
});

test('joins as soon as the TV page opens the party, then stops retrying', async () => {
  let tvOpen = false;
  const { clock, log, joiner } = setup({ attempt: () => (tvOpen ? Promise.resolve({ joinToken: 't' }) : Promise.reject(noParty())) });
  joiner.start();
  await flush();
  await clock.advance(30_000); // backing off now
  tvOpen = true;
  joiner.nudge(); // the TV page announced the party
  await flush();
  assert.equal(log.oks, 1);
  assert.equal(clock.pendingCount(), 0);
  const tries = log.tries.length;
  await clock.advance(10 * 60_000);
  assert.equal(log.tries.length, tries);
});

test('nudges are throttled and a stale host key is not retried', async () => {
  const { clock, log, joiner } = setup();
  joiner.start();
  await flush();
  joiner.nudge(); // right after a try: ignored
  joiner.nudge();
  await flush();
  assert.equal(log.tries.length, 1);

  const stale = setup({
    attempt: () => Promise.reject(Object.assign(new Error('That host link is out of date.'), { reason: 'bad-host-key' })),
    shouldRetry: (err) => err.reason !== 'bad-host-key',
  });
  stale.joiner.start();
  await flush();
  await stale.clock.advance(10 * 60_000);
  assert.equal(stale.log.tries.length, 1);
  assert.equal(stale.log.fails[0].retryInMs, null);
});

test('stop() cancels the pending retry', async () => {
  const { clock, log, joiner } = setup();
  joiner.start();
  await flush();
  joiner.stop();
  await clock.advance(10 * 60_000);
  assert.equal(log.tries.length, 1);
  assert.equal(joiner.waiting, false);
});

test('console:join says why it failed, so the console knows whether to wait or stop', async () => {
  const srv = await startServer();
  try {
    const tv = srv.connect();
    const consoleSocket = srv.connect();
    const missing = await call(consoleSocket, 'console:join', { code: 'ZZZZ', hostKey: 'abcdef0123456789' });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, 'no-party');

    const opened = await call(tv, 'host:open', { code: null, hostKey: 'abcdef0123456789' });
    assert.equal(opened.ok, true);
    const wrongKey = await call(consoleSocket, 'console:join', { code: opened.code, hostKey: '0000000000000000' });
    assert.equal(wrongKey.reason, 'bad-host-key');
    assert.equal((await call(consoleSocket, 'console:join', { code: opened.code, hostKey: opened.hostKey })).ok, true);
  } finally {
    await srv.stop();
  }
});
