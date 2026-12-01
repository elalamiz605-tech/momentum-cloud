import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { copyFrom } from '../src/migrate-from.js';

const old = await testApp();
after(() => old.close());

test('moving to a new database copies accounts once, and never overwrites a used database', async () => {
  const { auth } = await old.register('mv@example.com', 'move-password-1');
  await old.api.put('/data').set(auth).send({ data: { habits: [{ id: 'h1', name: 'Run' }] }, updatedAt: Date.now() });
  const fresh = await createDb({ url: '', memory: true });
  await migrate(fresh);
  const counts = await copyFrom(fresh, old.db);
  assert.equal(counts.users, 1);
  const login = await old.api.post('/auth/login').send({ email: 'mv@example.com', password: 'move-password-1' });
  assert.equal(login.status, 200);
  const [{ n }] = await fresh.query("SELECT count(*)::int AS n FROM users WHERE email = 'mv@example.com'");
  assert.equal(n, 1);
  // Second boot: the new database already has users, so nothing is touched.
  assert.deepEqual(await copyFrom(fresh, old.db), { skipped: 'target already has users' });
  await fresh.close();
});
