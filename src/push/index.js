// Web Push: VAPID keys (generated once, kept in the database), sending, and the
// minute tick that turns each user's reminders into notifications in their timezone.
import { sweepAttempts } from '../auth/lockout.js';
import webpush from 'web-push';
import { localNow, isDueToday, isDone, daySummary, stateSettings } from '../habits.js';

const SUBJECT = process.env.VAPID_SUBJECT || 'mailto:elalamiz605-tech@users.noreply.github.com';
let keys = null;

export async function vapidKeys(db) {
  if (keys) return keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  else {
    const rows = await db.query("SELECT key, value FROM app_settings WHERE key IN ('vapid_public', 'vapid_private')");
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (map.vapid_public && map.vapid_private) keys = { publicKey: map.vapid_public, privateKey: map.vapid_private };
    else {
      keys = webpush.generateVAPIDKeys();
      await db.query("INSERT INTO app_settings (key, value) VALUES ('vapid_public', $1), ('vapid_private', $2) ON CONFLICT (key) DO NOTHING", [keys.publicKey, keys.privateKey]);
    }
  }
  webpush.setVapidDetails(SUBJECT, keys.publicKey, keys.privateKey);
  return keys;
}

/** Sends to one subscription; removes it when the endpoint is gone (404/410). */
export async function sendTo(db, sub, payload, send = (s, p, o) => webpush.sendNotification(s, p, o)) {
  try {
    await send({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 3600 });
    if (sub.failures) await db.query('UPDATE push_subscriptions SET failures = 0 WHERE id = $1', [sub.id]);
    return true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) await db.query('DELETE FROM push_subscriptions WHERE id = $1', [sub.id]);
    else await db.query('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = $1', [sub.id]);
    return false;
  }
}

const minutes = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
/** A time is due if it fell within the last `window` minutes (now included). */
const inWindow = (time, hm, window) => { const d = minutes(hm) - minutes(time); return d >= 0 && d <= window; };

const TEXT = {
  fr: { time: (t) => `C'est l'heure ! Prévu à ${t}.`, recap1: 'Il reste une habitude aujourd’hui', recap: (n) => `Il reste ${n} habitudes aujourd’hui` },
  es: { time: (t) => `¡Es la hora! Previsto a las ${t}.`, recap1: 'Queda un hábito hoy', recap: (n) => `Quedan ${n} hábitos hoy` },
  en: { time: (t) => `It's time! Planned at ${t}.`, recap1: 'One habit left today', recap: (n) => `${n} habits left today` },
  ar: { time: (t) => `حان الوقت! مخطط في ${t}.`, recap1: 'بقيت عادة واحدة اليوم', recap: (n) => `بقيت ${n} عادات اليوم` },
};
const textFor = (s) => TEXT[stateSettings(s).lang || 'en'] || TEXT.en;

/**
 * One pass: for every subscription, read its user's state in the subscription's timezone
 * and send what came due in the last `window` minutes (10 by default: survives short naps).
 */
export async function tick(db, { now = new Date(), window = 10, send } = {}) {
  await vapidKeys(db);
  const rows = await db.query(
    `SELECT p.id, p.user_id, p.endpoint, p.keys, p.tz, p.failures, s.data
       FROM push_subscriptions p JOIN states s ON s.user_id = p.user_id`,
  );
  let sent = 0, failed = 0;
  for (const row of rows) {
    try {
      await tickRow(db, row, { now, window, send, onSent: () => sent++ });
    } catch (e) {
      failed++; // one malformed state must never silence everyone else's reminders
      console.warn('push tick: skipped a subscription', row.id, e.message);
    }
  }
  await db.query("DELETE FROM push_sent WHERE sent_at < now() - interval '2 days'");
  await sweepAttempts(db);
  return { checked: rows.length, sent, failed };
}

async function tickRow(db, row, { now, window, send, onSent }) {
  {
    const state = row.data;
    const { key, hm } = localNow(row.tz, stateSettings(state).dayStart || 0, now);
    const T = textFor(state);
    const summary = daySummary(state, key);
    const due = [];
    for (const h of summary.remaining) {
      for (const time of h.reminders || []) {
        if (inWindow(time, hm, window)) due.push({ key: `${key}|${h.id}|${time}`, title: h.name, body: T.time(time), tag: `habit-${h.id}` });
      }
    }
    const recap = stateSettings(state).recapTime;
    if (recap && summary.remaining.length && inWindow(recap, hm, window)) {
      due.push({ key: `${key}|recap`, title: summary.remaining.length === 1 ? T.recap1 : T.recap(summary.remaining.length), body: summary.remaining.map((h) => h.name).join(' · '), tag: 'recap' });
    }
    for (const n of due) {
      // Insert first, send only if new: one notification per device and per reminder.
      const inserted = await db.query('INSERT INTO push_sent (user_id, key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING key', [row.user_id, `${n.key}|${row.id}`]);
      if (!inserted.length) continue;
      if (await sendTo(db, row, { title: n.title, body: n.body, tag: n.tag, url: './app.html#/today' }, send)) onSent();
    }
  }
}

export { isDueToday, isDone };
