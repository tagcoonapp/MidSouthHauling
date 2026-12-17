-- Scheduling notes can carry a reminder date: that morning the office phone gets a text and the note shows on the Schedule page.
ALTER TABLE scheduling_notes ADD COLUMN remind_on TEXT;     -- YYYY-MM-DD
ALTER TABLE scheduling_notes ADD COLUMN reminded_at TEXT;   -- when the text went out
CREATE INDEX scheduling_notes_remind ON scheduling_notes(remind_on) WHERE remind_on IS NOT NULL;
