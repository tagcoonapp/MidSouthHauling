-- Road miles from a New/Used building's lot to the customer, worked out once per address; deliveries over 50 miles
-- are flagged to the scheduler until "Got it".
ALTER TABLE jobs ADD COLUMN delivery_miles REAL;
ALTER TABLE jobs ADD COLUMN delivery_miles_key TEXT;
ALTER TABLE jobs ADD COLUMN far_seen_at TEXT;
