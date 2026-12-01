-- Team hauls: a second driver on the same job. One job, one expense; either driver can submit the photos.
ALTER TABLE jobs ADD COLUMN helper_driver_id TEXT REFERENCES users(id);
CREATE INDEX jobs_helper ON jobs(helper_driver_id, scheduled_date);
