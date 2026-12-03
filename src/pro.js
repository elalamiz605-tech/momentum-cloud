// Momentum Pro checked by the server. Paid Pro, referral days, the 7-day trial and activation codes all
// end up in users.pro_until; the features that run on the server (groups, AI coach) read it.
//   POST /me/pro/trial            -> 7 days, once per account
//   POST /me/pro/redeem {code}    -> 365 days (PRO-…) or 31 days (PROM-…), each code works once in total
import { createHash } from 'node:crypto';
import { HttpError } from './middleware/errors.js';
import { grantPro } from './referrals.js';

export const TRIAL_DAYS = 7;

// SHA-256 of the cleaned code (same list as the app, which keeps it for devices without an account).
export const CODES = {
  year: ['ff679e707ed8dcb032bc943bc9ad8e953fb1f26193db8941ce46c7437a1e941a', '66b1439b71afa78121123ce56eaf71137988e4025e2003b2c59fd3897a1dd5ff', 'e86fcba572143c0e37956a97a686383ba1aea3a15dcad8cba5a74a8edf1b9b70', '73c6bf9ed764ea7d02181e196e350e1aae3895171878c7a2530ddbb6ce5f529d', '1eb09c43764abc8cf4d5eefa519786142a542c0730ef8b1d0305ca941f93c95d', '5e2c393fe6010ae71749d272b66d1441fb6bb8c65e120e8a30760616c0625c5a', '6751a090251b519e25516ea24cda6a3829180fd6cee6aee7e90d174896b37128', '24eb3f2ca5f63411e448d39433ebd78ee723d21dbf72aee8a1a8e9432df5efd1', '903a51f3584c5ec010f75abf172c87deb82a15c24a15d062b4fbe29f41c52ea8', '094b3a61f355c7c29b45e4d8650e8dd5b70cbe1759d983a6f00a364b764f1b15'],
  month: ['2d1f57413decd9387c0b6c471e029d9cc4ac202ecac3ed0ae5c2b28c73fe19e4', 'fa88b523f9cd6b3567b70e4b9a5a653f2711d45ad990c4ce21dbf273086710b6', '065a526327db4b26a8480ab0be4c6102c8c10702149aa8aa2b596b722fe7d693', '647a48fca666ce9d3a609a7192428314219a517c9b34cdb7231f2553d19cff73', '284ecdac2fc01038738a0e32cc4615985d842df9dd2b8728b7c0bb82e8ffe77d', '370bb27242fb13ba0248f993dad0d5fc8951962de5cb0e2d8bad25e4dffe54e3', '934770dc93245f6ac2f84c416a28acd515708a4776bddb7a40e0cd6d685b3aba', '16dc361cdb299e67fea77c55938893590109f73454186ca6f6a76d50fe962fb4', '64d99e339b9b32d813769517650c521ff18cbd1867b5bc10240045ae640e7a29', '5527a9a621082e639d7ce3de3b6ddb038929d2f32152716d96a7c50a6c392ddb'],
};

export const codeHash = (code) => createHash('sha256').update(String(code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '')).digest('hex');
export const codeDays = (hash) => (CODES.year.includes(hash) ? 365 : CODES.month.includes(hash) ? 31 : 0);

export const isPro = (user) => !!user?.pro_until && new Date(user.pro_until).getTime() > Date.now();

/** Use after requireAuth: blocks the Pro features that run on the server. */
export const requirePro = (req, res, next) => (isPro(req.user) ? next() : next(new HttpError(403, 'pro_required')));

const proUntil = async (db, userId) => {
  const [u] = await db.query('SELECT pro_until FROM users WHERE id = $1', [userId]);
  return u?.pro_until ? new Date(u.pro_until).toISOString() : null;
};

export async function startTrial(db, userId) {
  const rows = await db.query('UPDATE users SET trial_used_at = now() WHERE id = $1 AND trial_used_at IS NULL RETURNING id', [userId]);
  if (!rows.length) throw new HttpError(409, 'trial_used');
  await grantPro(db, userId, TRIAL_DAYS);
  return { days: TRIAL_DAYS, proUntil: await proUntil(db, userId) };
}

export async function redeemCode(db, userId, code) {
  const hash = codeHash(code);
  const days = codeDays(hash);
  if (!days) throw new HttpError(400, 'bad_code');
  const rows = await db.query('INSERT INTO pro_codes_used (hash, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING hash', [hash, userId]);
  if (!rows.length) throw new HttpError(409, 'code_used');
  await grantPro(db, userId, days);
  return { days, proUntil: await proUntil(db, userId) };
}
