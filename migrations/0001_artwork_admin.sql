CREATE TABLE catalog_meta (id INTEGER PRIMARY KEY CHECK(id = 1), currency TEXT NOT NULL);
CREATE TABLE artworks (
  file TEXT PRIMARY KEY,
  document TEXT NOT NULL CHECK(json_valid(document)),
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE artwork_history (
  id INTEGER PRIMARY KEY,
  file TEXT NOT NULL,
  document TEXT NOT NULL,
  revision INTEGER NOT NULL,
  changed_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TRIGGER artwork_before_update BEFORE UPDATE OF document ON artworks
BEGIN
  INSERT INTO artwork_history(file, document, revision) VALUES (OLD.file, OLD.document, OLD.revision);
END;
CREATE TABLE admin_identity (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  setup_hash TEXT,
  setup_expires INTEGER,
  secret TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  last_step INTEGER NOT NULL DEFAULT -1
);
CREATE TABLE admin_sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE admin_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
