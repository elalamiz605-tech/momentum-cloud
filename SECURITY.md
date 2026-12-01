# Security policy

## Reporting a vulnerability

Open a private security advisory on GitHub (Security → Advisories → Report a vulnerability) or e-mail the maintainer through the GitHub profile. Please do not open a public issue. You will get an answer within 7 days.

## What the server does

- Passwords: bcrypt (12 rounds). Session tokens: 32 random bytes, stored as SHA-256 hashes, 90-day expiry, revocable per device or all at once.
- Recovery codes: 80 bits of entropy, shown once, stored hashed, single use. A reset with the recovery code opens a session without the second factor: the code acts as a backup code, so keep it as safe as the authenticator.
- Brute force: per-e-mail lockout after 5 failures (1 min doubling up to 24 h), plus IP rate limiting on `/auth/*`.
- Input validation with zod on every route, `helmet` headers, strict CORS, 2 MB body limit.
- Secrets that belong to the device (gist token, Claude key) are stripped if they ever reach the server.
- E-mail confirmation: single-use link, 32 random bytes stored as a SHA-256 hash, 48-hour expiry, resend limited to one per minute. Groups and referral rewards require a confirmed address.
- Payments (Stripe): card data never reaches the server. The webhook reads the raw request body and verifies Stripe's HMAC-SHA256 signature (constant-time comparison, 5-minute tolerance) before doing anything; every event id is applied once; Stripe error details are never returned to clients. Paid Pro is stored server-side (`pro_until`).
- Backups: `npm run backup` writes an AES-256-GCM encrypted file (key derived with scrypt from a passphrase); a wrong passphrase or any tampering is rejected. See `docs/BACKUP.md`.
- Error reports: anonymous (no account id, no address), size-limited, rate limited, deleted after 30 days; the summary route is hidden without a secret token.
- Dependencies audited in CI (`npm audit --audit-level=high`) and kept current by Dependabot.

## What the server cannot see

With end-to-end encryption enabled in the app, habits, tasks, notes and moods are encrypted on the device (AES-256-GCM, key wrapped by the password and by the recovery code). The server only receives a small plaintext digest: reminder times with habit names, the day's done/total counters and the best streak, which is what push reminders and the buddy challenge need.
