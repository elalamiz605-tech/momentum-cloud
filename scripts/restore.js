// Usage: BACKUP_PASSPHRASE=... DATABASE_URL=<new, empty database> node scripts/restore.js backup.mbk
// Creates the schema (migrations), then loads the backup. Refuses a database that already has users.
import { readFile } from 'node:fs/promises';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { fromFile } from '../src/backup.js';

const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/restore.js <backup.mbk>'); process.exit(1); }
const db = await createDb();
try {
  await migrate(db);
  const counts = await fromFile(db, await readFile(file), process.env.BACKUP_PASSPHRASE);
  console.log('Restored:', Object.entries(counts).map(([n, c]) => `${n}=${c}`).join(' '));
} finally { await db.close(); }
