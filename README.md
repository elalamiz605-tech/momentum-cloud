# Momentum Cloud

The server behind [Momentum](https://github.com/elalamiz605-tech/suivi-habitudes), the habit tracker: **accounts, cross-device sync, and soon real push notifications**. Node.js, Express 5, PostgreSQL. Momentum keeps working without it; signing in is optional.

```
Momentum (PWA, browser)  ──HTTPS/JSON──▶  Momentum Cloud (Express)  ──SQL──▶  PostgreSQL
      localStorage                          bearer sessions                    users · sessions · states
```

## Status

| Step | What | State |
| --- | --- | --- |
| 1 | API, database, accounts, sessions, synced state, tests, deployment | ✅ this repository |
| 2 | "Sign in" in the Momentum app: automatic sync between devices | ✅ in the app (Settings → Momentum Cloud account) |
| 3 | Web Push notifications (reminders even when the app is closed, iOS included) | ✅ `/push/*`, minute tick + keep-alive cron |
| 4 | AI coach on the server (no key to paste in the app) | ✅ `/coach/review` (needs `ANTHROPIC_API_KEY` on the server) |
| 5 | Buddies: an invite code links two accounts, each sees the other's day | ✅ `/buddies/*` |

## API

All responses are JSON. Authenticated routes take `Authorization: Bearer <token>`.

| Method | Route | Body | Returns |
| --- | --- | --- | --- |
| GET | `/health` | | `{ ok, db, time }` |
| POST | `/auth/register` | `{ email, password, name?, lang? }` | `201 { token, expiresAt, user, recoveryCode }` · `409 email_taken` |
| POST | `/auth/login` | `{ email, password }` | `{ token, expiresAt, user }` · `401 invalid_credentials` |
| POST | `/auth/reset` | `{ email, code, password }` | forgotten password: `{ token, expiresAt, user, recoveryCode }` (every session revoked, new code) · `401 invalid_recovery` |
| POST | `/auth/recovery` | `{ code?, rcWrap? }` | signed in: `{ recoveryCode }` (replaces the previous one; with end-to-end encryption the client sends its own code and the re-wrapped key so both change atomically) |
| POST | `/me/2fa/setup` · `/me/2fa/enable` · `/me/2fa/disable` | `{ password }` · `{ code }` · `{ password, code }` | two-factor authentication (TOTP); once enabled, `/auth/login` needs `code` and answers `401 totp_required` without it |
| GET · PUT | `/me/keys` | `{ salt, kdf, pwWrap, rcWrap }` | end-to-end encryption material: the data key wrapped by the password and by the recovery code; opaque to the server |
| DELETE | `/me/sessions/:id` | | sign out one device |
| POST | `/auth/logout` | | `204` (this session) |
| POST | `/auth/logout-all` | | `204` (every device) |
| GET | `/me` | | `{ user }` |
| PATCH | `/me` | `{ name?, lang? }` | `{ user }` |
| POST | `/me/password` | `{ current, next }` | `204`, other sessions revoked |
| GET | `/me/sessions` | | `{ sessions: [{ id, current, userAgent, lastUsedAt, … }] }` |
| DELETE | `/me` | `{ password }` | `204`, account and data erased |
| GET | `/data` | | `{ data, version, updatedAt }` · `404 no_state` |
| PUT | `/data` | `{ data, baseVersion? }` | `{ version, updatedAt }` · `409 version_conflict { version }` |
| DELETE | `/data` | | `204` |
| GET | `/push/key` | | `{ publicKey }` (VAPID, generated once and stored) |
| POST | `/push/subscribe` | `{ subscription, tz }` | `201 { ok, tz }` |
| DELETE | `/push/subscribe` | `{ endpoint }` | `204` |
| GET | `/push/subscriptions` | | `{ subscriptions }` |
| POST | `/push/test` | | `{ sent, devices }` |
| POST | `/push/tick` | | `{ checked, sent }` — public, idempotent; called every minute by the server and every 10 min by the keep-alive cron |
| POST | `/buddies/invite` | | `201 { code, expiresAt }` (6 characters, 48 h, single use) |
| POST | `/buddies/join` | `{ code }` | `201 { buddy }` |
| GET | `/buddies?tz=…` | | `{ buddies: [{ id, name, today: { done, total, perfect }, bestStreak }] }` |
| DELETE | `/buddies/:id` | | `204` |
| GET | `/coach/status` | | `{ enabled, model }` |
| POST | `/coach/review` | `{ summary, lang?, name? }` | `{ text }` · `503 coach_disabled` · 10 per user per day |

`data` is the whole Momentum state (the same JSON the app exports). `version` increases on every write: a client sends the version it last saw as `baseVersion`, and a stale write is refused instead of silently overwriting another device. Local secrets in the state (GitHub gist token, Claude API key) are stripped before storage.

Validation errors come back as `400 { error: "validation_error", details: [{ path, message }] }`.

## How reminders work

The app syncs its state (habits, reminder times, evening recap, day start) and each device registers a Web Push subscription with its timezone. Every minute the server computes, per subscription, which reminders came due in the last 10 minutes for habits still not done, and sends them once (`push_sent`). The free Render instance sleeps after 15 idle minutes, so a GitHub Actions cron pings `/push/tick` every 10 minutes: the 10-minute window means nothing is lost while it wakes up. Dead endpoints (410) are dropped automatically.

Server-side rules live in `src/habits.js`, a port of the app's `logic.js` (frequencies, skipped days, pauses, vacations, mini versions).

## Security choices

- Passwords hashed with bcrypt (12 rounds); login never says whether the email exists.
- Session tokens are 32 random bytes; only their SHA-256 hash is stored, with a 30-day expiry. Changing the password revokes other sessions.
- `PUT /data` is atomic: an existing state is only replaced when the request names its current version (otherwise `409`).
- `POST /push/tick` can be protected with the `TICK_SECRET` environment variable (header `x-tick-secret`); the keep-alive job must then send it.
- `helmet` headers, strict CORS (the Momentum origin and localhost only), rate limiting on `/auth/*`, 2 MB body limit, every input validated with zod.
- Deleting the account cascades to sessions and data.

## Run it locally

```bash
npm install
npm run dev
```

Without `DATABASE_URL`, the server uses **PGlite**, an embedded PostgreSQL stored in `./.pglite`: nothing to install. With a real database, copy `.env.example` to `.env` and set `DATABASE_URL`; migrations run automatically at startup (`npm run migrate` runs them by hand).

```bash
curl -s localhost:3000/health
curl -s -X POST localhost:3000/auth/register -H 'content-type: application/json' -d '{"email":"me@example.com","password":"correct-horse-battery"}'
```

## Tests

```bash
npm test
```

23 integration tests run against an in-memory PostgreSQL (PGlite), no services needed. They cover registration, login, sessions, password change, account deletion, state round-trip, version conflicts, user isolation, secret stripping, payload limits, habit rules, timezones, push subscriptions, the reminder tick, dead endpoints, buddies and the coach. GitHub Actions runs them on every push.

## Deploy

**Render (free):** New → Blueprint → this repository. `render.yaml` creates the web service and the database and wires `DATABASE_URL`. Set `CORS_ORIGINS` if the app is served from another origin. Optional: `ANTHROPIC_API_KEY` (and `ANTHROPIC_MODEL`) in the service's Environment tab to enable the server-side coach; `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` only if you want to bring your own keys.

**Docker:** `docker build -t momentum-cloud . && docker run -p 3000:3000 -e DATABASE_URL=… momentum-cloud`.

## Structure

```
src/server.js          start: connect, migrate, listen
src/app.js             Express app factory (helmet, CORS, rate limit, routes)
src/config.js          environment variables
src/db/index.js        one query() over pg (production) or PGlite (dev/tests)
src/db/migrate.js      applies migrations/*.sql once each
src/auth/              password hashing, session tokens
src/middleware/        auth (bearer → req.user), validation (zod), errors
src/routes/auth.js     register, login, logout
src/routes/me.js       profile, password, sessions, delete account
src/routes/data.js     synced state with optimistic concurrency
src/routes/push.js     Web Push subscriptions, test, tick
src/routes/buddies.js  invite codes, buddies' day at a glance
src/routes/coach.js    weekly review written by Claude (server-side key)
src/push/index.js      VAPID keys, sending, the minute tick
src/habits.js          server-side habit rules (port of the app's logic.js)
tests/                 node:test + supertest
render.yaml · Dockerfile · .github/workflows/ci.yml · .github/workflows/keepalive.yml
```

## Author

Ziad El Alami · [GitHub](https://github.com/elalamiz605-tech) · MIT license
