// Stripe billing (Checkout + webhook). The server is the source of truth for paid Pro:
//   POST /billing/checkout {plan}  -> Stripe Checkout URL (verified accounts only)
//   POST /billing/portal           -> Stripe customer portal URL (manage / cancel)
//   POST /billing/webhook          -> Stripe tells us a payment happened; we extend users.pro_until
// Configure with STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET and one price id per plan.
import { Router } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { requireAuth, requireVerified } from './middleware/auth.js';
import { validate, isUuid } from './middleware/validate.js';
import { HttpError } from './middleware/errors.js';
import { appUrl } from './mailer.js';

export const PLANS = ['month', 'year', 'life'];
export const PERIOD_DAYS = { month: 31, year: 366 };
export const GRACE_DAYS = 3; // a late renewal never cuts the user off
export const LIFE_UNTIL = '2126-01-01T00:00:00Z';

export const billingConfig = () => ({
  key: process.env.STRIPE_SECRET_KEY || '',
  whsec: process.env.STRIPE_WEBHOOK_SECRET || '',
  prices: { month: process.env.STRIPE_PRICE_MONTH || '', year: process.env.STRIPE_PRICE_YEAR || '', life: process.env.STRIPE_PRICE_LIFE || '' },
});
export const billingEnabled = (c = billingConfig()) => !!(c.key && c.prices.month && c.prices.year && c.prices.life);

/** Stripe-Signature: "t=1700000000,v1=<hex>". HMAC-SHA256 of "<t>.<raw body>", 5 minute tolerance. */
export function verifySignature(raw, header, secret, { now = Date.now(), tolerance = 300 } = {}) {
  if (!secret || !header || !Buffer.isBuffer(raw)) return false;
  const parts = String(header).split(',').map((s) => s.trim().split('='));
  const t = parts.find((p) => p[0] === 't')?.[1];
  const sigs = parts.filter((p) => p[0] === 'v1').map((p) => p[1]);
  if (!t || !sigs.length || Math.abs(now / 1000 - Number(t)) > tolerance) return false;
  const expected = createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${t}.`), raw])).digest();
  return sigs.some((s) => { const sb = Buffer.from(s, 'hex'); return sb.length === expected.length && timingSafeEqual(sb, expected); });
}

async function stripeCall(fetchImpl, key, path, params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') body.append(k, String(v));
  const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, 'stripe_error', { type: data?.error?.type, code: data?.error?.code });
  return data;
}

const extend = (db, userId, days) => db.query(
  `UPDATE users SET pro_until = GREATEST(COALESCE(pro_until, now()), now()) + ($2 || ' days')::interval, updated_at = now() WHERE id = $1`,
  [userId, String(days)]);

/** Applies one verified Stripe event. Returns a short status string (used by tests and logs). */
export async function applyEvent(db, event) {
  const inserted = await db.query('INSERT INTO billing_events (id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', [event.id, event.type]);
  if (!inserted.length) return 'duplicate';
  try {
    const obj = event.data?.object || {};
    if (event.type === 'checkout.session.completed') {
      const userId = obj.client_reference_id;
      const plan = obj.metadata?.plan;
      if (!isUuid(userId) || !PLANS.includes(plan)) return 'ignored';
      if (obj.payment_status !== 'paid') return 'unpaid';
      const [u] = await db.query('SELECT id FROM users WHERE id = $1', [userId]);
      if (!u) return 'ignored';
      if (obj.customer) await db.query('UPDATE users SET stripe_customer_id = $2 WHERE id = $1', [userId, obj.customer]);
      if (plan === 'life') await db.query('UPDATE users SET pro_until = $2, updated_at = now() WHERE id = $1', [userId, LIFE_UNTIL]);
      else await extend(db, userId, PERIOD_DAYS[plan] + GRACE_DAYS);
      return 'activated';
    }
    if (event.type === 'invoice.paid') {
      if (obj.billing_reason === 'subscription_create') return 'ignored'; // the checkout event already handled it
      const [u] = await db.query('SELECT id FROM users WHERE stripe_customer_id = $1', [obj.customer]);
      const periodEnd = obj.lines?.data?.[0]?.period?.end;
      if (!u || !periodEnd) return 'ignored';
      const until = new Date((Number(periodEnd) + GRACE_DAYS * 86400) * 1000);
      await db.query('UPDATE users SET pro_until = GREATEST(COALESCE(pro_until, now()), $2), updated_at = now() WHERE id = $1', [u.id, until]);
      return 'renewed';
    }
    return 'ignored';
  } catch (e) {
    await db.query('DELETE FROM billing_events WHERE id = $1', [event.id]); // let Stripe retry
    throw e;
  }
}

/** Mounted on the raw body BEFORE express.json(): the signature covers the exact bytes. */
export const webhookHandler = (db) => async (req, res, next) => {
  try {
    const { whsec } = billingConfig();
    if (!whsec) throw new HttpError(503, 'billing_unavailable');
    if (!verifySignature(req.body, req.get('stripe-signature'), whsec)) throw new HttpError(400, 'bad_signature');
    let event;
    try { event = JSON.parse(req.body.toString('utf8')); } catch (_) { throw new HttpError(400, 'invalid_json'); }
    if (!event?.id || !event?.type) throw new HttpError(400, 'invalid_event');
    const result = await applyEvent(db, event);
    res.json({ received: true, result });
  } catch (e) { next(e); }
};

export function billingRoutes(db, { fetchImpl = fetch } = {}) {
  const r = Router();

  r.get('/status', (req, res) => res.json({ enabled: billingEnabled() }));

  r.post('/checkout', requireAuth(db), requireVerified, validate(z.object({ plan: z.enum(PLANS) })), async (req, res, next) => {
    try {
      const c = billingConfig();
      if (!billingEnabled(c)) throw new HttpError(503, 'billing_unavailable');
      const plan = req.body.plan;
      const [u] = await db.query('SELECT id, email, lang, pro_until, stripe_customer_id FROM users WHERE id = $1', [req.user.id]);
      if (u.pro_until && new Date(u.pro_until).getFullYear() >= 2100) throw new HttpError(409, 'already_lifetime');
      const base = appUrl();
      const session = await stripeCall(fetchImpl, c.key, 'checkout/sessions', {
        mode: plan === 'life' ? 'payment' : 'subscription',
        'line_items[0][price]': c.prices[plan],
        'line_items[0][quantity]': 1,
        client_reference_id: u.id,
        ...(u.stripe_customer_id ? { customer: u.stripe_customer_id } : { customer_email: u.email }),
        'metadata[plan]': plan,
        'metadata[user_id]': u.id,
        allow_promotion_codes: 'true',
        locale: ['fr', 'es', 'en'].includes(u.lang) ? u.lang : 'auto',
        success_url: `${base}/app.html?paid=1#/settings`,
        cancel_url: `${base}/app.html#/settings`,
      });
      if (!session.url) throw new HttpError(502, 'stripe_error');
      res.json({ url: session.url });
    } catch (e) { next(e); }
  });

  r.post('/portal', requireAuth(db), async (req, res, next) => {
    try {
      const c = billingConfig();
      if (!billingEnabled(c)) throw new HttpError(503, 'billing_unavailable');
      const [u] = await db.query('SELECT stripe_customer_id FROM users WHERE id = $1', [req.user.id]);
      if (!u?.stripe_customer_id) throw new HttpError(404, 'no_customer');
      const session = await stripeCall(fetchImpl, c.key, 'billing_portal/sessions', { customer: u.stripe_customer_id, return_url: `${appUrl()}/app.html#/settings` });
      res.json({ url: session.url });
    } catch (e) { next(e); }
  });

  return r;
}
