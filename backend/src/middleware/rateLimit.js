import { AppError } from '../utils/errors.js'

export function createRateLimiter({ windowMs, max, keyGenerator = (req) => req.ip }) {
  const requests = new Map()

  const limiter = (req, res, next) => {
    const now = Date.now()
    for (const [requestKey, entry] of requests) {
      if (entry.resetAt <= now) requests.delete(requestKey)
    }
    const key = keyGenerator(req)
    const current = requests.get(key)
    const entry = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current
    entry.count += 1
    requests.set(key, entry)

    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)))
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.'))
    }
    return next()
  }
  limiter.getTrackedKeyCount = () => requests.size
  return limiter
}
