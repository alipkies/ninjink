-- Ninjink leaderboard (Cloudflare D1). Apply with tools/api_deploy.py.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,            -- as typed, shown on boards
  name_lc TEXT NOT NULL UNIQUE,  -- lowercase, for "is it taken"
  key_hash TEXT NOT NULL UNIQUE, -- SHA-256 of the browser's secret key (the key itself is never stored)
  created TEXT NOT NULL DEFAULT (datetime('now'))
);
-- One best time per player, level and board. board 0 = fastest, 1 = fastest with all gold.
CREATE TABLE IF NOT EXISTS scores (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level TEXT NOT NULL,           -- 8-hex fingerprint of the level's map (changes if the map changes)
  board INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, level, board)
);
CREATE INDEX IF NOT EXISTS scores_board ON scores(level, board, ms);
-- Daily counters (spam brakes): "ip" holds a counter name, e.g. reg:<hash of the IP and the day>. Kept 2 days.
CREATE TABLE IF NOT EXISTS reg_count (ip TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (ip, day));

-- Stage 2. Every device signed in to a name has its own key (users.key_hash is the first one).
CREATE TABLE IF NOT EXISTS keys (
  key_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS keys_user ON keys(user_id);
-- Names kept before stage 2 had only users.key_hash. Safe to run again.
INSERT OR IGNORE INTO keys (key_hash, user_id, created) SELECT key_hash, id, created FROM users;
-- How a name is kept: kind 'email' or 'google'; ref = HMAC(PEPPER, kind:address-or-google-id). One of each per name.
CREATE TABLE IF NOT EXISTS logins (
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (kind, ref)
);
CREATE INDEX IF NOT EXISTS logins_user ON logins(user_id);
-- Email codes waiting to be typed: 10 minutes, 5 tries. Only a hash of the code is kept.
CREATE TABLE IF NOT EXISTS email_codes (
  ref TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0
);
