// A fresh in-memory PostgreSQL (PGlite) and app for each test file.
process.env.NODE_ENV = 'test';
import request from 'supertest';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';

export async function testApp({ fetchImpl: customFetch } = {}) {
  const db = await createDb({ url: '', memory: true });
  await migrate(db);
  const sent = [];
  const send = async (sub, payload) => { if (sub.endpoint.includes('gone')) { const e = new Error('gone'); e.statusCode = 410; throw e; } sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }); };
  const fetchImpl = customFetch || (async (url, opts) => ({ ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Bilan de test: ' + JSON.parse(opts.body).messages[0].content.slice(0, 20) }] }) }));
  const outbox = [];
  const mailer = async (msg) => { outbox.push(msg); return { sent: true }; };
  const app = createApp({ db, send, fetchImpl, mailer });
  const api = request(app);
  const register = async (email = 'ziad@example.com', password = 'correct-horse-battery', extra = {}) => {
    const res = await api.post('/auth/register').send({ email, password, ...extra });
    return { res, token: res.body.token, auth: { Authorization: `Bearer ${res.body.token}` } };
  };
  // Reads the newest verification token mailed to `email` and confirms the account.
  const verify = async (email) => {
    const mail = [...outbox].reverse().find((m) => m.to === email);
    if (!mail) throw new Error('no verification mail for ' + email);
    const token = new URL(mail.link).searchParams.get('verify');
    return api.post('/auth/verify').send({ token });
  };
  // Gives an account 30 days of Pro (as a payment would).
  const makePro = (email) => db.query(`UPDATE users SET pro_until = now() + interval '30 days' WHERE email = $1`, [email]);
  return { db, app, api, register, verify, makePro, sent, outbox, close: () => db.close() };
}
