-- New or used: sets the rent-to-own fee ($300 new / $150 used) in the monthly payment. Repos come in as used.
ALTER TABLE inventory ADD COLUMN condition TEXT NOT NULL DEFAULT 'new';
