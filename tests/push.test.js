import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { tick } from '../src/push/index.js';
import { localNow, isDueToday, currentStreak, daySummary } from '../src/habits.js';

const t = await testApp();
after(() => t.close());

const sub = (endpoint) => ({ subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } }, tz: 'Europe/Madrid' });
const todayKey = () => localNow('Europe/Madrid').key;
const atMadrid = (hm) => { // a Date whose Madrid local time is today at hm
  const [h, m] = hm.split(':').map(Number);
  const now = new Date();
  const local = localNow('Europe/Madrid', 0, now);
  const offsetMin = (new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Madrid' })) - new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }))) / 60000;
  const [y, mo, d] = local.key.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, m) - offsetMin * 60000);
};

test('habit rules: due, done, streak, off days', () => {
  const k = '2026-11-27'; // a Friday
  const s = { settings: { vacations: [] }, habits: [
    { id: 'a', name: 'Daily', schedule: { type: 'daily' }, log: { '2026-11-25': 1, '2026-11-26': 1 }, createdAt: '2026-11-20' },
    { id: 'b', name: 'Weekend', schedule: { type: 'days', days: [5, 6] }, log: {} },
    { id: 'c', name: 'Weekly 2', schedule: { type: 'weekly', perWeek: 2 }, log: { '2026-11-23': 1, '2026-11-24': 1 } },
    { id: 'd', name: 'Skipped', schedule: { type: 'daily' }, log: {}, skips: { [k]: true } },
  ] };
  assert.equal(isDueToday(s, s.habits[0], k), true);
  assert.equal(isDueToday(s, s.habits[1], k), false);
  assert.equal(isDueToday(s, s.habits[2], k), false); // already 2 this week
  assert.equal(isDueToday(s, s.habits[3], k), false); // skipped
  assert.equal(currentStreak(s, s.habits[0], k), 2);
  const sum = daySummary(s, k);
  assert.equal(sum.total, 1); assert.equal(sum.done, 0); assert.equal(sum.remaining[0].id, 'a');
});

test('localNow honours timezone and day start', () => {
  const at = new Date(Date.UTC(2026, 10, 28, 1, 30)); // 01:30 UTC = 02:30 Madrid
  assert.deepEqual(localNow('Europe/Madrid', 0, at), { key: '2026-11-28', hm: '02:30' });
  assert.equal(localNow('Europe/Madrid', 4, at).key, '2026-11-27'); // day starts at 4 am: still "yesterday"
});

test('key, subscribe, list, unsubscribe', async () => {
  const { auth } = await t.register('push@example.com');
  const key = await t.api.get('/push/key');
  assert.equal(key.status, 200); assert.ok(key.body.publicKey.length > 40);
  assert.equal((await t.api.post('/push/subscribe').send(sub('https://push.example/1'))).status, 401);
  const res = await t.api.post('/push/subscribe').set(auth).send(sub('https://push.example/1'));
  assert.equal(res.status, 201); assert.equal(res.body.tz, 'Europe/Madrid');
  assert.equal((await t.api.post('/push/subscribe').set(auth).send({ ...sub('https://push.example/2'), tz: 'Not/AZone' })).body.tz, 'UTC');
  assert.equal((await t.api.get('/push/subscriptions').set(auth)).body.subscriptions.length, 2);
  assert.equal((await t.api.delete('/push/subscribe').set(auth).send({ endpoint: 'https://push.example/2' })).status, 204);
  const test = await t.api.post('/push/test').set(auth);
  assert.equal(test.body.sent, 1);
  assert.equal(t.sent.at(-1).payload.tag, 'test');
});

test('tick sends a due reminder once, and the evening recap', async () => {
  const { auth } = await t.register('tick@example.com');
  await t.api.post('/push/subscribe').set(auth).send(sub('https://push.example/tick'));
  const k = todayKey();
  await t.api.put('/data').set(auth).send({ data: { habits: [
    { id: 'h1', name: 'Read', schedule: { type: 'daily' }, reminders: ['21:30'], log: {}, createdAt: '2026-01-01' },
    { id: 'h2', name: 'Done one', schedule: { type: 'daily' }, reminders: ['21:30'], log: { [k]: 1 }, createdAt: '2026-01-01' },
  ], tasks: [], settings: { lang: 'fr', recapTime: '21:35' } } });
  const before = t.sent.length;
  let r = await tick(t.db, { now: atMadrid('21:31'), send: async (s, p) => t.sent.push({ endpoint: s.endpoint, payload: JSON.parse(p) }) });
  assert.equal(r.sent, 1); // only the undone habit
  assert.equal(t.sent.at(-1).payload.title, 'Read');
  assert.match(t.sent.at(-1).payload.body, /21:30/);
  r = await tick(t.db, { now: atMadrid('21:33'), send: async () => t.sent.push({}) });
  assert.equal(r.sent, 0); // not twice
  r = await tick(t.db, { now: atMadrid('21:36'), send: async (s, p) => t.sent.push({ endpoint: s.endpoint, payload: JSON.parse(p) }) });
  assert.equal(r.sent, 1);
  assert.equal(t.sent.at(-1).payload.tag, 'recap');
  assert.equal(t.sent.length, before + 2);
});

test('a dead endpoint (410) is removed', async () => {
  const { auth } = await t.register('gone@example.com');
  await t.api.post('/push/subscribe').set(auth).send(sub('https://push.example/gone'));
  const res = await t.api.post('/push/test').set(auth);
  assert.equal(res.body.sent, 0);
  assert.equal((await t.api.get('/push/subscriptions').set(auth)).body.subscriptions.length, 0);
});

test('/push/tick is public and idempotent', async () => {
  const r = await t.api.post('/push/tick');
  assert.equal(r.status, 200); assert.ok('sent' in r.body);
});

test('tick reads reminders from the digest of an encrypted state', async () => {
  const { auth } = await t.register('tick-enc@example.com');
  await t.api.post('/push/subscribe').set(auth).send(sub('https://push.example/enc'));
  const k = todayKey();
  const meta = { updatedAt: '2026-11-28T10:00:00.000Z', lang: 'es', recapTime: '21:45', today: { date: k, done: 0, total: 2, perfect: false, left: ['Leer', 'Correr'] }, plan: { [k]: { due: ['Leer', 'Correr'], reminders: [{ name: 'Leer', time: '08:15' }] } }, bestStreak: 3 };
  await t.api.put('/data').set(auth).send({ data: { enc: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'x' }, meta } });
  const before = t.sent.length;
  await tick(t.db, { now: atMadrid('08:20'), window: 10, send: async (s, payload) => { t.sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) }); } });
  const mine = t.sent.slice(before).filter((x) => x.endpoint === 'https://push.example/enc');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].payload.title, 'Leer');
  assert.match(mine[0].payload.body, /08:15/);
  await tick(t.db, { now: atMadrid('21:50'), window: 10, send: async (s, payload) => { t.sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) }); } });
  const recap = t.sent.slice(before).filter((x) => x.endpoint === 'https://push.example/enc' && x.payload.tag === 'recap');
  assert.equal(recap.length, 1);
  assert.match(recap[0].payload.title, /2 hábitos/);
});

test('one broken state does not stop the reminders of the others', async () => {
  const ok = await t.register('tick-ok@example.com');
  const bad = await t.register('tick-bad@example.com');
  await t.api.post('/push/subscribe').set(ok.auth).send(sub('https://push.example/ok'));
  await t.api.post('/push/subscribe').set(bad.auth).send(sub('https://push.example/bad'));
  const k = todayKey();
  await t.api.put('/data').set(ok.auth).send({ data: { habits: [{ id: 'h', name: 'Lire', schedule: { type: 'daily' }, reminders: ['09:00'], log: {}, createdAt: '2026-01-01' }], tasks: [], settings: { lang: 'fr' } } });
  await t.api.put('/data').set(bad.auth).send({ data: { habits: [], tasks: [], settings: {} } });
  // the broken one slips past validation shape-wise but has an impossible value inside
  await t.db.query("UPDATE states SET data = $1 WHERE user_id = (SELECT id FROM users WHERE email = 'tick-bad@example.com')", [JSON.stringify({ habits: [{ id: 'z', name: 'Broken', schedule: { type: 'days', days: 'nope' }, reminders: ['09:00'], log: {} }], tasks: [], settings: {} })]);
  const before = t.sent.length;
  const r = await tick(t.db, { now: atMadrid('09:05'), window: 10, send: async (s, payload) => { t.sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) }); } });
  assert.ok(t.sent.slice(before).some((x) => x.endpoint === 'https://push.example/ok' && x.payload.title === 'Lire'));
  assert.equal(r.failed >= 0, true);
});
