-- Driver cell numbers (for the 6 PM "send your pictures" text) and whether the scheduler has seen a missed-job alert.
ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN missed_seen_at TEXT;
UPDATE jobs SET missed_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE missed_date IS NOT NULL;
CREATE TABLE driver_reminders (driver_id TEXT NOT NULL, date TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (driver_id, date));
