// Usage: BACKUP_PASSPHRASE=... DATABASE_URL=... node scripts/backup.js [output-file]
// Writes an encrypted backup (default: momentum-YYYY-MM-DD.mbk). Prints row counts, never data.
import { writeFile } from 'node:fs/promises';
import { createDb } from '../src/db/index.js';
import { dumpDb, encrypt } from '../src/backup.js';

const out = process.argv[2] || `momentum-${new Date().toISOString().slice(0, 10)}.mbk`;
const db = await createDb();
try {
  const dump = await dumpDb(db);
  await writeFile(out, encrypt(Buffer.from(JSON.stringify(dump)), process.env.BACKUP_PASSPHRASE));
  const counts = Object.entries(dump.tables).map(([n, t]) => `${n}=${t.rows.length}`).join(' ');
  console.log(`Backup written to ${out} (${counts})`);
} finally { await db.close(); }
