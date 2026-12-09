-- Customer "we got your order" email + text when a (non-repo) task comes in.
ALTER TABLE jobs ADD COLUMN email TEXT NOT NULL DEFAULT '';
CREATE TABLE customer_messages (
  id         TEXT PRIMARY KEY,
  job_id     TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  channel    TEXT NOT NULL,          -- 'email' | 'sms'
  to_addr    TEXT NOT NULL,
  status     TEXT NOT NULL,          -- 'sent' | 'failed'
  detail     TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  sent_by    TEXT,                   -- user who pressed Send (NULL = automatic)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_customer_messages_job ON customer_messages(job_id);
CREATE INDEX idx_customer_messages_created ON customer_messages(created_at);
INSERT OR IGNORE INTO settings (key, value) VALUES ('notifyEmail', '1'), ('notifySms', '1');
-- Only tasks that come in from now on get messaged (older customers already got the office's text).
INSERT OR IGNORE INTO settings (key, value) VALUES ('notifyStart', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
