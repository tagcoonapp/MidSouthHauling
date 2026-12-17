-- The NetSuite task number, for jobs added from a forwarded "task assigned to you" email (so a task is only added once).
ALTER TABLE jobs ADD COLUMN netsuite_task_id TEXT;
CREATE UNIQUE INDEX jobs_netsuite_task ON jobs(netsuite_task_id) WHERE netsuite_task_id IS NOT NULL;
