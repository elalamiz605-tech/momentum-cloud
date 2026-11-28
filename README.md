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
| 3 | Web Push notifications (reminders even when the app is closed, iOS included) | planned |
| 4 | AI coach on the server (no key to paste in the app) | planned |

## API

All responses are JSON. Authenticated routes take `Authorization: Bearer <token>`.

| Method | Route | Body | Returns |
| --- | --- | --- | --- |
| GET | `/health` | | `{ ok, db, time }` |
| POST | `/auth/register` | `{ email, password, name?, lang? }` | `201 { token, expiresAt, user }` · `409 email_taken` |
| POST | `/auth/login` | `{ email, password }` | `{ token, expiresAt, user }` · `401 invalid_credentials` |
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

`data` is the whole Momentum state (the same JSON the app exports). `version` increases on every write: a client sends the version it last saw as `baseVersion`, and a stale write is refused instead of silently overwriting another device. Local secrets in the state (GitHub gist token, Claude API key) are stripped before storage.

Validation errors come back as `400 { error: "validation_error", details: [{ path, message }] }`.

## Security choices

- Passwords hashed with bcrypt (12 rounds); login never says whether the email exists.
- Session tokens are 32 random bytes; only their SHA-256 hash is stored, with a 30-day expiry. Changing the password revokes other sessions.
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

15 integration tests run against an in-memory PostgreSQL (PGlite), no services needed. They cover registration, login, sessions, password change, account deletion, state round-trip, version conflicts, user isolation, secret stripping and payload limits. GitHub Actions runs them on every push.

## Deploy

**Render (free):** New → Blueprint → this repository. `render.yaml` creates the web service and the database and wires `DATABASE_URL`. Set `CORS_ORIGINS` if the app is served from another origin.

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
tests/                 node:test + supertest
render.yaml · Dockerfile · .github/workflows/ci.yml
```

## Author

Ziad El Alami · [GitHub](https://github.com/elalamiz605-tech) · MIT license
