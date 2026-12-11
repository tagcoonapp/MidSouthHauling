-- Team hauls: the second driver's pay share, tracked like the main driver's (pay columns on jobs).
CREATE TABLE helper_pay (
  job_id             TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  pay_paid_at        TEXT,
  pay_cents          INTEGER,
  pay_basis          TEXT,
  pay_override_cents INTEGER,
  payout_id          TEXT
);
CREATE INDEX helper_pay_payout ON helper_pay(payout_id);
