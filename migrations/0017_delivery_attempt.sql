-- Delivery attempt: the driver couldn't deliver. Bills $50, pays the driver nothing, and the job goes back to the pipeline.
ALTER TABLE jobs ADD COLUMN attempt_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN planned_job_type TEXT;   -- what the job was before the driver marked it a delivery attempt
ALTER TABLE jobs ADD COLUMN reattempt_of TEXT;       -- the attempt this pipeline job was re-created from
INSERT OR IGNORE INTO settings (key, value) VALUES ('deliveryAttemptCents', '5000');
