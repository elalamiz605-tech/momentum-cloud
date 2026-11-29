-- Referrals and Pro entitlement: every account gets a 6-letter code; a new account created with a
-- friend's code links the two. 5 referred friends = 30 days of Pro for the referrer; the friend gets 7 days.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ref_code text UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pro_until timestamptz;

CREATE TABLE IF NOT EXISTS referrals (
  referrer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (referred_id)
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals (referrer_id);
