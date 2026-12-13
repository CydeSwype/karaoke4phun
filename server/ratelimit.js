/** A small in-memory limiter: at most `max` hits per key (usually an IP address) in any `windowMs`. */
export function createLimiter({ windowMs, max }) {
  const hits = new Map(); // key -> timestamps of recent hits

  const prune = (list, now) => {
    while (list.length && now - list[0] >= windowMs) list.shift();
    return list;
  };

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, list] of hits) if (!prune(list, now).length) hits.delete(key);
  }, windowMs);
  sweep.unref();

  return {
    /** True if this key has used up its allowance, without counting a new hit. */
    blocked(key, now = Date.now()) {
      return prune(hits.get(key) ?? [], now).length >= max;
    },
    /** Records a hit and returns true if it's allowed. */
    hit(key, now = Date.now()) {
      const list = prune(hits.get(key) ?? [], now);
      if (list.length >= max) {
        hits.set(key, list);
        return false;
      }
      list.push(now);
      hits.set(key, list);
      return true;
    },
  };
}

/** Express middleware that answers 429 once a client goes over the limit. */
export function limitRequests(limiter, onBlock) {
  return (req, res, next) => {
    if (limiter.hit(req.ip)) return next();
    onBlock?.(req);
    res.status(429).json({ error: 'Too many requests, slow down a little' });
  };
}
