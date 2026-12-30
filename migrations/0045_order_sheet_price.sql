-- Snapshot of the retail sheet price and new/used when the order was sent (RTO Streamline wants the sheet price).
ALTER TABLE orders ADD COLUMN sheet_cents INTEGER;
ALTER TABLE orders ADD COLUMN condition TEXT NOT NULL DEFAULT '';
