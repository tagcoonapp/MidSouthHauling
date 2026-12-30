-- Phone notifications (Web Push) to the home-screen app. One row per phone/browser that turned them on.
CREATE TABLE push_subscriptions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  device     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_ok_at TEXT
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);
-- Who gets a notification for every new building order: Brett Key and his test account.
ALTER TABLE users ADD COLUMN push_orders INTEGER NOT NULL DEFAULT 0;
UPDATE users SET push_orders = 1 WHERE username IN ('kingsizedkey', 'test');
