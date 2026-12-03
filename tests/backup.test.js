import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { testApp } from './helpers.js';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';
import { dumpDb, restoreDb, encrypt, decrypt, toFile, fromFile } from '../src/backup.js';

const t = await testApp();
after(() => t.close());
const PASS = 'a-long-backup-passphrase';

async function seed() {
  const a = await t.register('bk-a@example.com', 'backup-password-a', { name: 'Alice' }); await t.verify('bk-a@example.com');
  const b = await t.register('bk-b@example.com', 'backup-password-b', { name: 'Bob' }); await t.verify('bk-b@example.com');
  await t.makePro('bk-a@example.com');
  await t.api.put('/data').set(a.auth).send({ data: { habits: [{ id: 'h1', name: 'Run', schedule: { type: 'daily' }, log: {}, createdAt: '2026-01-01' }], tasks: [], settings: {} } });
  const g = await t.api.post('/groups').set(a.auth).send({ name: 'Les lève-tôt' });
  await t.api.post('/groups/join').set(b.auth).send({ code: g.body.group.code });
  await t.api.post(`/groups/${g.body.group.id}/summary`).set(b.auth).send({ rate: 0.8, streak: 3, done: 4, total: 5, perfect: 1 });
  const inv = await t.api.post('/buddies/invite').set(a.auth); await t.api.post('/buddies/join').set(b.auth).send({ code: inv.body.code });
}

test('encryption round trip, wrong passphrase, tampering, short passphrase', () => {
  const file = encrypt(Buffer.from('secret data'), PASS);
  assert.equal(decrypt(file, PASS).toString(), 'secret data');
  assert.equal(file.includes(Buffer.from('secret data')), false, 'plaintext is not in the file');
  assert.throws(() => decrypt(file, 'another-long-passphrase'), /wrong passphrase/);
  const bad = Buffer.from(file); bad[bad.length - 1] ^= 1;
  assert.throws(() => decrypt(bad, PASS), /wrong passphrase or damaged/);
  assert.throws(() => decrypt(Buffer.from('not a backup at all, definitely not'), PASS), /not a Momentum backup/);
  assert.throws(() => encrypt(Buffer.from('x'), 'short'), /at least 12/);
});

test('a full backup restores into a fresh database and accounts keep working', async () => {
  await seed();
  const file = await toFile(t.db, PASS);
  assert.equal(file.includes(Buffer.from('bk-a@example.com')), false, 'the file is encrypted');

  const db2 = await createDb({ url: '', memory: true });
  await migrate(db2);
  const counts = await fromFile(db2, file, PASS);
  assert.ok(counts.users >= 2 && counts.groups >= 1 && counts.group_members >= 2 && counts.states >= 1 && counts.buddies >= 2);

  for (const name of Object.keys((await dumpDb(t.db)).tables)) {
    const [{ n: a }] = await t.db.query(`SELECT count(*)::int AS n FROM "${name}"`);
    const [{ n: b }] = await db2.query(`SELECT count(*)::int AS n FROM "${name}"`);
    assert.equal(b, a, `${name}: same number of rows`);
  }
  // The restored server accepts the same credentials and serves the same data (jsonb survived).
  const api2 = request(createApp({ db: db2, mailer: async () => ({ sent: true }) }));
  const login = await api2.post('/auth/login').send({ email: 'bk-a@example.com', password: 'backup-password-a' });
  assert.equal(login.status, 200);
  const auth2 = { Authorization: `Bearer ${login.body.token}` };
  assert.equal((await api2.get('/data').set(auth2)).body.data.habits[0].name, 'Run');
  const groups = await api2.get('/groups').set(auth2);
  assert.equal(groups.body.groups[0].members.find((m) => m.name === 'Bob').summary.rate, 0.8);
  assert.equal(login.body.user.emailVerified, true);
  // Restoring twice into the same database is refused instead of mixing data.
  await assert.rejects(fromFile(db2, file, PASS), /already has users/);
  await db2.close();
});

test('a wrong passphrase never touches the target database', async () => {
  const file = await toFile(t.db, PASS);
  const db3 = await createDb({ url: '', memory: true }); await migrate(db3);
  await assert.rejects(fromFile(db3, file, 'wrong-passphrase-12'), /wrong passphrase/);
  assert.equal((await db3.query('SELECT count(*)::int AS n FROM users'))[0].n, 0);
  await db3.close();
});
