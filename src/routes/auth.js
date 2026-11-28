// POST /auth/register · POST /auth/login · POST /auth/logout · POST /auth/logout-all
import { Router } from 'express';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { newToken, hashToken } from '../auth/tokens.js';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { config } from '../config.js';

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'at least 8 characters').max(200),
  name: z.string().trim().max(30).optional().default(''),
  lang: z.enum(['en', 'fr', 'es']).optional().default('en'),
});

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, lang: u.lang, createdAt: u.created_at });

async function openSession(db, user, req) {
  const token = newToken();
  const expires = new Date(Date.now() + config.sessionDays * 864e5);
  await db.query('INSERT INTO sessions (user_id, token_hash, user_agent, expires_at) VALUES ($1, $2, $3, $4)',
    [user.id, hashToken(token), (req.get('user-agent') || '').slice(0, 200), expires]);
  return { token, expiresAt: expires.toISOString(), user: publicUser(user) };
}

export function authRoutes(db) {
  const r = Router();

  r.post('/register', validate(credentials), async (req, res, next) => {
    try {
      const { email, password, name, lang } = req.body;
      const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [email]);
      if (exists.length) throw new HttpError(409, 'email_taken');
      const [user] = await db.query(
        'INSERT INTO users (email, password_hash, name, lang) VALUES ($1, $2, $3, $4) RETURNING *',
        [email, await hashPassword(password), name, lang],
      );
      res.status(201).json(await openSession(db, user, req));
    } catch (e) { next(e); }
  });

  r.post('/login', validate(z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(200) })), async (req, res, next) => {
    try {
      const [user] = await db.query('SELECT * FROM users WHERE lower(email) = $1', [req.body.email]);
      // Same answer whether the email or the password is wrong: no account enumeration.
      if (!user || !(await verifyPassword(req.body.password, user.password_hash))) throw new HttpError(401, 'invalid_credentials');
      res.json(await openSession(db, user, req));
    } catch (e) { next(e); }
  });

  r.post('/logout', requireAuth(db), async (req, res, next) => {
    try {
      await db.query('DELETE FROM sessions WHERE id = $1', [req.sessionId]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  r.post('/logout-all', requireAuth(db), async (req, res, next) => {
    try {
      await db.query('DELETE FROM sessions WHERE user_id = $1', [req.user.id]);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  return r;
}
