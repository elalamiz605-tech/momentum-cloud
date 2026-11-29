// Referral codes and Pro days. The client enforces Pro locally; the server is the source of truth
// for days earned through referrals (so a reset device keeps them).
import { randomInt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const REFERRED_DAYS = 7;
export const REFERRER_DAYS = 30;
export const REFERRALS_PER_REWARD = 5;

const makeCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Returns the user's code, creating one if the account predates referrals. */
export async function codeFor(db, userId) {
  const [u] = await db.query('SELECT ref_code FROM users WHERE id = $1', [userId]);
  if (u?.ref_code) return u.ref_code;
  for (let i = 0; i < 5; i++) {
    const code = makeCode();
    const rows = await db.query('UPDATE users SET ref_code = $2 WHERE id = $1 AND ref_code IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE ref_code = $2) RETURNING ref_code', [userId, code]);
    if (rows.length) return rows[0].ref_code;
  }
  const [again] = await db.query('SELECT ref_code FROM users WHERE id = $1', [userId]);
  return again?.ref_code || null;
}

/** Extends pro_until by `days` from max(now, current). */
export async function grantPro(db, userId, days) {
  await db.query('UPDATE users SET pro_until = GREATEST(COALESCE(pro_until, now()), now()) + ($2 || \' days\')::interval, updated_at = now() WHERE id = $1', [userId, String(days)]);
}

/** Links a new account to the owner of `code`. Returns true when linked. */
export async function applyReferral(db, newUserId, code) {
  const clean = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 6) return false;
  const [ref] = await db.query('SELECT id FROM users WHERE ref_code = $1', [clean]);
  if (!ref || ref.id === newUserId) return false;
  const ins = await db.query('INSERT INTO referrals (referrer_id, referred_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING referrer_id', [ref.id, newUserId]);
  if (!ins.length) return false;
  await grantPro(db, newUserId, REFERRED_DAYS);
  const [{ n }] = await db.query('SELECT count(*)::int AS n FROM referrals WHERE referrer_id = $1', [ref.id]);
  if (n % REFERRALS_PER_REWARD === 0) await grantPro(db, ref.id, REFERRER_DAYS);
  return true;
}

export async function summary(db, userId) {
  const code = await codeFor(db, userId);
  const [{ n }] = await db.query('SELECT count(*)::int AS n FROM referrals WHERE referrer_id = $1', [userId]);
  const [u] = await db.query('SELECT pro_until FROM users WHERE id = $1', [userId]);
  return { code, count: n, perReward: REFERRALS_PER_REWARD, rewardDays: REFERRER_DAYS, proUntil: u?.pro_until ? new Date(u.pro_until).toISOString() : null };
}
