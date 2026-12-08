CREATE TABLE admin_devices (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
-- Existing sessions predate browser pairing and must not survive this migration.
DELETE FROM admin_sessions;
