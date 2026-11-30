// E-mail verification tokens and the rewards that wait for them.
import { newToken, hashToken } from './auth/tokens.js';
import { grantPro, REFERRED_DAYS, REFERRER_DAYS, REFERRALS_PER_REWARD } from './referrals.js';
import { appUrl } from './mailer.js';

export const TOKEN_HOURS = 48;
export const RESEND_SECONDS = 60;

/** Creates a verification token for the user and mails the link. Throws if the mail cannot be sent. */
export async function sendVerification(db, mailer, user) {
  const token = newToken();
  await db.query('DELETE FROM email_tokens WHERE user_id = $1 AND kind = $2', [user.id, 'verify']);
  await db.query('INSERT INTO email_tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, $4)',
    [hashToken(token), user.id, 'verify', new Date(Date.now() + TOKEN_HOURS * 36e5)]);
  const link = `${appUrl()}/app.html?verify=${token}#/today`;
  return mailer({ to: user.email, lang: user.lang, link });
}

/** Consumes a token. Returns the user id, or null when the token is unknown or expired. */
export async function consumeVerification(db, token) {
  const rows = await db.query('DELETE FROM email_tokens WHERE token_hash = $1 AND kind = $2 AND expires_at > now() RETURNING user_id', [hashToken(String(token)), 'verify']);
  return rows[0]?.user_id || null;
}

/** Marks the account verified and credits the referral that brought it, once. */
export async function markVerified(db, userId) {
  await db.query('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId]);
  const rows = await db.query('UPDATE referrals SET credited = true WHERE referred_id = $1 AND credited = false RETURNING referrer_id', [userId]);
  if (!rows.length) return;
  await grantPro(db, userId, REFERRED_DAYS);
  const referrerId = rows[0].referrer_id;
  const [{ n }] = await db.query('SELECT count(*)::int AS n FROM referrals WHERE referrer_id = $1 AND credited = true', [referrerId]);
  if (n % REFERRALS_PER_REWARD === 0) await grantPro(db, referrerId, REFERRER_DAYS);
}

/** Seconds before a new mail may be sent, 0 when allowed. */
export async function resendWait(db, userId) {
  const [row] = await db.query("SELECT extract(epoch FROM (now() - max(created_at)))::int AS age FROM email_tokens WHERE user_id = $1 AND kind = 'verify'", [userId]);
  if (row?.age === null || row?.age === undefined) return 0;
  return Math.max(0, RESEND_SECONDS - row.age);
}
