// Bearer token → req.user. Sessions expire; each use refreshes last_used_at.
import { hashToken } from '../auth/tokens.js';
import { HttpError } from './errors.js';

export function requireAuth(db) {
  return async (req, res, next) => {
    try {
      const header = req.get('authorization') || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) throw new HttpError(401, 'unauthorized');
      const rows = await db.query(
        `SELECT s.id AS session_id, u.id, u.email, u.name, u.lang, u.created_at, u.totp_enabled, u.email_verified_at, u.pro_until, u.ref_code
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)],
      );
      if (!rows.length) throw new HttpError(401, 'unauthorized');
      req.user = rows[0];
      req.sessionId = rows[0].session_id;
      db.query('UPDATE sessions SET last_used_at = now() WHERE id = $1', [req.sessionId]).catch(() => {});
      next();
    } catch (e) { next(e); }
  };
}

/** Use after requireAuth: blocks features that need a confirmed e-mail (groups, referral rewards). */
export const requireVerified = (req, res, next) => {
  if (req.user?.email_verified_at) return next();
  next(new HttpError(403, 'email_not_verified'));
};
