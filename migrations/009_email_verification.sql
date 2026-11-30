-- E-mail verification. Accounts created before this migration are grandfathered (verified at creation).
-- Referral days are credited when the referred account verifies, so fake accounts earn nothing.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL;

CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS email_tokens_user ON email_tokens (user_id, kind);

ALTER TABLE referrals ADD COLUMN IF NOT EXISTS credited boolean NOT NULL DEFAULT true;
