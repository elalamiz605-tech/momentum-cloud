// GET /data · PUT /data — the whole Momentum state, one JSON document per user, with
// optimistic concurrency: send the version you last saw; a stale version is refused (409).
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { HttpError } from '../middleware/errors.js';

const stateShape = z.object({
  version: z.number().int().optional(),
  habits: z.array(z.record(z.string(), z.unknown())),
  tasks: z.array(z.record(z.string(), z.unknown())),
  profile: z.record(z.string(), z.unknown()).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  updatedAt: z.string().optional(),
}).passthrough();

// End-to-end encrypted shape: the state is an opaque AES-GCM blob; `meta` is the small
// plaintext digest the server needs for push reminders and the buddy challenge.
const name = z.string().max(80);
const metaShape = z.object({
  updatedAt: z.string().max(40),
  lang: z.string().max(5).optional(),
  dayStart: z.number().int().min(0).max(6).optional(),
  recapTime: z.string().max(5).optional(),
  today: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), done: z.number().int().min(0), total: z.number().int().min(0), perfect: z.boolean(), left: z.array(name).max(100) }),
  plan: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.object({ due: z.array(name).max(100), reminders: z.array(z.object({ name, time: z.string().regex(/^\d{2}:\d{2}$/) })).max(300) })).refine((p) => Object.keys(p).length <= 14, 'at most 14 days'),
  bestStreak: z.number().int().min(0),
}).strict();
const encShape = z.object({
  enc: z.object({ v: z.literal(1), iv: z.string().min(8).max(64), ct: z.string().min(1) }),
  meta: metaShape,
}).strict();
export const isEncrypted = (data) => !!(data && data.enc && data.meta);

/** Settings that must never leave the device: local tokens and keys are stripped before storage. */
function stripSecrets(data) {
  if (isEncrypted(data)) return data;
  const s = structuredClone(data);
  if (s.settings) {
    if (s.settings.sync) s.settings.sync = { ...s.settings.sync, token: '' };
    if (s.settings.ai) s.settings.ai = { ...s.settings.ai, key: '' };
    delete s.settings.cloud;
  }
  return s;
}

export function dataRoutes(db) {
  const r = Router();
  r.use(requireAuth(db));

  r.get('/', async (req, res, next) => {
    try {
      const [row] = await db.query('SELECT data, version, updated_at FROM states WHERE user_id = $1', [req.user.id]);
      if (!row) throw new HttpError(404, 'no_state');
      res.json({ data: row.data, version: row.version, updatedAt: row.updated_at });
    } catch (e) { next(e); }
  });

  r.put('/', validate(z.object({ data: z.union([encShape, stateShape]), baseVersion: z.number().int().min(0).optional() })), async (req, res, next) => {
    try {
      const { data, baseVersion } = req.body;
      const [current] = await db.query('SELECT version, updated_at FROM states WHERE user_id = $1', [req.user.id]);
      if (current && baseVersion !== undefined && baseVersion !== current.version) {
        throw new HttpError(409, 'version_conflict', { version: current.version, updatedAt: current.updated_at });
      }
      const clean = stripSecrets(data);
      const [row] = await db.query(
        `INSERT INTO states (user_id, data, version, updated_at) VALUES ($1, $2, 1, now())
         ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, version = states.version + 1, updated_at = now()
         RETURNING version, updated_at`,
        [req.user.id, JSON.stringify(clean)],
      );
      res.json({ version: row.version, updatedAt: row.updated_at });
    } catch (e) { next(e); }
  });

  r.delete('/', async (req, res, next) => {
    try {
      await db.query('DELETE FROM states WHERE user_id = $1', [req.user.id]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  return r;
}
