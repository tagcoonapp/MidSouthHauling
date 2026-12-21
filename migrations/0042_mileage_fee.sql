-- Mileage fee ($4.50 a mile over 50) on far deliveries; 1 = the scheduler removed it for this job.
ALTER TABLE jobs ADD COLUMN mileage_fee_off INTEGER NOT NULL DEFAULT 0;
