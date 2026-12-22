CREATE TABLE events (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  received INTEGER NOT NULL,
  kind TEXT NOT NULL,
  session TEXT NOT NULL,
  prompt TEXT NOT NULL,
  model TEXT NOT NULL,
  tool TEXT NOT NULL,
  cost REAL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_create INTEGER NOT NULL,
  success INTEGER
);
CREATE INDEX events_time ON events(ts);
CREATE INDEX events_session_time ON events(session, ts);

CREATE TABLE titles (session TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL);
CREATE TABLE auth_sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE gates (key TEXT PRIMARY KEY, until_ts INTEGER NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value REAL NOT NULL);
INSERT INTO settings VALUES ('hourly_threshold', 10);
CREATE TABLE alerts (key TEXT PRIMARY KEY, ts INTEGER NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE imports (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL);
