-- Recovery code (shown once at sign-up, stored hashed) to reset a forgotten password without e-mail.
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_hash text;
