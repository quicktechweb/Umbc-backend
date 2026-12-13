/**
 * Tiny in-memory rate limiter (no extra dependency).
 * Good for a single server instance; use Redis-based limiting when running several.
 *
 *   router.post('/login', rateLimit({ windowMs: 15 * 60_000, max: 10 }), login)
 */
export default function rateLimit({ windowMs = 15 * 60 * 1000, max = 10, keyFn, message } = {}) {
  const hits = new Map() // key -> { count, resetAt }

  // clean expired entries now and then
  setInterval(() => {
    const now = Date.now()
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key)
  }, windowMs).unref()

  return (req, res, next) => {
    const key = keyFn ? keyFn(req) : req.ip
    const now = Date.now()
    let entry = hits.get(key)
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs }
      hits.set(key, entry)
    }
    entry.count += 1

    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000)
      res.set('Retry-After', String(retryAfter))
      return res.status(429).json({
        success: false,
        message: message || `Too many attempts. Please try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
      })
    }
    next()
  }
}
