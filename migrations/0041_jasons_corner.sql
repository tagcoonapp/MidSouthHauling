-- Jason's Corner: a message board for the office (scheduler and owners). Unread counts are per person.
CREATE TABLE corner_messages (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX corner_messages_time ON corner_messages(created_at);
CREATE TABLE corner_reads (
  user_id      TEXT PRIMARY KEY REFERENCES users(id),
  last_seen_at TEXT NOT NULL
);
