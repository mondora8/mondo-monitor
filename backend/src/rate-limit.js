import { rateLimit } from 'express-rate-limit';
import { sha256 } from './crypto.js';
import { one, q } from './db.js';

/** Counts in the database, because on some hosts every request may reach a different instance. */
class PgStore {
  constructor(name) { this.prefix = name; this.localKeys = false; }
  init({ windowMs }) { this.windowMs = windowMs; }
  k(key) { return sha256(`${this.prefix}:${key}`); }
  async increment(key) {
    const r = await one(`insert into rate_hits (key, hits, reset_at) values ($1, 1, now() + $2 * interval '1 millisecond')
      on conflict (key) do update set hits = case when rate_hits.reset_at < now() then 1 else rate_hits.hits + 1 end,
        reset_at = case when rate_hits.reset_at < now() then excluded.reset_at else rate_hits.reset_at end
      returning hits, reset_at`, [this.k(key), this.windowMs]);
    return { totalHits: r.hits, resetTime: r.reset_at };
  }
  async decrement(key) { await q('update rate_hits set hits = greatest(hits - 1, 0) where key = $1', [this.k(key)]); }
  async resetKey(key) { await q('delete from rate_hits where key = $1', [this.k(key)]); }
}

/** Limits failed attempts per 15 minutes; successful ones do not count. */
export const attempts = (name, limit, keyGenerator) => rateLimit({
  windowMs: 15 * 60e3, limit, standardHeaders: 'draft-7', legacyHeaders: false, skipSuccessfulRequests: true,
  store: new PgStore(name), ...(keyGenerator && { keyGenerator }),
  handler: (_q, res) => res.status(429).json({ error: 'too_many_attempts', message: 'Too many attempts. Wait 15 minutes and try again.' }),
});
