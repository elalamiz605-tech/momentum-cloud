import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';

const t = await testApp();
after(() => t.close());

const state = (extra = {}) => ({ version: 2, habits: [{ id: 'h1', name: 'Read 20 pages', log: { '2026-11-27': 20 } }], tasks: [], profile: { badges: [] }, settings: { lang: 'fr', sync: { token: 'ghp_secret', gistId: 'x' }, ai: { key: 'sk-ant-secret' } }, updatedAt: '2026-11-27T10:00:00.000Z', ...extra });

test('data is empty until the first put, then round-trips', async () => {
  const { auth } = await t.register('data@example.com');
  assert.equal((await t.api.get('/data').set(auth)).status, 404);
  let res = await t.api.put('/data').set(auth).send({ data: state() });
  assert.equal(res.status, 200);
  assert.equal(res.body.version, 1);
  res = await t.api.get('/data').set(auth);
  assert.equal(res.status, 200);
  assert.equal(res.body.version, 1);
  assert.equal(res.body.data.habits[0].log['2026-11-27'], 20);
});

test('local secrets never reach the server copy', async () => {
  const { auth } = await t.register('secret@example.com');
  await t.api.put('/data').set(auth).send({ data: state() });
  const res = await t.api.get('/data').set(auth);
  assert.equal(res.body.data.settings.sync.token, '');
  assert.equal(res.body.data.settings.sync.gistId, 'x');
  assert.equal(res.body.data.settings.ai.key, '');
});

test('a stale baseVersion is refused with the current version', async () => {
  const { auth } = await t.register('conflict@example.com');
  await t.api.put('/data').set(auth).send({ data: state() });                  // v1
  await t.api.put('/data').set(auth).send({ data: state(), baseVersion: 1 });  // v2
  const res = await t.api.put('/data').set(auth).send({ data: state(), baseVersion: 1 });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'version_conflict');
  assert.equal(res.body.details.version, 2);
  const ok = await t.api.put('/data').set(auth).send({ data: state(), baseVersion: 2 });
  assert.equal(ok.body.version, 3);
});

test('each user only sees their own data', async () => {
  const a = await t.register('a@example.com');
  const b = await t.register('b@example.com');
  await t.api.put('/data').set(a.auth).send({ data: state() });
  assert.equal((await t.api.get('/data').set(b.auth)).status, 404);
});

test('malformed state and oversized payloads are rejected', async () => {
  const { auth } = await t.register('bad@example.com');
  assert.equal((await t.api.put('/data').set(auth).send({ data: { habits: 'nope' } })).status, 400);
  assert.equal((await t.api.put('/data').set(auth).send({ nothing: true })).status, 400);
  const huge = { data: state({ tasks: Array.from({ length: 40000 }, (_, i) => ({ id: String(i), title: 'x'.repeat(60) })) }) };
  assert.equal((await t.api.put('/data').set(auth).send(huge)).status, 413);
});

test('delete data empties the server copy only', async () => {
  const { auth } = await t.register('wipe@example.com');
  await t.api.put('/data').set(auth).send({ data: state() });
  assert.equal((await t.api.delete('/data').set(auth)).status, 204);
  assert.equal((await t.api.get('/data').set(auth)).status, 404);
  assert.equal((await t.api.get('/me').set(auth)).status, 200);
});
