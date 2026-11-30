import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { totpAt, counterNow, verifyTotp, base32Decode, base32Encode } from '../src/auth/totp.js';

const t = await testApp();
after(() => t.close());

test('health reports the database', async () => {
  const res = await t.api.get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test('register returns a token and the user, without the password hash', async () => {
  const { res } = await t.register('new@example.com', 'a-strong-password', { name: 'Ziad', lang: 'fr' });
  assert.equal(res.status, 201);
  assert.ok(res.body.token.length > 30);
  assert.deepEqual(Object.keys(res.body.user).sort(), ['createdAt', 'email', 'emailVerified', 'id', 'lang', 'name', 'proUntil', 'refCode', 'totp']);
  assert.match(res.body.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  assert.equal(res.body.user.name, 'Ziad');
});

test('register rejects a weak password and a bad email', async () => {
  let res = await t.api.post('/auth/register').send({ email: 'x@example.com', password: 'short' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'validation_error');
  res = await t.api.post('/auth/register').send({ email: 'not-an-email', password: 'long-enough-pw' });
  assert.equal(res.status, 400);
});

test('register refuses an email already taken, whatever the case', async () => {
  await t.register('dup@example.com');
  const res = await t.api.post('/auth/register').send({ email: 'DUP@Example.com', password: 'another-password' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'email_taken');
});

test('login works with the right password and fails with the wrong one, same message either way', async () => {
  await t.register('login@example.com', 'my-password-123');
  let res = await t.api.post('/auth/login').send({ email: 'Login@example.com', password: 'my-password-123' });
  assert.equal(res.status, 200);
  assert.ok(res.body.token);
  res = await t.api.post('/auth/login').send({ email: 'login@example.com', password: 'wrong-password' });
  assert.equal(res.status, 401);
  const res2 = await t.api.post('/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password' });
  assert.equal(res2.status, 401);
  assert.equal(res.body.error, res2.body.error);
});

test('me requires a valid token; logout revokes it', async () => {
  const { auth } = await t.register('me@example.com');
  assert.equal((await t.api.get('/me')).status, 401);
  assert.equal((await t.api.get('/me').set('Authorization', 'Bearer nope')).status, 401);
  let res = await t.api.get('/me').set(auth);
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, 'me@example.com');
  assert.equal((await t.api.post('/auth/logout').set(auth)).status, 204);
  assert.equal((await t.api.get('/me').set(auth)).status, 401);
});

test('patch me updates name and language; sessions are listed', async () => {
  const { auth } = await t.register('patch@example.com');
  const res = await t.api.patch('/me').set(auth).send({ name: 'Z', lang: 'es' });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.name, 'Z');
  assert.equal(res.body.user.lang, 'es');
  const s = await t.api.get('/me/sessions').set(auth);
  assert.equal(s.body.sessions.length, 1);
  assert.equal(s.body.sessions[0].current, true);
});

test('changing the password signs out other devices', async () => {
  const { auth } = await t.register('pw@example.com', 'first-password');
  const other = await t.api.post('/auth/login').send({ email: 'pw@example.com', password: 'first-password' });
  const otherAuth = { Authorization: `Bearer ${other.body.token}` };
  assert.equal((await t.api.post('/me/password').set(auth).send({ current: 'wrong', next: 'second-password' })).status, 401);
  assert.equal((await t.api.post('/me/password').set(auth).send({ current: 'first-password', next: 'second-password' })).status, 204);
  assert.equal((await t.api.get('/me').set(otherAuth)).status, 401);
  assert.equal((await t.api.get('/me').set(auth)).status, 200);
  assert.equal((await t.api.post('/auth/login').send({ email: 'pw@example.com', password: 'second-password' })).status, 200);
});

test('deleting the account needs the password and removes everything', async () => {
  const { auth } = await t.register('del@example.com', 'delete-me-please');
  await t.api.put('/data').set(auth).send({ data: { habits: [], tasks: [] } });
  assert.equal((await t.api.delete('/me').set(auth).send({ password: 'nope' })).status, 401);
  assert.equal((await t.api.delete('/me').set(auth).send({ password: 'delete-me-please' })).status, 204);
  assert.equal((await t.api.get('/me').set(auth)).status, 401);
  assert.equal((await t.db.query('SELECT 1 FROM states')).length, 0);
  assert.equal((await t.api.post('/auth/login').send({ email: 'del@example.com', password: 'delete-me-please' })).status, 401);
});

test('a forgotten password is reset with the recovery code; the code is single use and old sessions die', async () => {
  const { res, auth } = await t.register('forgot@example.com', 'old-password-123');
  const code = res.body.recoveryCode;
  // wrong code → refused, same error for an unknown e-mail
  let r = await t.api.post('/auth/reset').send({ email: 'forgot@example.com', code: 'AAAA-AAAA-AAAA-AAAA', password: 'new-password-456' });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'invalid_recovery');
  const r0 = await t.api.post('/auth/reset').send({ email: 'nobody@example.com', code, password: 'new-password-456' });
  assert.equal(r0.status, 401);
  assert.equal(r0.body.error, r.body.error);
  // right code, lower case and without dashes → accepted
  r = await t.api.post('/auth/reset').send({ email: 'Forgot@example.com', code: code.toLowerCase().replaceAll('-', ''), password: 'new-password-456' });
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.notEqual(r.body.recoveryCode, code);
  // the old session is gone, the new password works, the old one does not, the old code is dead
  assert.equal((await t.api.get('/me').set(auth)).status, 401);
  assert.equal((await t.api.post('/auth/login').send({ email: 'forgot@example.com', password: 'new-password-456' })).status, 200);
  assert.equal((await t.api.post('/auth/login').send({ email: 'forgot@example.com', password: 'old-password-123' })).status, 401);
  assert.equal((await t.api.post('/auth/reset').send({ email: 'forgot@example.com', code, password: 'another-password-789' })).status, 401);
});

test('a signed-in user can get a fresh recovery code, which replaces the old one', async () => {
  const { res, auth } = await t.register('fresh@example.com', 'my-password-123');
  const old = res.body.recoveryCode;
  const r = await t.api.post('/auth/recovery').set(auth);
  assert.equal(r.status, 200);
  assert.match(r.body.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  assert.equal((await t.api.post('/auth/reset').send({ email: 'fresh@example.com', code: old, password: 'new-password-456' })).status, 401);
  assert.equal((await t.api.post('/auth/reset').send({ email: 'fresh@example.com', code: r.body.recoveryCode, password: 'new-password-456' })).status, 200);
  assert.equal((await t.api.post('/auth/recovery')).status, 401);
});

test('five wrong passwords lock the account for a minute, with the same answer for unknown e-mails', async () => {
  await t.register('lock@example.com', 'right-password-1');
  for (let i = 0; i < 5; i++) assert.equal((await t.api.post('/auth/login').send({ email: 'lock@example.com', password: 'wrong-password' })).status, 401);
  let r = await t.api.post('/auth/login').send({ email: 'lock@example.com', password: 'right-password-1' });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'too_many_attempts');
  assert.ok(r.body.details.retryAfter > 0 && r.body.details.retryAfter <= 60);
  // the recovery route is covered by the same lock
  assert.equal((await t.api.post('/auth/reset').send({ email: 'lock@example.com', code: 'AAAA-AAAA-AAAA-AAAA', password: 'new-password-123' })).status, 429);
  // an unknown e-mail behaves the same way
  for (let i = 0; i < 5; i++) await t.api.post('/auth/login').send({ email: 'ghost@example.com', password: 'wrong-password' });
  assert.equal((await t.api.post('/auth/login').send({ email: 'ghost@example.com', password: 'wrong-password' })).status, 429);
  // lifting the lock (as time would) lets the right password in and clears the counter
  await t.db.query("UPDATE login_attempts SET locked_until = now() - interval '1 second' WHERE email = 'lock@example.com'");
  r = await t.api.post('/auth/login').send({ email: 'lock@example.com', password: 'right-password-1' });
  assert.equal(r.status, 200);
  assert.equal((await t.db.query("SELECT 1 FROM login_attempts WHERE email = 'lock@example.com'")).length, 0);
});

test('a session can be revoked individually; another user cannot revoke it', async () => {
  const { auth } = await t.register('dev@example.com', 'my-password-123');
  const other = await t.api.post('/auth/login').send({ email: 'dev@example.com', password: 'my-password-123' });
  const otherAuth = { Authorization: `Bearer ${other.body.token}` };
  const list = (await t.api.get('/me/sessions').set(auth)).body.sessions;
  assert.equal(list.length, 2);
  const target = list.find((s) => !s.current);
  const stranger = await t.register('stranger@example.com');
  assert.equal((await t.api.delete(`/me/sessions/${target.id}`).set(stranger.auth)).status, 404);
  assert.equal((await t.api.delete(`/me/sessions/${target.id}`).set(auth)).status, 204);
  assert.equal((await t.api.get('/me').set(otherAuth)).status, 401);
  assert.equal((await t.api.get('/me').set(auth)).status, 200);
});

test('totp: reference vector, base32 round trip, replay refused', () => {
  // RFC 6238 test vector (SHA1, secret "12345678901234567890") at t = 59 s → counter 1 → 287082
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totpAt(secret, 1), '287082');
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  const now = Date.now();
  const code = totpAt(secret, counterNow(now));
  const c = verifyTotp(secret, code, { at: now });
  assert.ok(c > 0);
  assert.equal(verifyTotp(secret, code, { at: now, notBefore: c }), 0); // same code again: replay
  assert.equal(verifyTotp(secret, '000000', { at: now }) === 0 || code === '000000', true);
});

test('2fa: setup needs the password, enable needs a valid code, then login needs password + code', async () => {
  const { auth } = await t.register('two@example.com', 'two-factor-pass');
  assert.equal((await t.api.post('/me/2fa/setup').set(auth).send({ password: 'wrong' })).status, 401);
  const setup = await t.api.post('/me/2fa/setup').set(auth).send({ password: 'two-factor-pass' });
  assert.equal(setup.status, 200);
  assert.match(setup.body.otpauth, /^otpauth:\/\/totp\/Momentum:two%40example.com\?secret=/);
  // not active yet: login without code still works
  assert.equal((await t.api.post('/auth/login').send({ email: 'two@example.com', password: 'two-factor-pass' })).status, 200);
  assert.equal((await t.api.post('/me/2fa/enable').set(auth).send({ code: '000000' })).status, 401);
  const code = () => totpAt(setup.body.secret, counterNow());
  assert.equal((await t.api.post('/me/2fa/enable').set(auth).send({ code: code() })).status, 204);
  assert.equal((await t.api.get('/me').set(auth)).body.user.totp, true);
  // login: password alone → totp_required; wrong code → totp_invalid; right code → session
  let r = await t.api.post('/auth/login').send({ email: 'two@example.com', password: 'two-factor-pass' });
  assert.equal(r.status, 401); assert.equal(r.body.error, 'totp_required');
  r = await t.api.post('/auth/login').send({ email: 'two@example.com', password: 'two-factor-pass', code: '123456' });
  assert.equal(r.status, 401); assert.equal(r.body.error, 'totp_invalid');
  // the code used to enable cannot be replayed in the same step; the next step's code works
  const next = totpAt(setup.body.secret, counterNow() + 1);
  r = await t.api.post('/auth/login').send({ email: 'two@example.com', password: 'two-factor-pass', code: next });
  assert.equal(r.status, 200);
  // disable needs password + code
  const auth2 = { Authorization: `Bearer ${r.body.token}` };
  assert.equal((await t.api.post('/me/2fa/disable').set(auth2).send({ password: 'two-factor-pass', code: '000000' })).status, 401);
  // (as if 30 s had passed: the step used at login is behind us)
  await t.db.query("UPDATE users SET totp_last = 0 WHERE email = 'two@example.com'");
  assert.equal((await t.api.post('/me/2fa/disable').set(auth2).send({ password: 'two-factor-pass', code: code() })).status, 204);
  assert.equal((await t.api.post('/auth/login').send({ email: 'two@example.com', password: 'two-factor-pass' })).status, 200);
});

test('recovery rotation with a client-made code updates hash and envelope together', async () => {
  const { auth } = await t.register('rot@example.com', 'rotate-pass-123');
  const keys = { salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { name: 'PBKDF2', iter: 600000, hash: 'SHA-256' }, pwWrap: { iv: 'AAAAAAAAAAAAAAAA', ct: 'd3JhcHBlZC1ieS1wYXNzd29yZA' }, rcWrap: { iv: 'BBBBBBBBBBBBBBBB', ct: 'd3JhcHBlZC1ieS1yZWNvdmVyeQ' } };
  await t.api.put('/me/keys').set(auth).send(keys);
  const r = await t.api.post('/auth/recovery').set(auth).send({ code: 'ABCD-EFGH-JKLM-NPQR', rcWrap: { iv: 'CCCCCCCCCCCCCCCC', ct: 'bmV3LXdyYXAtYnktbmV3LWNvZGU' } });
  assert.equal(r.status, 200); assert.equal(r.body.recoveryCode, 'ABCD-EFGH-JKLM-NPQR');
  assert.equal((await t.api.get('/me/keys').set(auth)).body.rcWrap.iv, 'CCCCCCCCCCCCCCCC');
  assert.equal((await t.api.post('/auth/recovery').set(auth).send({ code: 'bad' })).status, 400);
  assert.equal((await t.api.post('/auth/reset').send({ email: 'rot@example.com', code: 'abcd efgh jklm npqr', password: 'after-rotate-1' })).status, 200);
});

test('the official app origins are allowed by CORS, an unknown site is not', async () => {
  for (const origin of ['https://momentum-habits.com', 'https://www.momentum-habits.com', 'https://elalamiz605-tech.github.io']) {
    const res = await t.api.get('/health').set('Origin', origin);
    assert.equal(res.headers['access-control-allow-origin'], origin);
  }
  const bad = await t.api.get('/health').set('Origin', 'https://evil.example');
  assert.equal(bad.headers['access-control-allow-origin'], undefined);
});
