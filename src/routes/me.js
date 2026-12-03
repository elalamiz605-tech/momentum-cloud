// GET /me · PATCH /me · POST /me/password · DELETE /me · GET /me/sessions
import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireVerified } from '../middleware/auth.js';
import { config } from '../config.js';
import { startTrial, redeemCode } from '../pro.js';
import { validate, isUuid } from '../middleware/validate.js';
import { HttpError } from '../middleware/errors.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { publicUser } from './auth.js';
import { newSecret, verifyTotp, otpauthURL } from '../auth/totp.js';
import { summary as referralSummary } from '../referrals.js';

export function meRoutes(db) {
  const r = Router();
  r.use(requireAuth(db));

  r.get('/', (req, res) => res.json({ user: publicUser(req.user) }));

  r.get('/referral', async (req, res, next) => { try { res.json(await referralSummary(db, req.user.id)); } catch (e) { next(e); } });

  // Pro trial and activation codes (checked here so the server-side Pro features know about them).
  const proLimiter = rateLimit({ windowMs: 3600e3, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => config.isTest, keyGenerator: (req) => req.user.id });
  r.post('/pro/trial', requireVerified, async (req, res, next) => { try { res.json(await startTrial(db, req.user.id)); } catch (e) { next(e); } });
  r.post('/pro/redeem', proLimiter, validate(z.object({ code: z.string().trim().min(4).max(40) })), async (req, res, next) => {
    try { res.json(await redeemCode(db, req.user.id, req.body.code)); } catch (e) { next(e); }
  });

  r.patch('/', validate(z.object({ name: z.string().trim().max(30).optional(), lang: z.enum(['en', 'fr', 'es', 'ar']).optional() })), async (req, res, next) => {
    try {
      const { name, lang } = req.body;
      const [user] = await db.query(
        'UPDATE users SET name = COALESCE($2, name), lang = COALESCE($3, lang), updated_at = now() WHERE id = $1 RETURNING *',
        [req.user.id, name ?? null, lang ?? null],
      );
      res.json({ user: publicUser(user) });
    } catch (e) { next(e); }
  });

  r.post('/password', validate(z.object({ current: z.string(), next: z.string().min(8).max(200) })), async (req, res, next) => {
    try {
      const [user] = await db.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
      if (!(await verifyPassword(req.body.current, user.password_hash))) throw new HttpError(401, 'invalid_credentials');
      await db.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [req.user.id, await hashPassword(req.body.next)]);
      // Changing the password signs out every other device.
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [req.user.id, req.sessionId]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  r.get('/sessions', async (req, res, next) => {
    try {
      const rows = await db.query('SELECT id, user_agent, created_at, last_used_at, expires_at FROM sessions WHERE user_id = $1 ORDER BY last_used_at DESC', [req.user.id]);
      res.json({ sessions: rows.map((s) => ({ id: s.id, current: s.id === req.sessionId, userAgent: s.user_agent, createdAt: s.created_at, lastUsedAt: s.last_used_at, expiresAt: s.expires_at })) });
    } catch (e) { next(e); }
  });

  // Two-factor authentication. Setup needs the password and returns a fresh secret (not yet active);
  // enable confirms it with a first code; disable needs password and a current code.
  r.post('/2fa/setup', validate(z.object({ password: z.string() })), async (req, res, next) => {
    try {
      const [user] = await db.query('SELECT password_hash, totp_enabled FROM users WHERE id = $1', [req.user.id]);
      if (!(await verifyPassword(req.body.password, user.password_hash))) throw new HttpError(401, 'invalid_credentials');
      if (user.totp_enabled) throw new HttpError(409, 'totp_already_enabled');
      const secret = newSecret();
      await db.query('UPDATE users SET totp_secret = $2, totp_last = 0 WHERE id = $1', [req.user.id, secret]);
      res.json({ secret, otpauth: otpauthURL(secret, req.user.email) });
    } catch (e) { next(e); }
  });
  r.post('/2fa/enable', validate(z.object({ code: z.string().trim().max(12) })), async (req, res, next) => {
    try {
      const [user] = await db.query('SELECT totp_secret, totp_enabled FROM users WHERE id = $1', [req.user.id]);
      if (!user.totp_secret || user.totp_enabled) throw new HttpError(409, 'totp_not_pending');
      const counter = verifyTotp(user.totp_secret, req.body.code);
      if (!counter) throw new HttpError(401, 'totp_invalid');
      await db.query('UPDATE users SET totp_enabled = true, totp_last = $2 WHERE id = $1', [req.user.id, counter]);
      // Enabling the second factor signs out every other device.
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [req.user.id, req.sessionId]);
      res.status(204).end();
    } catch (e) { next(e); }
  });
  r.post('/2fa/disable', validate(z.object({ password: z.string(), code: z.string().trim().max(12) })), async (req, res, next) => {
    try {
      const [user] = await db.query('SELECT password_hash, totp_secret, totp_enabled, totp_last FROM users WHERE id = $1', [req.user.id]);
      if (!(await verifyPassword(req.body.password, user.password_hash))) throw new HttpError(401, 'invalid_credentials');
      if (user.totp_enabled && !verifyTotp(user.totp_secret, req.body.code, { notBefore: Number(user.totp_last) })) throw new HttpError(401, 'totp_invalid');
      await db.query('UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_last = 0 WHERE id = $1', [req.user.id]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // End-to-end encryption material: salt, KDF parameters and the data key wrapped by the
  // password-derived key and by the recovery-code-derived key. Opaque to the server.
  const wrap = z.object({ iv: z.string().min(8).max(64), ct: z.string().min(8).max(512) });
  r.get('/keys', async (req, res, next) => {
    try {
      const [k] = await db.query('SELECT salt, kdf, pw_wrap, rc_wrap, updated_at FROM user_keys WHERE user_id = $1', [req.user.id]);
      if (!k) throw new HttpError(404, 'no_keys');
      res.json({ salt: k.salt, kdf: k.kdf, pwWrap: k.pw_wrap, rcWrap: k.rc_wrap, updatedAt: k.updated_at });
    } catch (e) { next(e); }
  });
  r.put('/keys', validate(z.object({ salt: z.string().min(16).max(128), kdf: z.object({ name: z.string().max(20), iter: z.number().int().min(100000).max(5000000), hash: z.string().max(20) }), pwWrap: wrap, rcWrap: wrap })), async (req, res, next) => {
    try {
      const { salt, kdf, pwWrap, rcWrap } = req.body;
      await db.query(
        `INSERT INTO user_keys (user_id, salt, kdf, pw_wrap, rc_wrap, updated_at) VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (user_id) DO UPDATE SET salt = EXCLUDED.salt, kdf = EXCLUDED.kdf, pw_wrap = EXCLUDED.pw_wrap, rc_wrap = EXCLUDED.rc_wrap, updated_at = now()`,
        [req.user.id, salt, JSON.stringify(kdf), JSON.stringify(pwWrap), JSON.stringify(rcWrap)],
      );
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // Sign out one device (any of the user's own sessions).
  r.delete('/sessions/:id', async (req, res, next) => {
    try {
      if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found');
      const rows = await db.query('DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, req.user.id]);
      if (!rows.length) throw new HttpError(404, 'not_found');
      res.status(204).end();
    } catch (e) { next(e); }
  });

  r.delete('/', validate(z.object({ password: z.string() })), async (req, res, next) => {
    try {
      const [user] = await db.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
      if (!(await verifyPassword(req.body.password, user.password_hash))) throw new HttpError(401, 'invalid_credentials');
      await db.query('DELETE FROM users WHERE id = $1', [req.user.id]); // sessions and state cascade
      res.status(204).end();
    } catch (e) { next(e); }
  });

  return r;
}
