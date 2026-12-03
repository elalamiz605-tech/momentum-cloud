// Groups: creating one needs Pro (a friend can join with the code for free).
// POST /groups · POST /groups/join · GET /groups · POST /groups/:id/summary · DELETE /groups/:id
// Members push a small public summary of their week; the server never reads habit data for this.
import { Router } from 'express';
import { z } from 'zod';
import { randomInt } from 'node:crypto';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { validate, isUuid } from '../middleware/validate.js';
import { HttpError } from '../middleware/errors.js';
import { requirePro } from '../pro.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const MAX_GROUPS = 5, MAX_MEMBERS = 20;

const summarySchema = z.object({
  rate: z.number().min(0).max(1),
  streak: z.number().int().min(0).max(100000),
  done: z.number().int().min(0).max(10000),
  total: z.number().int().min(0).max(10000),
  perfect: z.number().int().min(0).max(7),
});

export function groupRoutes(db) {
  const r = Router();
  r.use(requireAuth(db));

  const membership = async (groupId, userId) => {
    if (!isUuid(groupId)) throw new HttpError(404, 'not_found');
    const [m] = await db.query('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
    if (!m) throw new HttpError(404, 'not_found');
  };

  const listFor = async (userId) => {
    const groups = await db.query(
      `SELECT g.id, g.name, g.code, g.owner_id, g.created_at FROM groups g JOIN group_members m ON m.group_id = g.id
         WHERE m.user_id = $1 ORDER BY g.created_at`, [userId]);
    const out = [];
    for (const g of groups) {
      const members = await db.query(
        `SELECT u.id, u.name, m.summary, m.summary_at, m.joined_at FROM group_members m JOIN users u ON u.id = m.user_id
           WHERE m.group_id = $1 ORDER BY m.joined_at`, [g.id]);
      out.push({
        id: g.id, name: g.name, code: g.code, owner: g.owner_id === userId, createdAt: g.created_at,
        members: members.map((x) => ({ id: x.id, name: x.name || '…', me: x.id === userId, summary: x.summary || {}, summaryAt: x.summary_at })),
      });
    }
    return out;
  };

  r.post('/', requireVerified, requirePro, validate(z.object({ name: z.string().trim().min(1).max(40) })), async (req, res, next) => {
    try {
      const [{ n }] = await db.query('SELECT count(*)::int AS n FROM group_members WHERE user_id = $1', [req.user.id]);
      if (n >= MAX_GROUPS) throw new HttpError(400, 'too_many_groups');
      let code = makeCode();
      for (let i = 0; i < 5; i++) { const [dup] = await db.query('SELECT 1 FROM groups WHERE code = $1', [code]); if (!dup) break; code = makeCode(); }
      const [g] = await db.query('INSERT INTO groups (name, code, owner_id) VALUES ($1, $2, $3) RETURNING id', [req.body.name, code, req.user.id]);
      await db.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [g.id, req.user.id]);
      res.status(201).json({ group: (await listFor(req.user.id)).find((x) => x.id === g.id) });
    } catch (e) { next(e); }
  });

  r.post('/join', requireVerified, validate(z.object({ code: z.string().trim().toUpperCase().length(6) })), async (req, res, next) => {
    try {
      const [g] = await db.query('SELECT id FROM groups WHERE code = $1', [req.body.code]);
      if (!g) throw new HttpError(404, 'invalid_code');
      const [{ n }] = await db.query('SELECT count(*)::int AS n FROM group_members WHERE group_id = $1', [g.id]);
      if (n >= MAX_MEMBERS) throw new HttpError(400, 'group_full');
      const [{ mine }] = await db.query('SELECT count(*)::int AS mine FROM group_members WHERE user_id = $1', [req.user.id]);
      const [already] = await db.query('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [g.id, req.user.id]);
      if (!already && mine >= MAX_GROUPS) throw new HttpError(400, 'too_many_groups');
      await db.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [g.id, req.user.id]);
      res.status(201).json({ group: (await listFor(req.user.id)).find((x) => x.id === g.id) });
    } catch (e) { next(e); }
  });

  r.get('/', async (req, res, next) => { try { res.json({ groups: await listFor(req.user.id) }); } catch (e) { next(e); } });

  r.post('/:id/summary', validate(summarySchema), async (req, res, next) => {
    try {
      await membership(req.params.id, req.user.id);
      await db.query('UPDATE group_members SET summary = $3, summary_at = now() WHERE group_id = $1 AND user_id = $2', [req.params.id, req.user.id, JSON.stringify(req.body)]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  r.delete('/:id', async (req, res, next) => {
    try {
      await membership(req.params.id, req.user.id);
      await db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [req.params.id, req.user.id]);
      await db.query('DELETE FROM groups WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1)', [req.params.id]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  return r;
}
