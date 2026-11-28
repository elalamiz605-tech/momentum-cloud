// Database adapter: one `query(text, params)` function over either a real PostgreSQL
// (DATABASE_URL, production) or PGlite, an embedded PostgreSQL (development and tests).
import { config } from '../config.js';

export async function createDb({ url = config.databaseUrl, memory = false } = {}) {
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, ssl: url.includes('localhost') || url.includes('127.0.0.1') ? false : { rejectUnauthorized: false } });
    return {
      kind: 'postgres',
      query: async (text, params = []) => (await pool.query(text, params)).rows,
      exec: async (sql) => { await pool.query(sql); }, // several statements, no parameters (migrations)
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const db = memory ? new PGlite() : new PGlite(config.pgliteDir);
  await db.waitReady;
  return {
    kind: 'pglite',
    query: async (text, params = []) => (await db.query(text, params)).rows,
    exec: async (sql) => { await db.exec(sql); },
    close: () => db.close(),
  };
}
