// Entry point: connect, migrate, listen.
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { createApp } from './app.js';
import { config } from './config.js';
import { tick } from './push/index.js';
import { migrateFromUrl } from './migrate-from.js';

const db = await createDb();
const applied = await migrate(db);
if (applied.length) console.log(`Migrations applied: ${applied.join(', ')}`);

await migrateFromUrl(db, process.env.MIGRATE_FROM_URL); // one-time database move (see docs/BACKUP.md)

const app = createApp({ db });
// Reminders: one pass per minute (a 10-minute window covers the free tier's naps and the keep-alive cron).
setInterval(() => tick(db).catch((e) => console.error('push tick', e)), 60_000);

const server = app.listen(config.port, () => console.log(`Momentum Cloud listening on :${config.port} (${db.kind})`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(() => db.close().then(() => process.exit(0))); });
}
