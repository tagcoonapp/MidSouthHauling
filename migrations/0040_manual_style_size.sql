-- Buildings without a serial: style (retail sheet code), size and model year typed in, so the price fills in from the sheet.
ALTER TABLE inventory ADD COLUMN manual_style TEXT NOT NULL DEFAULT '';
ALTER TABLE inventory ADD COLUMN manual_size TEXT NOT NULL DEFAULT '';
ALTER TABLE inventory ADD COLUMN manual_year TEXT NOT NULL DEFAULT '';
