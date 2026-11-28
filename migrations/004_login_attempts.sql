-- Per-account brute-force protection: failures are counted by e-mail (known or not),
-- and the account is locked for a growing delay after repeated failures.
CREATE TABLE IF NOT EXISTS login_attempts (
  email        text PRIMARY KEY,
  failures     integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
