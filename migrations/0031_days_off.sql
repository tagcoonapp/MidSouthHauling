-- Days with no hauling (holidays etc.): blacked out on the calendar with a note like "Christmas".
CREATE TABLE days_off (
  date       TEXT PRIMARY KEY,               -- YYYY-MM-DD
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
