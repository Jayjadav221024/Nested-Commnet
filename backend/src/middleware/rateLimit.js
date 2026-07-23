// Minimal in-memory, per-user sliding-window rate limiter.
// Requirement: POST /comments limited to 1 request per 3 seconds per
// authenticated user. This is server-side middleware (not client-enforced).
//
// Trade-off documented in README: an in-memory Map is process-local, which
// is fine for a single Node instance / this assessment's scope. In a
// horizontally-scaled deployment this would move to Redis (INCR + PEXPIRE)
// so the limit is shared across instances.

function rateLimit({ windowMs }) {
  const lastHitByUser = new Map();

  return function rateLimitMiddleware(req, res, next) {
    const userId = req.user && req.user.id;
    if (!userId) return next(); // requireAuth runs separately and will reject this anyway

    const now = Date.now();
    const last = lastHitByUser.get(userId);

    if (last && now - last < windowMs) {
      const retryAfterMs = windowMs - (now - last);
      res.set('Retry-After', Math.ceil(retryAfterMs / 1000).toString());
      return res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: `Please wait ${Math.ceil(retryAfterMs / 1000)}s before posting again.`,
        },
      });
    }

    lastHitByUser.set(userId, now);
    next();
  };
}

module.exports = { rateLimit };
