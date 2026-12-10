-- Price typed by Brett (1) instead of the automatic retail sheet price minus the discount (0).
ALTER TABLE inventory ADD COLUMN price_manual INTEGER NOT NULL DEFAULT 0;
