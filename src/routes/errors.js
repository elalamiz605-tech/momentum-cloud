// Anonymous error reports from the app.
//   POST /errors            public, rate limited per IP (the IP is never stored)
//   GET  /errors/summary    owner only: Authorization: Bearer $ADMIN_TOKEN, errors grouped over the last 7 days
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { HttpError } from '../middleware/errors.js';
import { config } from '../config.js';

const MAX_ROWS = 5000;
const KEEP_DAYS = 30;

const str = (n) => z.string().max(n).optional().default('');
const report = z.object({ message: z.string().min(1).max(300), source: str(200), stack: str(1500), route: str(40), version: str(20), agent: str(160) });

export function errorRoutes(db) {
  const r = Router();
  const limiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => config.isTest });

  r.post('/', limiter, validate(report), async (req, res, next) => {
    try {
      const e = req.body;
      await db.query('INSERT INTO client_errors (message, source, stack, route, version, agent) VALUES ($1, $2, $3, $4, $5, $6)', [e.message, e.source, e.stack, e.route, e.version, e.agent]);
      // Keep the table small: drop old rows and cap the total.
      await db.query("DELETE FROM client_errors WHERE at < now() - ($1 || ' days')::interval", [String(KEEP_DAYS)]);
      await db.query('DELETE FROM client_errors WHERE id IN (SELECT id FROM client_errors ORDER BY id DESC OFFSET $1)', [MAX_ROWS]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  r.get('/summary', async (req, res, next) => {
    try {
      const token = process.env.ADMIN_TOKEN || '';
      const given = (req.get('authorization') || '').replace(/^Bearer /, '');
      const a = Buffer.from(given), b = Buffer.from(token);
      if (!token || a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(404, 'not_found');
      const rows = await db.query(
        `SELECT message, route, version, count(*)::int AS n, max(at) AS last_seen, min(source) AS source
           FROM client_errors WHERE at > now() - interval '7 days' GROUP BY message, route, version ORDER BY n DESC, last_seen DESC LIMIT 50`);
      res.json({ errors: rows });
    } catch (err) { next(err); }
  });

  return r;
}
