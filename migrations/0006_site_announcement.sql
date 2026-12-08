CREATE TABLE site_announcement (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  message TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  background_color TEXT NOT NULL DEFAULT '#256449',
  revision INTEGER NOT NULL DEFAULT 1
);

INSERT INTO site_announcement (id) VALUES (1);
