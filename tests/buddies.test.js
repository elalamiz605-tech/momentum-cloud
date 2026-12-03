import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { localNow } from '../src/habits.js';

const t = await testApp();
after(() => t.close());

test('invite code links two accounts both ways and shows today', async () => {
  const a = await t.register('alice@example.com', 'password-alice', { name: 'Alice' });
  const b = await t.register('bob@example.com', 'password-bobby', { name: 'Bob' });
  const k = localNow('Europe/Madrid').key;
  await t.api.put('/data').set(a.auth).send({ data: { habits: [{ id: 'x', name: 'Run', schedule: { type: 'daily' }, log: { [k]: 1 }, createdAt: '2026-01-01' }], tasks: [], settings: {} } });
  const inv = await t.api.post('/buddies/invite').set(a.auth);
  assert.equal(inv.status, 201); assert.match(inv.body.code, /^[A-Z2-9]{6}$/);
  assert.equal((await t.api.post('/buddies/join').set(a.auth).send({ code: inv.body.code })).status, 400); // own code
  assert.equal((await t.api.post('/buddies/join').set(b.auth).send({ code: 'ZZZZZZ' })).status, 404);
  const join = await t.api.post('/buddies/join').set(b.auth).send({ code: inv.body.code.toLowerCase() });
  assert.equal(join.status, 201); assert.equal(join.body.buddy.name, 'Alice');
  const fromB = await t.api.get('/buddies?tz=Europe/Madrid').set(b.auth);
  assert.equal(fromB.body.buddies.length, 1);
  assert.deepEqual(fromB.body.buddies[0].today, { done: 1, total: 1, perfect: true });
  assert.equal(fromB.body.buddies[0].bestStreak, 1);
  const fromA = await t.api.get('/buddies').set(a.auth);
  assert.equal(fromA.body.buddies[0].name, 'Bob');
  assert.deepEqual(fromA.body.buddies[0].today, { done: 0, total: 0, perfect: false });
  assert.equal((await t.api.post('/buddies/join').set(b.auth).send({ code: inv.body.code })).status, 404); // single use
  assert.equal((await t.api.delete(`/buddies/${fromB.body.buddies[0].id}`).set(b.auth)).status, 204);
  assert.equal((await t.api.get('/buddies').set(a.auth)).body.buddies.length, 0);
});

test('coach status and review through the server', async () => {
  const { auth } = await t.register('coach@example.com');
  const st = await t.api.get('/coach/status');
  assert.equal(st.status, 200);
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const free = await t.api.post('/coach/review').set(auth).send({ summary: 'Semaine du 23 au 29 nov. Réussite : 80 %.', lang: 'fr' });
  assert.equal(free.status, 403); assert.equal(free.body.error, 'pro_required'); // the AI coach needs Pro
  await t.makePro('coach@example.com');
  const res =await t.api.post('/coach/review').set(auth).send({ summary: 'Semaine du 23 au 29 nov. Réussite : 80 %.', lang: 'fr', name: 'Ziad' });
  assert.equal(res.status, 200);
  assert.match(res.body.text, /^Bilan de test/);
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal((await t.api.post('/coach/review').set(auth).send({ summary: 'Semaine du 23 au 29 nov. Réussite : 80 %.' })).status, 503);
});

test('a buddy with an encrypted state shows the digest, not the data', async () => {
  const a = await t.register('enc-a@example.com', 'password-enc-a', { name: 'Ana' });
  const b = await t.register('enc-b@example.com', 'password-enc-b', { name: 'Ben' });
  const k = localNow('Europe/Madrid').key;
  await t.api.put('/data').set(a.auth).send({ data: { enc: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'x' }, meta: { updatedAt: '2026-11-28T10:00:00.000Z', today: { date: k, done: 2, total: 3, perfect: false, left: ['Nager'] }, plan: {}, bestStreak: 9 } } });
  const inv = await t.api.post('/buddies/invite').set(a.auth);
  await t.api.post('/buddies/join').set(b.auth).send({ code: inv.body.code });
  const fromB = await t.api.get('/buddies?tz=Europe/Madrid').set(b.auth);
  assert.deepEqual(fromB.body.buddies[0].today, { done: 2, total: 3, perfect: false });
  assert.equal(fromB.body.buddies[0].bestStreak, 9);
});
