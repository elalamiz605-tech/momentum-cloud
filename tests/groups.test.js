import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';

const t = await testApp();
after(() => t.close());

test('create, join, push summaries, leaderboard, leave', async () => {
  const a = await t.register('ga@example.com', 'password-alice', { name: 'Alice' });
  const b = await t.register('gb@example.com', 'password-bobby', { name: 'Bob' });
  await t.verify('ga@example.com'); await t.verify('gb@example.com');
  const unverified = await t.register('gu@example.com', 'password-unver');
  assert.equal((await t.api.post('/groups').set(unverified.auth).send({ name: 'Nope' })).status, 403);
  const free = await t.api.post('/groups').set(a.auth).send({ name: 'Sans Pro' });
  assert.equal(free.status, 403); assert.equal(free.body.error, 'pro_required'); // creating a group needs Pro
  await t.makePro('ga@example.com'); // Bob stays free: joining with a code is free
  const c =await t.api.post('/groups').set(a.auth).send({ name: 'Les lève-tôt' });
  assert.equal(c.status, 201); assert.match(c.body.group.code, /^[A-Z2-9]{6}$/); assert.equal(c.body.group.owner, true);
  assert.equal((await t.api.post('/groups').set(a.auth).send({ name: '' })).status, 400);
  assert.equal((await t.api.post('/groups/join').set(b.auth).send({ code: 'ZZZZZZ' })).status, 404);
  const j = await t.api.post('/groups/join').set(b.auth).send({ code: c.body.group.code.toLowerCase() });
  assert.equal(j.status, 201); assert.equal(j.body.group.members.length, 2); assert.equal(j.body.group.owner, false);
  assert.equal((await t.api.post('/groups/join').set(b.auth).send({ code: c.body.group.code })).status, 201); // idempotent
  const id = c.body.group.id;
  assert.equal((await t.api.post(`/groups/${id}/summary`).set(b.auth).send({ rate: 0.9, streak: 12, done: 18, total: 20, perfect: 5 })).status, 204);
  assert.equal((await t.api.post(`/groups/${id}/summary`).set(a.auth).send({ rate: 1.5, streak: 1, done: 1, total: 1, perfect: 1 })).status, 400);
  const list = await t.api.get('/groups').set(a.auth);
  assert.equal(list.status, 200); assert.equal(list.body.groups.length, 1);
  const bob = list.body.groups[0].members.find((m) => m.name === 'Bob');
  assert.equal(bob.summary.rate, 0.9); assert.equal(bob.me, false);
  assert.equal(list.body.groups[0].members.find((m) => m.me).name, 'Alice');
  const other = await t.register('gc@example.com', 'password-carol');
  assert.equal((await t.api.post(`/groups/${id}/summary`).set(other.auth).send({ rate: 0.5, streak: 1, done: 1, total: 2, perfect: 0 })).status, 404);
  assert.equal((await t.api.delete(`/groups/${id}`).set(other.auth)).status, 404);
  assert.equal((await t.api.delete(`/groups/${id}`).set(a.auth)).status, 204);
  assert.equal((await t.api.get('/groups').set(a.auth)).body.groups.length, 0);
  assert.equal((await t.api.get('/groups').set(b.auth)).body.groups[0].members.length, 1);
  assert.equal((await t.api.delete(`/groups/${id}`).set(b.auth)).status, 204);
  assert.equal((await t.api.post('/groups/join').set(a.auth).send({ code: c.body.group.code })).status, 404); // group deleted when empty
});

test('limits: 5 groups per user', async () => {
  const u = await t.register('gl@example.com', 'password-limit');
  await t.verify('gl@example.com');
  await t.makePro('gl@example.com');
  for (let i = 0; i < 5; i++) assert.equal((await t.api.post('/groups').set(u.auth).send({ name: `G${i}` })).status, 201);
  assert.equal((await t.api.post('/groups').set(u.auth).send({ name: 'G6' })).status, 400);
});
