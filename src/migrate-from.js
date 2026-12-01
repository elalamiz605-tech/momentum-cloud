// One-time move between databases: set MIGRATE_FROM_URL (the old database) next to DATABASE_URL (the new, empty one).
// On boot the data is copied if, and only if, the new database has no users yet. Remove the variable afterwards.
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { dumpDb, restoreDb } from './backup.js';

export async function copyFrom(db, source) {
  const [{ n }] = await db.query('SELECT count(*)::int AS n FROM users');
  if (n > 0) return { skipped: 'target already has users' };
  await migrate(source);
  return restoreDb(db, await dumpDb(source));
}

export async function migrateFromUrl(db, url, log = console.log) {
  if (!url) return null;
  const source = await createDb({ url });
  try {
    const res = await copyFrom(db, source);
    log(res.skipped ? `Database move: skipped (${res.skipped}). You can remove MIGRATE_FROM_URL.` : `Database move done: ${Object.entries(res).map(([k, v]) => `${k}=${v}`).join(' ')}. You can remove MIGRATE_FROM_URL.`);
    return res;
  } finally { await source.close(); }
}
