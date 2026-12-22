// Keeps trying to join a party without hammering the server or the screen.
//
// - One attempt at a time, and one pending retry at most, however many times it's started (socket reconnects,
//   tab focus, the TV page saying it's back).
// - Retries back off: 3s, 6s, 12s… up to a minute. Failed joins count toward the server's per-network limit, which
//   guests on the same Wi-Fi share, so a console left waiting must not use it up.
// - onFail hears whether this is a new problem or the same one again, so the page can toast once and keep the
//   rest of the streak in its status line.

/* exported JoinRetry */
const JoinRetry = {
  create({ attempt, onOk, onFail, shouldRetry = () => true, baseMs = 3000, maxMs = 60_000, minGapMs = 3000, now = () => Date.now(), timers = globalThis }) {
    let timer = null;
    let running = false;
    let rerun = false;
    let failures = 0;
    let lastError = null;
    let lastTry = 0;
    let stopped = false;

    const delay = () => Math.min(maxMs, baseMs * 2 ** Math.max(0, failures - 1));

    function cancel() {
      if (timer) timers.clearTimeout(timer);
      timer = null;
    }

    async function run() {
      cancel();
      if (stopped) return;
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      lastTry = now();
      try {
        const res = await attempt();
        failures = 0;
        lastError = null;
        onOk?.(res);
      } catch (err) {
        failures += 1;
        const repeat = err?.message === lastError;
        lastError = err?.message ?? null;
        onFail?.(err, { repeat, failures, retryInMs: shouldRetry(err) ? delay() : null });
        if (!rerun && !stopped && shouldRetry(err)) timer = timers.setTimeout(run, delay());
      } finally {
        running = false;
        if (rerun && !stopped) {
          rerun = false;
          run();
        }
      }
    }

    return {
      /** Try now (a fresh connection): resets the backoff and cancels any pending retry. The last error is kept, so
       * the same problem after a reconnect still counts as a repeat. */
      start() {
        stopped = false;
        failures = 0;
        return run();
      },
      /** Try sooner if we're waiting to retry (the TV page just opened, the tab came back), but not in a burst. */
      nudge() {
        if (!timer || running || now() - lastTry < minGapMs) return;
        run();
      },
      /** Stop retrying (disconnected, or joined some other way). */
      stop() {
        stopped = true;
        rerun = false;
        cancel();
      },
      get waiting() {
        return Boolean(timer);
      },
    };
  },
};
