import { tooMany } from './errors.js';
import { logger } from './logger.js';

/**
 * Малък in-memory fixed-window limiter. Достатъчен за един локален процес
 * и не изисква Redis или външна услуга.
 */
export class RateWindow {
  constructor({ windowMs, max, name = 'limiter' }) {
    this.windowMs = windowMs;
    this.max = max;
    this.name = name;
    this.entries = new Map();
    this.timer = setInterval(() => this.cleanup(), Math.max(30_000, windowMs)).unref();
  }

  consume(key) {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    if (this.entries.size > 20_000) this.cleanup(true);
    return {
      allowed: entry.count <= this.max,
      remaining: Math.max(0, this.max - entry.count),
      retryAfterMs: Math.max(0, entry.resetAt - now)
    };
  }

  reset(key) {
    this.entries.delete(key);
  }

  cleanup(force = false) {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) this.entries.delete(key);
    }
    if (force && this.entries.size > 20_000) {
      const keep = [...this.entries.entries()].sort((a, b) => b[1].resetAt - a[1].resetAt).slice(0, 10_000);
      this.entries = new Map(keep);
      logger.warn('Rate limiter достигна лимит на записите и беше принудително изчистен.', {
        name: this.name,
        size: this.entries.size
      });
    }
  }

  close() {
    clearInterval(this.timer);
  }
}

export function rateLimitHttp({ windowMs, max, name, message, keyGenerator }) {
  const limiter = new RateWindow({ windowMs, max, name });
  return (req, res, next) => {
    const key = keyGenerator ? keyGenerator(req) : req.ip;
    const result = limiter.consume(key);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
      return next(tooMany(message, 'RATE_LIMITED'));
    }
    return next();
  };
}
