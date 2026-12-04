-- DEF (diesel exhaust fluid) receipts: no fuel gallons, kept out of mpg and price-per-gallon math.
ALTER TABLE fuel_receipts ADD COLUMN is_def INTEGER NOT NULL DEFAULT 0;
