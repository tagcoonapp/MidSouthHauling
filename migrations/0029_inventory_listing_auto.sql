-- 1 = the listing was written by Claude and hasn't been edited by hand, so it's rewritten when the serial/price changes.
ALTER TABLE inventory ADD COLUMN listing_auto INTEGER NOT NULL DEFAULT 0;
