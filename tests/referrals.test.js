import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';

const t = await testApp();
after(() => t.close());

test('every account gets a code; 5 referred friends earn 30 days of Pro, each friend gets 7', async () => {
  const a = await t.register('ref-owner@example.com', 'owner-password-1');
  assert.match(a.res.body.user.refCode, /^[A-Z2-9]{6}$/);
  const code = a.res.body.user.refCode;
  assert.equal((await t.api.get('/me/referral').set(a.auth)).body.count, 0);
  for (let i = 1; i <= 5; i++) {
    const f = await t.api.post('/auth/register').send({ email: `friend${i}@example.com`, password: 'friend-password-1', ref: code.toLowerCase() });
    assert.equal(f.status, 201); assert.equal(f.body.referred, true);
    assert.equal(f.body.user.proUntil, null, 'no reward before the e-mail is confirmed');
    assert.equal((await t.api.get('/me/referral').set(a.auth)).body.count, i - 1, 'pending friends do not count');
    const v = await t.verify(`friend${i}@example.com`);
    assert.equal(v.status, 200); assert.equal(v.body.user.emailVerified, true);
    const until = new Date(v.body.user.proUntil).getTime();
    assert.ok(until > Date.now() + 6 * 864e5 && until < Date.now() + 8 * 864e5, 'friend has 7 days');
    const sum = (await t.api.get('/me/referral').set(a.auth)).body;
    assert.equal(sum.count, i);
    if (i < 5) assert.equal(sum.proUntil, null); else assert.ok(new Date(sum.proUntil).getTime() > Date.now() + 29 * 864e5, 'owner has 30 days after 5 friends');
  }
  // unknown code: account still created, not referred
  const u = await t.api.post('/auth/register').send({ email: 'nobody@example.com', password: 'nobody-password-1', ref: 'ZZZZZZ' });
  assert.equal(u.status, 201); assert.equal(u.body.referred, false);
  // a verification token works once and cannot be reused
  await t.verify('nobody@example.com');
  assert.equal((await t.verify('nobody@example.com')).status, 400);
  // legacy account without a code gets one on first read
  await t.db.query("UPDATE users SET ref_code = NULL WHERE email = 'nobody@example.com'");
  const legacy = await t.api.get('/me/referral').set({ Authorization: `Bearer ${u.body.token}` });
  assert.match(legacy.body.code, /^[A-Z2-9]{6}$/);
});
