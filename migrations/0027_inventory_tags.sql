-- Serial tag pictures: kept privately (never listing photos, never posted) and read by Claude for the serial.
CREATE TABLE inventory_tags (
  id           TEXT PRIMARY KEY,
  r2_key       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  serial       TEXT NOT NULL DEFAULT '',
  confident    INTEGER NOT NULL DEFAULT 0,
  lot          TEXT NOT NULL DEFAULT '',          -- the lot it was uploaded under (helps match)
  item_id      TEXT REFERENCES inventory(id) ON DELETE SET NULL,  -- the building it belongs to; NULL = waiting in the tray
  error        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_inventory_tags_item ON inventory_tags(item_id);
