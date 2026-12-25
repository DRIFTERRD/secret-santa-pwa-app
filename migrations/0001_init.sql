CREATE TABLE config(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE groups(id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, event_date TEXT NOT NULL,
  budget INTEGER, currency TEXT NOT NULL DEFAULT 'lei', place TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
  avoid_last INTEGER NOT NULL DEFAULT 1, round INTEGER NOT NULL DEFAULT 1, version TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE members(id TEXT PRIMARY KEY, group_id TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL, avatar TEXT NOT NULL,
  pin_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, sizes TEXT NOT NULL DEFAULT '',
  dislikes TEXT NOT NULL DEFAULT '', fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
  reset_hash TEXT, reset_until INTEGER, joined_at INTEGER NOT NULL, UNIQUE(group_id,name_key));
CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX sessions_m ON sessions(member_id);
CREATE TABLE exclusions(group_id TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(group_id,a,b));
CREATE TABLE last_year(group_id TEXT NOT NULL, giver_id TEXT NOT NULL, receiver_id TEXT NOT NULL, from_app INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(group_id,giver_id));
CREATE TABLE assignments(group_id TEXT NOT NULL, giver_id TEXT PRIMARY KEY, receiver_id TEXT NOT NULL UNIQUE, thread TEXT NOT NULL UNIQUE,
  revealed_at INTEGER, gift_status TEXT NOT NULL DEFAULT 'none', gift_note TEXT NOT NULL DEFAULT '', gift_spent INTEGER,
  santa_read INTEGER NOT NULL DEFAULT 0, receiver_read INTEGER NOT NULL DEFAULT 0, wish_ping INTEGER NOT NULL DEFAULT 0);
CREATE INDEX assignments_g ON assignments(group_id);
CREATE TABLE wishes(id TEXT PRIMARY KEY, member_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', price INTEGER,
  note TEXT NOT NULL DEFAULT '', top INTEGER NOT NULL DEFAULT 0, photo TEXT, created_at INTEGER NOT NULL);
CREATE INDEX wishes_m ON wishes(member_id);
CREATE TABLE photos(id TEXT PRIMARY KEY, member_id TEXT NOT NULL, data BLOB NOT NULL);
CREATE INDEX photos_m ON photos(member_id);
CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, from_santa INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX messages_t ON messages(thread);
CREATE TABLE guesses(member_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, guess_id TEXT NOT NULL);
CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX events_g ON events(group_id);
CREATE TABLE subs(endpoint TEXT NOT NULL, member_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(endpoint,member_id));
CREATE INDEX subs_m ON subs(member_id);
CREATE TABLE outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, member_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
CREATE TABLE reminders(group_id TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(group_id,kind));
CREATE TABLE limits(k TEXT PRIMARY KEY, n INTEGER NOT NULL);
