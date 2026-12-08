CREATE TABLE artwork_sale_updates (
  file TEXT PRIMARY KEY REFERENCES artworks(file),
  id TEXT NOT NULL,
  price TEXT NOT NULL CHECK (json_valid(price)),
  status TEXT NOT NULL CHECK (status IN ('available', 'sold', 'reserved', 'unavailable')),
  owner TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0
);
