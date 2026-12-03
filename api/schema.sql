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
-- New usernames per IP address per day (spam brake).
CREATE TABLE IF NOT EXISTS reg_count (ip TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (ip, day));
