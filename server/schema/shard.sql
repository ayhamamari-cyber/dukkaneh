-- Tenant data. A shard database can hold many stores; every table is keyed by store_id
-- and every query in src/ goes through the tenant layer that binds store_id.
-- Money is stored in agorot (integer, 1 ₪ = 100) so totals never drift.

CREATE TABLE IF NOT EXISTS products (
  store_id    TEXT NOT NULL,
  id          TEXT NOT NULL,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  unit        TEXT NOT NULL,
  price       INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),     -- 0 = not priced yet (not for sale)
  old_price   INTEGER CHECK (old_price IS NULL OR old_price >= 0),
  on_sale     INTEGER NOT NULL DEFAULT 0,
  week_deal   INTEGER NOT NULL DEFAULT 0,
  top         INTEGER NOT NULL DEFAULT 0,
  is_new      INTEGER NOT NULL DEFAULT 0,
  oos         INTEGER NOT NULL DEFAULT 0,                         -- manually marked unavailable
  bundle_qty  INTEGER CHECK (bundle_qty IS NULL OR bundle_qty >= 2),
  bundle_price INTEGER CHECK (bundle_price IS NULL OR bundle_price > 0),
  stock       REAL CHECK (stock IS NULL OR stock >= 0),           -- NULL = stock not tracked
  emoji       TEXT,
  img         TEXT,
  imgs        TEXT,                                               -- JSON array
  brand       TEXT,
  descr       TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  version     INTEGER NOT NULL DEFAULT 1,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id, active, sort);

CREATE TABLE IF NOT EXISTS store_config (
  store_id        TEXT PRIMARY KEY,
  cfg             TEXT NOT NULL,             -- JSON: fee, freeOver, minOrder, slots, hours...
  catalog_version INTEGER NOT NULL DEFAULT 1,
  stock_version   INTEGER NOT NULL DEFAULT 0,   -- bumped when stock moves (orders, cancels, adjustments)
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS coupons (
  store_id  TEXT NOT NULL,
  code      TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('pct','amt','ship')),
  value     INTEGER NOT NULL DEFAULT 0,      -- pct: percent; amt: agorot; ship: 0
  min_total INTEGER,                         -- agorot
  max_disc  INTEGER,                         -- agorot (pct cap)
  public    INTEGER NOT NULL DEFAULT 0,      -- shown on the offers page
  descr     TEXT,
  active    INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  PRIMARY KEY (store_id, code)
);

CREATE TABLE IF NOT EXISTS order_counters (
  store_id TEXT PRIMARY KEY,
  last_no  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  store_id    TEXT NOT NULL,
  id          TEXT NOT NULL,                 -- unguessable token the customer uses to track
  no          INTEGER NOT NULL,              -- per-store sequential number shown as DK-<no>
  idem_key    TEXT NOT NULL,                 -- client-generated; makes retries safe
  source      TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','manual','import')),
  status      TEXT NOT NULL CHECK (status IN ('new','accepted','preparing','ready','out','completed','cancelled')),
  ship_mode   TEXT NOT NULL CHECK (ship_mode IN ('d','p')),
  slot        TEXT,
  eta         TEXT,
  pay         TEXT NOT NULL,
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL,
  addr        TEXT,
  notes       TEXT,
  extras      TEXT,                          -- JSON: bags, callBefore, leaveDoor, subPref, marketing
  subtotal    INTEGER NOT NULL,              -- before discounts
  discount    INTEGER NOT NULL,              -- sale/bundle savings
  coupon_code TEXT,
  coupon_disc INTEGER NOT NULL DEFAULT 0,
  delivery    INTEGER,                       -- NULL = to be agreed
  total       INTEGER NOT NULL,
  cancel_req  INTEGER NOT NULL DEFAULT 0,
  note        TEXT,                          -- latest note from the shop to the customer
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  legacy_no   TEXT,                          -- order number from the old system (e.g. DK-1220-4474)
  PRIMARY KEY (store_id, id),
  UNIQUE (store_id, no),
  UNIQUE (store_id, idem_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_store_time ON orders(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_updated ON orders(store_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(store_id, phone, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  store_id    TEXT NOT NULL,
  order_id    TEXT NOT NULL,
  line        INTEGER NOT NULL,
  product_id  TEXT NOT NULL,
  name        TEXT NOT NULL,                 -- snapshot at order time
  unit        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('qty','amount')),
  qty         REAL NOT NULL CHECK (qty > 0), -- units, or estimated units for amount lines
  amount      INTEGER,                       -- agorot, for "buy for ₪X" lines
  unit_price  INTEGER NOT NULL,              -- price at order time (agorot), NOT NULL is a guard
  line_total  INTEGER NOT NULL,
  regular     INTEGER NOT NULL,
  sub_pref    TEXT,
  stock_taken REAL NOT NULL DEFAULT 0,       -- how much stock this line reserved (returned on cancel)
  PRIMARY KEY (store_id, order_id, line)
);

CREATE TABLE IF NOT EXISTS order_events (
  store_id   TEXT NOT NULL,
  order_id   TEXT NOT NULL,
  at         INTEGER NOT NULL,
  from_st    TEXT,
  to_st      TEXT NOT NULL,
  actor      TEXT NOT NULL,
  note       TEXT,
  eta        TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(store_id, order_id, at);

CREATE TABLE IF NOT EXISTS images (
  store_id TEXT NOT NULL,
  sha      TEXT NOT NULL,
  mime     TEXT NOT NULL,
  data     BLOB NOT NULL,
  PRIMARY KEY (store_id, sha)
);

CREATE TABLE IF NOT EXISTS audit_log (
  store_id TEXT NOT NULL,
  at       INTEGER NOT NULL,
  actor    TEXT NOT NULL,
  action   TEXT NOT NULL,
  entity   TEXT,
  detail   TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_store ON audit_log(store_id, at DESC);

-- Guard table: a batch inserts (SELECT ...) here; a NULL fails NOT NULL and rolls the whole
-- batch back. This turns "zero rows matched" into an error, which plain UPDATEs never raise.
CREATE TABLE IF NOT EXISTS guard (ok INTEGER NOT NULL CHECK (ok = 1));

CREATE TABLE IF NOT EXISTS schema_version (name TEXT PRIMARY KEY, v INTEGER NOT NULL);
