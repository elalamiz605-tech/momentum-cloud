// POST /auth/register · POST /auth/login · POST /auth/logout · POST /auth/logout-all
import { Router } from 'express';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { newToken, hashToken } from '../auth/tokens.js';
import { newRecoveryCode, hashRecoveryCode } from '../auth/recovery.js';
import { checkLock, recordFailure, clearFailures } from '../auth/lockout.js';
import { verifyTotp } from '../auth/totp.js';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { mailer as defaultMailer } from '../mailer.js';
import { HttpError } from '../middleware/errors.js';
import { config } from '../config.js';
import { codeFor, applyReferral } from '../referrals.js';
import { sendVerification, consumeVerification, markVerified, resendWait } from '../verify.js';

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'at least 8 characters').max(200),
  name: z.string().trim().max(30).optional().default(''),
  lang: z.enum(['en', 'fr', 'es', 'ar']).optional().default('en'),
  ref: z.string().trim().max(12).optional(),
});

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, lang: u.lang, createdAt: u.created_at, totp: !!u.totp_enabled, emailVerified: !!u.email_verified_at, proUntil: u.pro_until ? new Date(u.pro_until).toISOString() : null, refCode: u.ref_code || null });

async function openSession(db, user, req) {
  const token = newToken();
  const expires = new Date(Date.now() + config.sessionDays * 864e5);
  await db.query('INSERT INTO sessions (user_id, token_hash, user_agent, expires_at) VALUES ($1, $2, $3, $4)',
    [user.id, hashToken(token), (req.get('user-agent') || '').slice(0, 200), expires]);
  return { token, expiresAt: expires.toISOString(), user: publicUser(user) };
}

export function authRoutes(db, { mailer = defaultMailer } = {}) {
  const r = Router();

  // Mail never blocks signup: a failed send is logged and the user can ask again.
  const mailQuietly = (user) => sendVerification(db, mailer, user).catch((e) => console.error('verification mail failed:', e.message));

  r.post('/register', validate(credentials), async (req, res, next) => {
    try {
      const { email, password, name, lang, ref } = req.body;
      const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [email]);
      if (exists.length) throw new HttpError(409, 'email_taken');
      const recoveryCode = newRecoveryCode();
      let [user] = await db.query(
        'INSERT INTO users (email, password_hash, name, lang, recovery_hash) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [email, await hashPassword(password), name, lang, hashRecoveryCode(recoveryCode)],
      );
      await codeFor(db, user.id);
      const referred = ref ? await applyReferral(db, user.id, ref) : false;
      [user] = await db.query('SELECT * FROM users WHERE id = $1', [user.id]);
      await mailQuietly(user);
      // The recovery code is returned exactly once: the server only keeps its hash.
      res.status(201).json({ ...(await openSession(db, user, req)), recoveryCode, referred });
    } catch (e) { next(e); }
  });

  r.post('/login', validate(z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(200), code: z.string().trim().max(12).optional() })), async (req, res, next) => {
    try {
      await checkLock(db, req.body.email);
      const [user] = await db.query('SELECT * FROM users WHERE lower(email) = $1', [req.body.email]);
      // Same answer whether the email or the password is wrong: no account enumeration.
      if (!user || !(await verifyPassword(req.body.password, user.password_hash))) {
        await recordFailure(db, req.body.email);
        throw new HttpError(401, 'invalid_credentials');
      }
      if (user.totp_enabled) {
        // Second factor: the password alone opens nothing. A code is accepted once (no replay).
        if (!req.body.code) throw new HttpError(401, 'totp_required');
        const counter = verifyTotp(user.totp_secret, req.body.code, { notBefore: Number(user.totp_last) });
        if (!counter) { await recordFailure(db, req.body.email); throw new HttpError(401, 'totp_invalid'); }
        await db.query('UPDATE users SET totp_last = $2 WHERE id = $1', [user.id, counter]);
      }
      await clearFailures(db, req.body.email);
      res.json(await openSession(db, user, req));
    } catch (e) { next(e); }
  });

  // The link in the e-mail opens the app with ?verify=TOKEN; the app posts it here.
  r.post('/verify', validate(z.object({ token: z.string().min(20).max(120) })), async (req, res, next) => {
    try {
      const userId = await consumeVerification(db, req.body.token);
      if (!userId) throw new HttpError(400, 'invalid_token');
      await markVerified(db, userId);
      const [user] = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
      res.json({ user: publicUser(user) });
    } catch (e) { next(e); }
  });

  r.post('/resend', requireAuth(db), async (req, res, next) => {
    try {
      if (req.user.email_verified_at) return res.status(204).end();
      const wait = await resendWait(db, req.user.id);
      if (wait > 0) throw new HttpError(429, 'resend_wait', { retryAfter: wait });
      try { await sendVerification(db, mailer, req.user); } catch (e) { console.error('verification mail failed:', e.message); throw new HttpError(503, 'mail_unavailable'); }
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // Forgotten password: e-mail + recovery code → new password, every session revoked, new code issued.
  r.post('/reset', validate(z.object({ email: z.string().trim().toLowerCase().max(254), code: z.string().trim().min(16).max(24), password: z.string().min(8, 'at least 8 characters').max(200) })), async (req, res, next) => {
    try {
      await checkLock(db, req.body.email);
      const [user] = await db.query('SELECT * FROM users WHERE lower(email) = $1', [req.body.email]);
      if (!user || !user.recovery_hash || user.recovery_hash !== hashRecoveryCode(req.body.code)) {
        await recordFailure(db, req.body.email);
        throw new HttpError(401, 'invalid_recovery');
      }
      await clearFailures(db, req.body.email);
      const recoveryCode = newRecoveryCode();
      await db.query('UPDATE users SET password_hash = $2, recovery_hash = $3, updated_at = now() WHERE id = $1',
        [user.id, await hashPassword(req.body.password), hashRecoveryCode(recoveryCode)]);
      await db.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      res.json({ ...(await openSession(db, user, req)), recoveryCode });
    } catch (e) { next(e); }
  });

  // Signed in: issue a fresh recovery code (the previous one stops working). With end-to-end
  // encryption the client generates the code itself and sends it with the data key re-wrapped by
  // it, so hash and envelope change together: a failure leaves the old code and envelope intact.
  const wrap = z.object({ iv: z.string().min(8).max(64), ct: z.string().min(8).max(512) });
  r.post('/recovery', requireAuth(db), validate(z.object({ code: z.string().regex(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/).optional(), rcWrap: wrap.optional() })), async (req, res, next) => {
    try {
      const recoveryCode = req.body.code || newRecoveryCode();
      if (req.body.rcWrap) {
        const rows = await db.query('UPDATE user_keys SET rc_wrap = $2, updated_at = now() WHERE user_id = $1 RETURNING user_id', [req.user.id, JSON.stringify(req.body.rcWrap)]);
        if (!rows.length) throw new HttpError(409, 'no_keys');
      }
      await db.query('UPDATE users SET recovery_hash = $2, updated_at = now() WHERE id = $1', [req.user.id, hashRecoveryCode(recoveryCode)]);
      res.json({ recoveryCode });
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
