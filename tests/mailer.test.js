import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMailer } from '../src/mailer.js';

const calls = [];
const fakeFetch = async (url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.body) }); return { ok: true }; };
const msg = { to: 'a@example.com', lang: 'fr', link: 'https://x/app.html?verify=abc#/today' };

test('Brevo is used when its key and a sender are set, with no domain', async () => {
  calls.length = 0;
  const r = await createMailer({ brevoKey: 'k1', from: 'elalamiz605@gmail.com', fetchImpl: fakeFetch, log: { log() {} } })(msg);
  assert.equal(r.provider, 'brevo');
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(calls[0].opts.headers['api-key'], 'k1');
  assert.equal(calls[0].body.sender.email, 'elalamiz605@gmail.com');
  assert.deepEqual(calls[0].body.to, [{ email: 'a@example.com' }]);
  assert.match(calls[0].body.textContent, /app\.html\?verify=abc/);
});

test('Resend is used when only its key is set', async () => {
  calls.length = 0;
  const r = await createMailer({ resendKey: 'r1', from: 'no-reply@ton-domaine.com', fetchImpl: fakeFetch, log: { log() {} } })(msg);
  assert.equal(r.provider, 'resend');
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
});

test('provider errors surface so the caller can log them', async () => {
  const bad = async () => ({ ok: false, status: 401 });
  await assert.rejects(createMailer({ brevoKey: 'bad', from: 'x@gmail.com', fetchImpl: bad, log: { log() {} } })(msg), /mail_brevo_401/);
});

test('without a provider, development prints the link and reports not sent', async () => {
  const logged = [];
  const r = await createMailer({ brevoKey: '', resendKey: '', from: '', log: { log: (s) => logged.push(s) } })(msg);
  assert.equal(r.sent, false);
  assert.match(logged[0], /verify=abc/);
});
