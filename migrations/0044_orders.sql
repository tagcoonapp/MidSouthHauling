-- Building order forms (cash, rent to own with a card, rent to own without a card), one link per building.
-- Sensitive answers (SSN, references, card code...) are stored encrypted in data_enc; uploaded pictures are encrypted in R2.
ALTER TABLE inventory ADD COLUMN order_token TEXT;
CREATE UNIQUE INDEX inventory_order_token ON inventory(order_token) WHERE order_token IS NOT NULL;
CREATE TABLE orders (
  id             TEXT PRIMARY KEY,
  item_id        TEXT REFERENCES inventory(id) ON DELETE SET NULL,
  form           TEXT NOT NULL CHECK (form IN ('cash', 'rto_card', 'rto')),
  status         TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'processed', 'canceled')),
  name           TEXT NOT NULL,
  email          TEXT NOT NULL DEFAULT '',
  phone          TEXT NOT NULL DEFAULT '',
  address        TEXT NOT NULL DEFAULT '',
  building       TEXT NOT NULL DEFAULT '',
  serial         TEXT NOT NULL DEFAULT '',
  lot            TEXT NOT NULL DEFAULT '',
  price_cents    INTEGER,
  down_cents     INTEGER,
  monthly_cents  INTEGER,
  pay_plan       TEXT NOT NULL DEFAULT '',
  data_enc       TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at   TEXT,
  card_deleted_at TEXT,
  rto_entered_at TEXT
);
CREATE INDEX orders_status ON orders(status, created_at);
CREATE TABLE order_files (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,          -- license, second_id, card, signature
  r2_key       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX order_files_order ON order_files(order_id);
