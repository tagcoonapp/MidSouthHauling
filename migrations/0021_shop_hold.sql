-- Shop builds (from the Toccoa, South Fulton or Mize shops) wait on the Shop builds tab until someone marks them at Moody.
ALTER TABLE jobs ADD COLUMN shop_hold INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN at_moody_at TEXT;
ALTER TABLE jobs ADD COLUMN at_moody_by TEXT REFERENCES users(id);
ALTER TABLE jobs ADD COLUMN at_moody_from TEXT; -- the name before it was renamed, for undo

-- Shop builds already in the pipeline whose name still says a shop lot haven't been marked at Moody yet.
UPDATE jobs SET shop_hold = 1
WHERE stage = 'pipeline' AND job_type NOT IN ('repo', 'attempted_repo', 'private_move', 'inv_haul')
  AND instr(customer_name, '|') > 0
  AND (lower(substr(customer_name, instr(customer_name, '|'))) LIKE '%mize%'
    OR lower(substr(customer_name, instr(customer_name, '|'))) LIKE '%south%fulton%'
    OR lower(substr(customer_name, instr(customer_name, '|'))) LIKE '%toccoa%');
