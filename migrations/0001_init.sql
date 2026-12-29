CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  username   TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL
);

CREATE TABLE credentials (
  id           TEXT PRIMARY KEY,               -- base64url credential id
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   BLOB NOT NULL,                  -- COSE public key
  counter      INTEGER NOT NULL,
  transports   TEXT NOT NULL DEFAULT '[]',     -- JSON array
  backed_up    INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX credentials_by_user ON credentials(user_id);
