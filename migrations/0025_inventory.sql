-- Buildings for sale on Brett's lots (Hollis, Piedmont, Glencoe, Anniston), listed on shedsofanniston.com and Facebook.
CREATE TABLE inventory (
  id             TEXT PRIMARY KEY,
  serial         TEXT NOT NULL DEFAULT '',
  lot            TEXT NOT NULL DEFAULT '',     -- hollis | piedmont | glencoe | anniston
  details        TEXT NOT NULL DEFAULT '',     -- color, roof, options… (Brett's notes, used to write the listing)
  price_cents    INTEGER,
  title          TEXT NOT NULL DEFAULT '',
  description    TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'available',  -- available | delivered | archived
  soa_status     TEXT NOT NULL DEFAULT 'none',       -- none | posted | remove | removed
  soa_url        TEXT NOT NULL DEFAULT '',
  soa_post_id    INTEGER,
  soa_error      TEXT NOT NULL DEFAULT '',
  fb_status      TEXT NOT NULL DEFAULT 'none',       -- none | draft | posted
  fb_at          TEXT,                               -- when the FB draft was made / Brett posted it (old listings get redone)
  delivered_job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  delivered_at   TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_inventory_status ON inventory(status);
CREATE INDEX idx_inventory_serial ON inventory(serial);
CREATE TABLE inventory_photos (
  id           TEXT PRIMARY KEY,
  item_id      TEXT NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  r2_key       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  sort         INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_inventory_photos_item ON inventory_photos(item_id, sort);

-- Inventory tab besides the scheduler: 1 = look only (Jeff, to grab a serial), 2 = add & edit (Brett's test account on his phone).
ALTER TABLE users ADD COLUMN sees_inventory INTEGER NOT NULL DEFAULT 0;
UPDATE users SET sees_inventory = 1 WHERE username = 'bamamanjeff';
UPDATE users SET sees_inventory = 2 WHERE username = 'test';
