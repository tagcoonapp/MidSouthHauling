-- Cash balances: the driver ticks "I collected it in cash" on a banner, then the scheduler / Jeff confirm the cash came in.
ALTER TABLE jobs ADD COLUMN collect_ack TEXT;            -- 'cash' (needs confirming) or 'noncash' (check/card, no record)
ALTER TABLE jobs ADD COLUMN collect_ack_at TEXT;
ALTER TABLE jobs ADD COLUMN collect_ack_by TEXT REFERENCES users(id);
ALTER TABLE jobs ADD COLUMN collect_confirmed_at TEXT;
ALTER TABLE jobs ADD COLUMN collect_confirmed_by TEXT REFERENCES users(id);

-- Who confirms cash collections (the scheduler and Jeff to start; changeable on the Team page).
ALTER TABLE users ADD COLUMN confirms_collections INTEGER NOT NULL DEFAULT 0;
UPDATE users SET confirms_collections = 1 WHERE role = 'scheduler' OR username = 'bamamanjeff';
