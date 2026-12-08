ALTER TABLE catalog_meta ADD COLUMN gallery_order TEXT CHECK(gallery_order IS NULL OR json_valid(gallery_order));
ALTER TABLE catalog_meta ADD COLUMN gallery_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE catalog_meta ADD COLUMN featured_order TEXT CHECK(featured_order IS NULL OR json_valid(featured_order));
ALTER TABLE catalog_meta ADD COLUMN featured_revision INTEGER NOT NULL DEFAULT 1;
CREATE TABLE catalog_layout_history (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL,
  document TEXT,
  revision INTEGER NOT NULL,
  changed_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TRIGGER gallery_layout_history BEFORE UPDATE OF gallery_order ON catalog_meta
BEGIN
  INSERT INTO catalog_layout_history(scope,document,revision) VALUES('gallery',OLD.gallery_order,OLD.gallery_revision);
END;
CREATE TRIGGER featured_layout_history BEFORE UPDATE OF featured_order ON catalog_meta
BEGIN
  INSERT INTO catalog_layout_history(scope,document,revision) VALUES('featured',OLD.featured_order,OLD.featured_revision);
END;
