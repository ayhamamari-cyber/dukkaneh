-- Control plane: one database for the whole platform. Holds which stores exist and
-- which shard (tenant database) each store lives in, plus members, rate limits, audit.
CREATE TABLE IF NOT EXISTS stores (
  id          TEXT PRIMARY KEY,                 -- stable store_id, e.g. "st_dukkaneh"
  slug        TEXT NOT NULL UNIQUE,             -- used in URLs: /api/s/<slug>/...
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  shard       TEXT NOT NULL DEFAULT 'SHARD_0',  -- name of the D1 binding holding this store's data
  plan        TEXT NOT NULL DEFAULT 'trial',
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS store_domains (
  domain    TEXT PRIMARY KEY,
  store_id  TEXT NOT NULL REFERENCES stores(id)
);
CREATE TABLE IF NOT EXISTS store_members (
  store_id  TEXT NOT NULL REFERENCES stores(id),
  email     TEXT NOT NULL,                      -- lower-case, must be a verified Firebase email
  role      TEXT NOT NULL CHECK (role IN ('owner','manager','staff')),
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (store_id, email)
);
CREATE INDEX IF NOT EXISTS idx_members_email ON store_members(email);
CREATE TABLE IF NOT EXISTS rate_limits (
  key  TEXT PRIMARY KEY,
  win  INTEGER NOT NULL,
  n    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     INTEGER NOT NULL,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS schema_version (name TEXT PRIMARY KEY, v INTEGER NOT NULL);
