// A fresh in-memory PostgreSQL (PGlite) and app for each test file.
process.env.NODE_ENV = 'test';
import request from 'supertest';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';

export async function testApp() {
  const db = await createDb({ url: '', memory: true });
  await migrate(db);
  const sent = [];
  const send = async (sub, payload) => { if (sub.endpoint.includes('gone')) { const e = new Error('gone'); e.statusCode = 410; throw e; } sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }); };
  const fetchImpl = async (url, opts) => ({ ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Bilan de test: ' + JSON.parse(opts.body).messages[0].content.slice(0, 20) }] }) });
  const app = createApp({ db, send, fetchImpl });
  const api = request(app);
  const register = async (email = 'ziad@example.com', password = 'correct-horse-battery', extra = {}) => {
    const res = await api.post('/auth/register').send({ email, password, ...extra });
    return { res, token: res.body.token, auth: { Authorization: `Bearer ${res.body.token}` } };
  };
  return { db, app, api, register, sent, close: () => db.close() };
}
