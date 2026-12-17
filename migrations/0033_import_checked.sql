-- When a NetSuite import last looked this job up in full (record + paperwork). After that, daily imports skip opening it.
ALTER TABLE jobs ADD COLUMN import_checked_at TEXT;
UPDATE jobs SET import_checked_at = created_at WHERE source = 'netsuite';
