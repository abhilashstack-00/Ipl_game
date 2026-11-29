// A small in-memory rate limiter for the login and register routes.
//
// Each limiter counts requests per key (for example the client's IP) in a fixed time window.
// A request is counted *before* it runs, so many requests fired at once can't all slip
// through while the first ones are still checking passwords. When the response turns out
// not to need counting (e.g. a successful login), the count is given back.
//
// Counts live in memory, so a server restart clears them. That's fine for one Render
// instance; several instances would need a shared store.

const MAX_KEYS = 100000; // memory bound: the oldest entries are dropped past this

function createRateLimiter({ windowMs, max, key, countWhen = () => true, message }) {
  const hits = new Map(); // key -> { count, resetAt }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits) if (entry.resetAt <= now) hits.delete(k);
  }, 60 * 1000);
  sweep.unref(); // don't keep the process alive just for this timer

  return function rateLimit(req, res, next) {
    const k = key(req);
    const now = Date.now();
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.delete(k);
      hits.set(k, entry);
      if (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value);
    }

    if (entry.count >= max) {
      const retrySecs = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      const minutes = Math.ceil(retrySecs / 60);
      res.set('Retry-After', String(retrySecs));
      return res.status(429).json({ error: `${message} Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    }

    entry.count += 1;
    res.on('finish', () => {
      if (!countWhen(res.statusCode) && entry.count > 0) entry.count -= 1;
    });
    next();
  };
}

const clientIp = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

module.exports = { createRateLimiter, clientIp };
