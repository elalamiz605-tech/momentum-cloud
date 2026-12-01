import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';

const t = await testApp();
after(() => t.close());

test('anonymous error reports are stored without any identity and summarised for the owner', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await t.api.post('/errors').send({ message: 'x is not a function', source: 'views.js:10', route: 'today', version: 'v49', agent: 'Mozilla' })).status, 204);
  assert.equal((await t.api.post('/errors').send({ message: 'other failure', route: 'settings' })).status, 204);
  const cols = (await t.db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'client_errors'")).map((c) => c.column_name);
  assert.deepEqual(cols.sort(), ['agent', 'at', 'id', 'message', 'route', 'source', 'stack', 'version'], 'no user id, e-mail or address column');
  process.env.ADMIN_TOKEN = 'admin-token-for-tests';
  assert.equal((await t.api.get('/errors/summary')).status, 404, 'hidden without the token');
  assert.equal((await t.api.get('/errors/summary').set('Authorization', 'Bearer wrong')).status, 404);
  const ok = await t.api.get('/errors/summary').set('Authorization', 'Bearer admin-token-for-tests');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.errors[0].message, 'x is not a function'); assert.equal(ok.body.errors[0].n, 3);
  delete process.env.ADMIN_TOKEN;
  assert.equal((await t.api.get('/errors/summary').set('Authorization', 'Bearer ')).status, 404, 'closed when no token is configured');
});

test('invalid reports are refused', async () => {
  assert.equal((await t.api.post('/errors').send({})).status, 400);
  assert.equal((await t.api.post('/errors').send({ message: 'x'.repeat(301) })).status, 400);
  assert.equal((await t.api.post('/errors').send({ message: 'ok', stack: 'x'.repeat(1501) })).status, 400);
});

test('old reports are pruned', async () => {
  await t.db.query("INSERT INTO client_errors (message, at) VALUES ('ancient', now() - interval '40 days')");
  await t.api.post('/errors').send({ message: 'fresh' });
  const rows = await t.db.query("SELECT message FROM client_errors WHERE message = 'ancient'");
  assert.equal(rows.length, 0);
});
