import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { testApp } from './helpers.js';
import { verifySignature, billingEnabled, GRACE_DAYS } from '../src/billing.js';

const calls = [];
let stripeReply = () => ({ ok: true, json: async () => ({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }) });
const fetchImpl = async (url, opts) => { calls.push({ url, opts, form: Object.fromEntries(new URLSearchParams(String(opts.body))) }); return stripeReply(); };
const t = await testApp({ fetchImpl });
after(() => t.close());

const ENV = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_PRICE_MONTH: 'price_m', STRIPE_PRICE_YEAR: 'price_y', STRIPE_PRICE_LIFE: 'price_l' };
const setEnv = () => Object.assign(process.env, ENV);
const clearEnv = () => Object.keys(ENV).forEach((k) => delete process.env[k]);
const sign = (body, secret = ENV.STRIPE_WEBHOOK_SECRET, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
const send = (event, header) => { const body = JSON.stringify(event); return t.api.post('/billing/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', header ?? sign(body)).send(body); };
const days = (iso) => (new Date(iso).getTime() - Date.now()) / 864e5;
const userPro = async (email) => (await t.db.query('SELECT pro_until, stripe_customer_id FROM users WHERE email = $1', [email]))[0];

test('signature check: valid, wrong secret, stale, tampered, missing', () => {
  const body = Buffer.from('{"a":1}');
  const ts = Math.floor(Date.now() / 1000);
  const h = (secret, time = ts, b = '{"a":1}') => `t=${time},v1=${createHmac('sha256', secret).update(`${time}.${b}`).digest('hex')}`;
  assert.equal(verifySignature(body, h('s'), 's'), true);
  assert.equal(verifySignature(body, h('other'), 's'), false);
  assert.equal(verifySignature(body, h('s', ts - 3600), 's'), false);
  assert.equal(verifySignature(Buffer.from('{"a":2}'), h('s'), 's'), false);
  assert.equal(verifySignature(body, '', 's'), false);
  assert.equal(verifySignature(body, h('s'), ''), false);
});

test('billing is off until every setting is present', async () => {
  clearEnv();
  assert.equal(billingEnabled(), false);
  assert.equal((await t.api.get('/billing/status')).body.enabled, false);
  const { auth } = await t.register('b0@example.com', 'billing-password-0'); await t.verify('b0@example.com');
  assert.equal((await t.api.post('/billing/checkout').set(auth).send({ plan: 'year' })).status, 503);
  assert.equal((await t.api.post('/billing/webhook').set('Content-Type', 'application/json').send('{}')).status, 503);
  setEnv();
  assert.equal((await t.api.get('/billing/status')).body.enabled, true);
});

test('checkout needs a signed-in, verified account and a valid plan, then builds the Stripe session', async () => {
  setEnv(); calls.length = 0;
  assert.equal((await t.api.post('/billing/checkout').send({ plan: 'year' })).status, 401);
  const u = await t.register('b1@example.com', 'billing-password-1', { lang: 'fr' });
  assert.equal((await t.api.post('/billing/checkout').set(u.auth).send({ plan: 'year' })).status, 403, 'unverified');
  await t.verify('b1@example.com');
  assert.equal((await t.api.post('/billing/checkout').set(u.auth).send({ plan: 'gold' })).status, 400);
  const res = await t.api.post('/billing/checkout').set(u.auth).send({ plan: 'year' });
  assert.equal(res.status, 200); assert.match(res.body.url, /^https:\/\/checkout\.stripe\.com\//);
  const f = calls[0].form;
  assert.equal(calls[0].url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk_test_x');
  assert.equal(f.mode, 'subscription'); assert.equal(f['line_items[0][price]'], 'price_y');
  assert.equal(f.client_reference_id, u.res.body.user.id); assert.equal(f['metadata[plan]'], 'year');
  assert.equal(f.customer_email, 'b1@example.com'); assert.equal(f.locale, 'fr');
  assert.match(f.success_url, /app\.html\?paid=1#\/settings$/);
  await t.api.post('/billing/checkout').set(u.auth).send({ plan: 'life' });
  assert.equal(calls[1].form.mode, 'payment'); assert.equal(calls[1].form['line_items[0][price]'], 'price_l');
  stripeReply = () => ({ ok: false, json: async () => ({ error: { type: 'invalid_request_error', message: 'secret detail' } }) });
  const bad = await t.api.post('/billing/checkout').set(u.auth).send({ plan: 'month' });
  assert.equal(bad.status, 502); assert.equal(JSON.stringify(bad.body).includes('secret detail'), false, 'Stripe messages are not leaked');
  stripeReply = () => ({ ok: true, json: async () => ({ id: 'cs', url: 'https://checkout.stripe.com/c/pay/cs' }) });
});

test('webhook rejects a forged or unsigned call and never changes anything', async () => {
  setEnv();
  const { res } = await t.register('b2@example.com', 'billing-password-2'); await t.verify('b2@example.com');
  const ev = { id: 'evt_forged', type: 'checkout.session.completed', data: { object: { client_reference_id: res.body.user.id, metadata: { plan: 'life' }, payment_status: 'paid', customer: 'cus_x' } } };
  assert.equal((await send(ev, sign(JSON.stringify(ev), 'wrong-secret'))).status, 400);
  assert.equal((await send(ev, 'garbage')).status, 400);
  assert.equal((await userPro('b2@example.com')).pro_until, null);
});

test('a paid checkout turns Pro on: monthly adds a period, lifetime goes to 2126, duplicates are ignored', async () => {
  setEnv();
  const m = await t.register('b3@example.com', 'billing-password-3'); await t.verify('b3@example.com');
  const ev = (id, plan, extra = {}) => ({ id, type: 'checkout.session.completed', data: { object: { client_reference_id: m.res.body.user.id, metadata: { plan }, payment_status: 'paid', customer: 'cus_b3', ...extra } } });
  let r = await send(ev('evt_m1', 'month'));
  assert.equal(r.status, 200); assert.equal(r.body.result, 'activated');
  const row = await userPro('b3@example.com');
  assert.ok(days(row.pro_until) > 33 && days(row.pro_until) < 35.5, 'about 31 days + grace');
  assert.equal(row.stripe_customer_id, 'cus_b3');
  assert.equal((await send(ev('evt_m1', 'month'))).body.result, 'duplicate');
  assert.ok(days((await userPro('b3@example.com')).pro_until) < 35.5, 'a duplicate adds nothing');
  assert.equal((await send(ev('evt_unpaid', 'year', { payment_status: 'unpaid' }))).body.result, 'unpaid');
  assert.equal((await send(ev('evt_bad_plan', 'platinum'))).body.result, 'ignored');
  r = await send(ev('evt_life', 'life'));
  assert.equal(new Date((await userPro('b3@example.com')).pro_until).getUTCFullYear(), 2126);
  assert.equal((await t.api.get('/me').set(m.auth)).body.user.proUntil.slice(0, 4), '2126');
  const again = await t.api.post('/billing/checkout').set(m.auth).send({ plan: 'year' });
  assert.equal(again.status, 409, 'lifetime owners are not charged twice');
});

test('renewals extend to the paid period end plus grace, without stacking grace each cycle', async () => {
  setEnv();
  const m = await t.register('b4@example.com', 'billing-password-4'); await t.verify('b4@example.com');
  await send({ id: 'evt_b4_start', type: 'checkout.session.completed', data: { object: { client_reference_id: m.res.body.user.id, metadata: { plan: 'month' }, payment_status: 'paid', customer: 'cus_b4' } } });
  const end = Math.floor(Date.now() / 1000) + 40 * 86400;
  const inv = (id, reason) => ({ id, type: 'invoice.paid', data: { object: { customer: 'cus_b4', billing_reason: reason, lines: { data: [{ period: { end } }] } } } });
  assert.equal((await send(inv('evt_inv_create', 'subscription_create'))).body.result, 'ignored');
  assert.equal((await send(inv('evt_inv_cycle', 'subscription_cycle'))).body.result, 'renewed');
  const d = days((await userPro('b4@example.com')).pro_until);
  assert.ok(d > 40 + GRACE_DAYS - 0.1 && d < 40 + GRACE_DAYS + 0.1, `period end + ${GRACE_DAYS} days, got ${d}`);
  assert.equal((await send({ id: 'evt_inv_unknown', type: 'invoice.paid', data: { object: { customer: 'cus_nobody', billing_reason: 'subscription_cycle', lines: { data: [{ period: { end } }] } } } })).body.result, 'ignored');
  assert.equal((await send({ id: 'evt_other', type: 'customer.created', data: { object: {} } })).body.result, 'ignored');
});

test('billing portal needs a Stripe customer', async () => {
  setEnv(); calls.length = 0;
  const a = await t.register('b5@example.com', 'billing-password-5');
  assert.equal((await t.api.post('/billing/portal').set(a.auth)).status, 404);
  const b = await t.register('b3b@example.com', 'billing-password-6');
  await t.db.query("UPDATE users SET stripe_customer_id = 'cus_portal' WHERE email = 'b3b@example.com'");
  stripeReply = () => ({ ok: true, json: async () => ({ url: 'https://billing.stripe.com/p/session/x' }) });
  const res = await t.api.post('/billing/portal').set(b.auth);
  assert.equal(res.status, 200); assert.match(res.body.url, /^https:\/\/billing\.stripe\.com\//);
  assert.equal(calls[0].form.customer, 'cus_portal');
});
