// GET /push/key · POST /push/subscribe · DELETE /push/subscribe · POST /push/test · POST /push/tick
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { vapidKeys, sendTo, tick } from '../push/index.js';
import { HttpError } from '../middleware/errors.js';

const subscription = z.object({
  subscription: z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string(), auth: z.string() }) }),
  tz: z.string().max(64).optional().default('UTC'),
});

export function pushRoutes(db, { send } = {}) {
  const r = Router();

  r.get('/key', async (req, res, next) => {
    try { res.json({ publicKey: (await vapidKeys(db)).publicKey }); } catch (e) { next(e); }
  });

  // The keep-alive cron and the app's own service worker both call this; it is idempotent.
  // Called every minute by the server itself and every 10 min by the keep-alive job. With
  // TICK_SECRET set, outside callers must present it: the pass is cheap but not free.
  r.post('/tick', async (req, res, next) => {
    try {
      if (process.env.TICK_SECRET && req.get('x-tick-secret') !== process.env.TICK_SECRET) throw new HttpError(401, 'unauthorized');
      res.json(await tick(db, { send }));
    } catch (e) { next(e); }
  });

  r.use(requireAuth(db));

  r.post('/subscribe', validate(subscription), async (req, res, next) => {
    try {
      const { subscription: sub, tz } = req.body;
      let zone = 'UTC';
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); zone = tz; } catch (_) { /* fuseau inconnu */ }
      await db.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, keys, tz, user_agent) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, keys = EXCLUDED.keys, tz = EXCLUDED.tz, failures = 0`,
        [req.user.id, sub.endpoint, JSON.stringify(sub.keys), zone, (req.get('user-agent') || '').slice(0, 200)],
      );
      res.status(201).json({ ok: true, tz: zone });
    } catch (e) { next(e); }
  });

  r.delete('/subscribe', validate(z.object({ endpoint: z.string().max(2000) })), async (req, res, next) => {
    try {
      await db.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [req.user.id, req.body.endpoint]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  r.get('/subscriptions', async (req, res, next) => {
    try {
      const rows = await db.query('SELECT endpoint, tz, user_agent, created_at FROM push_subscriptions WHERE user_id = $1', [req.user.id]);
      res.json({ subscriptions: rows.map((x) => ({ endpoint: x.endpoint, tz: x.tz, userAgent: x.user_agent, createdAt: x.created_at })) });
    } catch (e) { next(e); }
  });

  r.post('/test', async (req, res, next) => {
    try {
      await vapidKeys(db);
      const subs = await db.query('SELECT id, endpoint, keys, failures FROM push_subscriptions WHERE user_id = $1', [req.user.id]);
      let sent = 0;
      for (const sub of subs) if (await sendTo(db, sub, { title: 'Momentum', body: '👋', tag: 'test', url: './app.html#/settings' }, send)) sent++;
      res.json({ sent, devices: subs.length });
    } catch (e) { next(e); }
  });

  return r;
}
