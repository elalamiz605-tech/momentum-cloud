// Progressive lockout per e-mail: 5 free attempts, then 1 min, 2, 4, 8… up to 24 h.
// Counted for both password logins and recovery-code resets; cleared on success.
import { HttpError } from '../middleware/errors.js';

const FREE = 5;
const BASE_MS = 60e3;
const MAX_MS = 24 * 3600e3;

export async function checkLock(db, email) {
  const [row] = await db.query('SELECT failures, locked_until FROM login_attempts WHERE email = $1', [email]);
  if (row && row.locked_until && new Date(row.locked_until) > new Date()) {
    const retryAfter = Math.ceil((new Date(row.locked_until) - Date.now()) / 1000);
    throw new HttpError(429, 'too_many_attempts', { retryAfter });
  }
}

export async function recordFailure(db, email) {
  const [row] = await db.query(
    `INSERT INTO login_attempts (email, failures, updated_at) VALUES ($1, 1, now())
     ON CONFLICT (email) DO UPDATE SET failures = login_attempts.failures + 1, updated_at = now()
     RETURNING failures`, [email]);
  const over = row.failures - FREE;
  if (over >= 0) {
    const ms = Math.min(MAX_MS, BASE_MS * 2 ** over);
    await db.query('UPDATE login_attempts SET locked_until = $2 WHERE email = $1', [email, new Date(Date.now() + ms)]);
  }
}

export const clearFailures = (db, email) => db.query('DELETE FROM login_attempts WHERE email = $1', [email]);

/** Housekeeping: forget attempts older than a day (called by the push tick). */
export const sweepAttempts = (db) => db.query("DELETE FROM login_attempts WHERE updated_at < now() - interval '1 day' AND (locked_until IS NULL OR locked_until < now())");
