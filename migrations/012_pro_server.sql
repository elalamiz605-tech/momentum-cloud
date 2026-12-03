-- Pro checked by the server: the 7-day trial (once per account) and activation codes (once in total).
ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_used_at timestamptz;

CREATE TABLE IF NOT EXISTS pro_codes_used (
  hash     text PRIMARY KEY,
  user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  used_at  timestamptz NOT NULL DEFAULT now()
);
