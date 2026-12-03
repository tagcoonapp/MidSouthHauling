-- Private move quote requests from the public website (midsouthsheds.com).
CREATE TABLE move_inquiries (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  phone            TEXT NOT NULL,
  email            TEXT NOT NULL DEFAULT '',
  pickup_address   TEXT NOT NULL,
  dropoff_address  TEXT NOT NULL,
  building_width   INTEGER,
  building_length  INTEGER,
  building_style   TEXT NOT NULL DEFAULT '',
  sitting_on       TEXT NOT NULL DEFAULT '',
  access_notes     TEXT NOT NULL DEFAULT '',
  preferred_date   TEXT,
  notes            TEXT NOT NULL DEFAULT '',
  heard_from       TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'quoted', 'booked', 'declined')),
  quote_cents      INTEGER,
  office_notes     TEXT NOT NULL DEFAULT '',
  job_id           TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX move_inquiries_status ON move_inquiries(status, created_at);

CREATE TABLE inquiry_photos (
  id           TEXT PRIMARY KEY,
  inquiry_id   TEXT NOT NULL REFERENCES move_inquiries(id) ON DELETE CASCADE,
  r2_key       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX inquiry_photos_inquiry ON inquiry_photos(inquiry_id);
