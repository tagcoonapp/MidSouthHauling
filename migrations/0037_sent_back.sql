-- Sent back to the driver by the scheduler: why, and when. Cleared when they resubmit.
ALTER TABLE jobs ADD COLUMN sent_back_at TEXT;
ALTER TABLE jobs ADD COLUMN sent_back_reason TEXT NOT NULL DEFAULT '';
