-- Driver pay: amounts typed by hand, payouts (weekly every Friday 11:59 PM, or marked paid by hand), payment history.
ALTER TABLE jobs ADD COLUMN pay_override_cents INTEGER;
ALTER TABLE jobs ADD COLUMN payout_id TEXT;

CREATE TABLE payouts (
  id          TEXT PRIMARY KEY,
  driver_id   TEXT NOT NULL REFERENCES users(id),
  period_end  TEXT NOT NULL,               -- the Friday the pay week ended (or the day it was marked paid)
  paid_at     TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('weekly', 'manual')),
  created_by  TEXT REFERENCES users(id)    -- NULL for the automatic Friday payout
);
CREATE INDEX payouts_paid_at ON payouts(paid_at);
CREATE INDEX jobs_payout ON jobs(payout_id);

-- One row per Friday cutoff that has run, so it runs exactly once.
CREATE TABLE pay_runs (period_end TEXT PRIMARY KEY, ran_at TEXT NOT NULL);

-- Pay already marked paid becomes history: one payout per driver per day it was marked.
INSERT INTO payouts (id, driver_id, period_end, paid_at, kind)
  SELECT lower(hex(randomblob(16))), driver_id, substr(pay_paid_at, 1, 10), MIN(pay_paid_at), 'manual'
  FROM jobs WHERE pay_paid_at IS NOT NULL AND driver_id IS NOT NULL
  GROUP BY driver_id, substr(pay_paid_at, 1, 10);
UPDATE jobs SET payout_id = (SELECT p.id FROM payouts p WHERE p.driver_id = jobs.driver_id AND p.period_end = substr(jobs.pay_paid_at, 1, 10))
  WHERE pay_paid_at IS NOT NULL AND driver_id IS NOT NULL;

-- Weeks before this feature already passed: the first automatic payout is Friday, December 11, 2026.
INSERT INTO pay_runs (period_end, ran_at) VALUES ('2026-12-04', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
