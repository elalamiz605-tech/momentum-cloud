-- Anonymous technical error reports from the app (opt-out). No user id, no IP, no e-mail.
CREATE TABLE IF NOT EXISTS client_errors (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  message    text NOT NULL,
  source     text NOT NULL DEFAULT '',
  stack      text NOT NULL DEFAULT '',
  route      text NOT NULL DEFAULT '',
  version    text NOT NULL DEFAULT '',
  agent      text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS client_errors_at ON client_errors (at);
