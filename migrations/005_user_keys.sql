-- End-to-end encryption: the data key never reaches the server in clear. It is stored
-- wrapped twice: by a key derived from the password and by one derived from the recovery code.
CREATE TABLE IF NOT EXISTS user_keys (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  salt       text NOT NULL,
  kdf        jsonb NOT NULL,
  pw_wrap    jsonb NOT NULL,
  rc_wrap    jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
