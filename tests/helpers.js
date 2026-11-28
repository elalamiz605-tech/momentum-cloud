// A fresh in-memory PostgreSQL (PGlite) and app for each test file.
process.env.NODE_ENV = 'test';
import request from 'supertest';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';

export async function testApp() {
  const db = await createDb({ url: '', memory: true });
  await migrate(db);
  const app = createApp({ db });
  const api = request(app);
  const register = async (email = 'ziad@example.com', password = 'correct-horse-battery', extra = {}) => {
    const res = await api.post('/auth/register').send({ email, password, ...extra });
    return { res, token: res.body.token, auth: { Authorization: `Bearer ${res.body.token}` } };
  };
  return { db, app, api, register, close: () => db.close() };
}
