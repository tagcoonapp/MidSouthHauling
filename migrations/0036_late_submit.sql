-- A job that rolled back to the pipeline unsubmitted remembers its driver(s): they get 48 hours to still send it in,
-- and an urgent banner until it's sent or they say they didn't do it.
ALTER TABLE jobs ADD COLUMN missed_driver_id TEXT;
ALTER TABLE jobs ADD COLUMN missed_helper_id TEXT;
ALTER TABLE jobs ADD COLUMN missed_at TEXT;
ALTER TABLE jobs ADD COLUMN missed_dismissed_at TEXT;
-- Jobs already rolled back: read the driver and time from the history entry.
UPDATE jobs SET
  missed_driver_id = (SELECT u.id FROM job_events e JOIN users u ON e.detail LIKE 'Not submitted on % (' || u.name || ')%'
                      WHERE e.job_id = jobs.id ORDER BY e.created_at DESC LIMIT 1),
  missed_at = (SELECT e.created_at FROM job_events e WHERE e.job_id = jobs.id AND e.detail LIKE 'Not submitted on %' ORDER BY e.created_at DESC LIMIT 1)
WHERE stage = 'pipeline' AND missed_date >= date('now', '-3 days');
