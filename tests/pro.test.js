import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { CODES, codeHash } from '../src/pro.js';

const t = await testApp();
after(() => t.close());

const days = (iso) => (new Date(iso).getTime() - Date.now()) / 864e5;

test('7-day trial: verified accounts only, once per account, unlocks server Pro', async () => {
  const u = await t.register('trial@example.com');
  assert.equal((await t.api.post('/me/pro/trial').set(u.auth)).status, 403, 'e-mail must be confirmed');
  await t.verify('trial@example.com');
  const r = await t.api.post('/me/pro/trial').set(u.auth);
  assert.equal(r.status, 200); assert.equal(r.body.days, 7);
  assert.ok(days(r.body.proUntil) > 6.9 && days(r.body.proUntil) < 7.1);
  const again = await t.api.post('/me/pro/trial').set(u.auth);
  assert.equal(again.status, 409); assert.equal(again.body.error, 'trial_used');
  assert.equal((await t.api.post('/groups').set(u.auth).send({ name: 'Essai' })).status, 201);
});

test('activation codes: unknown code refused, each code works once in total', async () => {
  CODES.month.push(codeHash('PROM-TEST-TEST-TEST'));
  const a = await t.register('code-a@example.com');
  const b = await t.register('code-b@example.com');
  const bad = await t.api.post('/me/pro/redeem').set(a.auth).send({ code: 'PRO-NOPE-NOPE-NOPE' });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'bad_code');
  const ok = await t.api.post('/me/pro/redeem').set(a.auth).send({ code: 'prom-test-test-test' });
  assert.equal(ok.status, 200); assert.equal(ok.body.days, 31);
  assert.ok(days(ok.body.proUntil) > 30.9);
  const used = await t.api.post('/me/pro/redeem').set(b.auth).send({ code: 'PROM-TEST-TEST-TEST' });
  assert.equal(used.status, 409); assert.equal(used.body.error, 'code_used');
});

test('expired Pro no longer opens the server features', async () => {
  const u = await t.register('old@example.com');
  await t.verify('old@example.com');
  await t.db.query(`UPDATE users SET pro_until = now() - interval '1 day' WHERE email = 'old@example.com'`);
  assert.equal((await t.api.post('/groups').set(u.auth).send({ name: 'Fini' })).status, 403);
});
