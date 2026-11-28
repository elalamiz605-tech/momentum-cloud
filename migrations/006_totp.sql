-- Two-factor authentication (TOTP, RFC 6238): secret stored for the account, last accepted
-- counter kept so a code can never be replayed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last bigint NOT NULL DEFAULT 0;
