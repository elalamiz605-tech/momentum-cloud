// Buddies: an invite code links two accounts; each sees the other's day at a glance.
// POST /buddies/invite · POST /buddies/join · GET /buddies · DELETE /buddies/:id
import { Router } from 'express';
import { z } from 'zod';
import { randomInt } from 'node:crypto';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { HttpError } from '../middleware/errors.js';
import { localNow, daySummary, stateSettings } from '../habits.js';
import { isUuid } from '../middleware/validate.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const makeCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export function buddyRoutes(db) {
  const r = Router();
  r.use(requireAuth(db));

  r.post('/invite', async (req, res, next) => {
    try {
      await db.query('DELETE FROM buddy_invites WHERE user_id = $1 OR expires_at < now()', [req.user.id]);
      const code = makeCode();
      const expires = new Date(Date.now() + 48 * 3600e3);
      await db.query('INSERT INTO buddy_invites (code, user_id, expires_at) VALUES ($1, $2, $3)', [code, req.user.id, expires]);
      res.status(201).json({ code, expiresAt: expires.toISOString() });
    } catch (e) { next(e); }
  });

  r.post('/join', validate(z.object({ code: z.string().trim().toUpperCase().length(6) })), async (req, res, next) => {
    try {
      const [inv] = await db.query('SELECT user_id FROM buddy_invites WHERE code = $1 AND expires_at > now()', [req.body.code]);
      if (!inv) throw new HttpError(404, 'invalid_code');
      if (inv.user_id === req.user.id) throw new HttpError(400, 'own_code');
      await db.query('INSERT INTO buddies (user_id, buddy_id) VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING', [req.user.id, inv.user_id]);
      await db.query('DELETE FROM buddy_invites WHERE code = $1', [req.body.code]);
      const [u] = await db.query('SELECT id, name FROM users WHERE id = $1', [inv.user_id]);
      res.status(201).json({ buddy: { id: u.id, name: u.name || '…' } });
    } catch (e) { next(e); }
  });

  r.get('/', async (req, res, next) => {
    try {
      const tz = typeof req.query.tz === 'string' ? req.query.tz : 'UTC';
      const rows = await db.query(
        `SELECT u.id, u.name, s.data, b.created_at FROM buddies b JOIN users u ON u.id = b.buddy_id
           LEFT JOIN states s ON s.user_id = u.id WHERE b.user_id = $1 ORDER BY b.created_at`,
        [req.user.id],
      );
      const buddies = rows.map((x) => {
        const state = x.data || { habits: [], settings: {} };
        let key;
        try { key = localNow(tz, stateSettings(state).dayStart || 0).key; } catch (_) { key = localNow('UTC').key; }
        let sum;
        try { sum = daySummary(state, key); } catch (_) { sum = { done: 0, total: 0, perfect: false, bestStreak: 0 }; }
        return { id: x.id, name: x.name || '…', since: x.created_at, today: { done: sum.done, total: sum.total, perfect: sum.perfect }, bestStreak: sum.bestStreak };
      });
      res.json({ buddies });
    } catch (e) { next(e); }
  });

  r.delete('/:id', async (req, res, next) => {
    try {
      if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
      const gone = await db.query('DELETE FROM buddies WHERE (user_id = $1 AND buddy_id = $2) OR (user_id = $2 AND buddy_id = $1) RETURNING user_id', [req.user.id, req.params.id]);
      if (!gone.length) throw new HttpError(404, 'not_found');
      res.status(204).end();
    } catch (e) { next(e); }
  });

  return r;
}
