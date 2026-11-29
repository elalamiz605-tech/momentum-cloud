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

test('an end-to-end encrypted state is stored as is, and its digest drives buddies and reminders', async () => {
  const { auth } = await t.register('e2e@example.com');
  const today = new Date().toISOString().slice(0, 10);
  const enc = { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'opaque-ciphertext' };
  const meta = { updatedAt: '2026-11-28T10:00:00.000Z', lang: 'fr', dayStart: 0, recapTime: '21:00', today: { date: today, done: 1, total: 2, perfect: false, left: ['Lire'] }, plan: { [today]: { due: ['Lire', 'Marcher'], reminders: [{ name: 'Lire', time: '21:30' }] } }, bestStreak: 4 };
  let res = await t.api.put('/data').set(auth).send({ data: { enc, meta } });
  assert.equal(res.status, 200);
  res = await t.api.get('/data').set(auth);
  assert.deepEqual(res.body.data.enc, enc);
  assert.equal(res.body.data.meta.today.left[0], 'Lire');
  // the digest is validated strictly: unknown fields and oversized plans are refused
  assert.equal((await t.api.put('/data').set(auth).send({ data: { enc, meta: { ...meta, habits: [] } } })).status, 400);
  const big = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, '0')}`, { due: [], reminders: [] }]));
  assert.equal((await t.api.put('/data').set(auth).send({ data: { enc, meta: { ...meta, plan: big } } })).status, 400);
  // keys material round-trips and is opaque
  assert.equal((await t.api.get('/me/keys').set(auth)).status, 404);
  const keys = { salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { name: 'PBKDF2', iter: 600000, hash: 'SHA-256' }, pwWrap: { iv: 'AAAAAAAAAAAAAAAA', ct: 'd3JhcHBlZC1ieS1wYXNzd29yZA' }, rcWrap: { iv: 'BBBBBBBBBBBBBBBB', ct: 'd3JhcHBlZC1ieS1yZWNvdmVyeQ' } };
  assert.equal((await t.api.put('/me/keys').set(auth).send(keys)).status, 204);
  const got = await t.api.get('/me/keys').set(auth);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.pwWrap, keys.pwWrap);
  assert.equal((await t.api.put('/me/keys').set(auth).send({ ...keys, kdf: { ...keys.kdf, iter: 10 } })).status, 400);
});

test('an existing state is never overwritten without its version; a bad id is a 404', async () => {
  const { auth } = await t.register('atomic@example.com');
  assert.equal((await t.api.put('/data').set(auth).send({ data: state() })).body.version, 1);
  let res = await t.api.put('/data').set(auth).send({ data: state() }); // no baseVersion while a state exists
  assert.equal(res.status, 409); assert.equal(res.body.details.version, 1);
  res = await t.api.put('/data').set(auth).send({ data: state(), baseVersion: 0 });
  assert.equal(res.status, 409);
  res = await t.api.put('/data').set(auth).send({ data: state(), baseVersion: 1 });
  assert.equal(res.body.version, 2);
  // malformed habit fields are refused instead of poisoning reminders
  assert.equal((await t.api.put('/data').set(auth).send({ data: state({ habits: [{ id: 'x', reminders: 5 }] }), baseVersion: 2 })).status, 400);
  assert.equal((await t.api.delete('/buddies/not-a-uuid').set(auth)).status, 404);
  assert.equal((await t.api.delete('/me/sessions/not-a-uuid').set(auth)).status, 404);
});
