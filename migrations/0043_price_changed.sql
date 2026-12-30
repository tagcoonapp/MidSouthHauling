-- The building's price changed (e.g. a new retail sheet) after it was posted: update Sheds of Anniston and the Facebook draft.
ALTER TABLE inventory ADD COLUMN price_changed_at TEXT;
