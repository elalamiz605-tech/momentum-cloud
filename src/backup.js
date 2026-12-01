// Encrypted logical backup and restore of the whole database, independent of the host.
// Format "MBK1": magic(4) | salt(16) | iv(12) | auth tag(16) | AES-256-GCM(gzip(JSON)).
// The key comes from a passphrase (scrypt), so a leaked file is unreadable without it.
import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const MAGIC = Buffer.from('MBK1');
const SKIP = new Set(['schema_migrations']);
const JSON_TYPES = new Set(['json', 'jsonb']);

const key = (passphrase, salt) => scryptSync(String(passphrase), salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });

export function encrypt(buf, passphrase) {
  if (!passphrase || String(passphrase).length < 12) throw new Error('backup passphrase must be at least 12 characters');
  const salt = randomBytes(16), iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(passphrase, salt), iv);
  const ct = Buffer.concat([c.update(gzipSync(buf)), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), ct]);
}

export function decrypt(file, passphrase) {
  if (file.length < 48 || !file.subarray(0, 4).equals(MAGIC)) throw new Error('not a Momentum backup file');
  const salt = file.subarray(4, 20), iv = file.subarray(20, 32), tag = file.subarray(32, 48), ct = file.subarray(48);
  const d = createDecipheriv('aes-256-gcm', key(passphrase, salt), iv);
  d.setAuthTag(tag);
  try { return gunzipSync(Buffer.concat([d.update(ct), d.final()])); } catch (_) { throw new Error('wrong passphrase or damaged backup'); }
}

async function tableInfo(db) {
  const tables = (await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"))
    .map((r) => r.table_name).filter((n) => !SKIP.has(n));
  const info = {};
  for (const name of tables) {
    info[name] = (await db.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [name]))
      .map((c) => ({ name: c.column_name, type: c.data_type }));
  }
  const fks = await db.query("SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent FROM pg_constraint WHERE contype = 'f'");
  const clean = (s) => String(s).replace(/^public\./, '').replace(/"/g, '');
  // Parents before children, so foreign keys are satisfied during restore.
  const deps = Object.fromEntries(tables.map((n) => [n, new Set()]));
  for (const f of fks) { const c = clean(f.child), p = clean(f.parent); if (deps[c] && deps[p] && c !== p) deps[c].add(p); }
  const order = [];
  const seen = new Set();
  const visit = (n) => { if (seen.has(n)) return; seen.add(n); deps[n].forEach(visit); order.push(n); };
  tables.forEach(visit);
  return { info, order };
}

export async function dumpDb(db) {
  const { info, order } = await tableInfo(db);
  const applied = (await db.query('SELECT name FROM schema_migrations ORDER BY name')).map((r) => r.name);
  const tables = {};
  for (const name of order) tables[name] = { columns: info[name], rows: await db.query(`SELECT * FROM "${name}"`) };
  return { format: 1, createdAt: new Date().toISOString(), migrations: applied, order, tables };
}

/** Restores into a database whose schema is already migrated and which holds no users yet. */
export async function restoreDb(db, dump) {
  if (dump.format !== 1) throw new Error('unsupported backup format');
  const [{ n }] = await db.query('SELECT count(*)::int AS n FROM users');
  if (n > 0) throw new Error('the target database already has users: restore into an empty database');
  const counts = {};
  for (const name of dump.order) {
    const t = dump.tables[name];
    if (!t) continue;
    const cols = t.columns.map((c) => c.name);
    const types = Object.fromEntries(t.columns.map((c) => [c.name, c.type]));
    if (name === 'app_settings') await db.query('DELETE FROM app_settings'); // the server may have generated fresh keys at startup
    for (const row of t.rows) {
      const values = cols.map((c) => (row[c] !== null && row[c] !== undefined && JSON_TYPES.has(types[c]) ? JSON.stringify(row[c]) : row[c]));
      await db.query(`INSERT INTO "${name}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, values);
    }
    counts[name] = t.rows.length;
  }
  return counts;
}

export const toFile = async (db, passphrase) => encrypt(Buffer.from(JSON.stringify(await dumpDb(db))), passphrase);
export const fromFile = async (db, file, passphrase) => restoreDb(db, JSON.parse(decrypt(file, passphrase).toString('utf8')));
