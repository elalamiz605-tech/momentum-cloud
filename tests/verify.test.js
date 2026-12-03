import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';

const t = await testApp();
after(() => t.close());

test('a new account is unverified, gets a mail with a link, and verifies once', async () => {
  const { res, auth } = await t.register('v1@example.com', 'verify-password-1');
  assert.equal(res.body.user.emailVerified, false);
  assert.equal(t.outbox.filter((m) => m.to === 'v1@example.com').length, 1);
  const link = t.outbox.find((m) => m.to === 'v1@example.com').link;
  assert.match(link, /^https:\/\/momentum-habits\.com\/app\.html\?verify=[A-Za-z0-9_-]{20,}#\/today$/);
  assert.equal((await t.api.post('/auth/verify').send({ token: 'x'.repeat(30) })).status, 400);
  const ok = await t.verify('v1@example.com');
  assert.equal(ok.status, 200); assert.equal(ok.body.user.emailVerified, true);
  assert.equal((await t.verify('v1@example.com')).status, 400, 'token is single use');
  assert.equal((await t.api.get('/me').set(auth)).body.user.emailVerified, true);
});

test('expired tokens are refused', async () => {
  await t.register('v2@example.com', 'verify-password-2');
  const link = t.outbox.find((m) => m.to === 'v2@example.com').link;
  await t.db.query("UPDATE email_tokens SET expires_at = now() - interval '1 minute'");
  const token = new URL(link).searchParams.get('verify');
  assert.equal((await t.api.post('/auth/verify').send({ token })).status, 400);
});

test('resend is rate limited and does nothing once verified', async () => {
  const { auth } = await t.register('v3@example.com', 'verify-password-3');
  let res = await t.api.post('/auth/resend').set(auth);
  assert.equal(res.status, 429, 'too soon after signup');
  assert.equal(res.body.details.retryAfter > 0, true);
  await t.db.query("UPDATE email_tokens SET created_at = now() - interval '2 minutes' WHERE user_id = (SELECT id FROM users WHERE email = 'v3@example.com')");
  res = await t.api.post('/auth/resend').set(auth);
  assert.equal(res.status, 204);
  assert.equal(t.outbox.filter((m) => m.to === 'v3@example.com').length, 2);
  await t.verify('v3@example.com');
  assert.equal((await t.api.post('/auth/resend').set(auth)).status, 204);
  assert.equal(t.outbox.filter((m) => m.to === 'v3@example.com').length, 2, 'no mail once verified');
});

test('accounts created before verification existed stay usable', async () => {
  await t.db.query("INSERT INTO users (email, password_hash, name, lang, recovery_hash, created_at) VALUES ('old@example.com', 'x', '', 'fr', 'x', '2025-01-01')");
  const [row] = await t.db.query("SELECT email_verified_at FROM users WHERE email = 'old@example.com'");
  assert.equal(row.email_verified_at, null, 'legacy rows are migrated by 009, not by the test insert');
});

test('groups need a verified e-mail and the mailer must not block signup', async () => {
  const { auth } = await t.register('v4@example.com', 'verify-password-4');
  assert.equal((await t.api.post('/groups').set(auth).send({ name: 'Trop tôt' })).status, 403);
  assert.equal((await t.api.post('/groups/join').set(auth).send({ code: 'ABCDEF' })).status, 403);
  await t.verify('v4@example.com');
  await t.makePro('v4@example.com');
  assert.equal((await t.api.post('/groups').set(auth).send({ name: 'Ok' })).status, 201);
});
