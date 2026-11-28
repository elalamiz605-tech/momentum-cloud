// Entry point: connect, migrate, listen.
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { createApp } from './app.js';
import { config } from './config.js';

const db = await createDb();
const applied = await migrate(db);
if (applied.length) console.log(`Migrations applied: ${applied.join(', ')}`);

const app = createApp({ db });
const server = app.listen(config.port, () => console.log(`Momentum Cloud listening on :${config.port} (${db.kind})`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(() => db.close().then(() => process.exit(0))); });
}
