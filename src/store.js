import { DatabaseSync } from 'node:sqlite';

const DELIVERY_LEASE = 120_000;
const RETRY_DELAY = 30_000;
const EDITABLE_REMINDER = `id = ? AND userId = ? AND channelId = ? AND state = 'pending'
  AND (leaseUntil IS NULL OR leaseUntil <= ?)`;

export function openReminders(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      channelId TEXT NOT NULL,
      body TEXT NOT NULL,
      dueAt INTEGER NOT NULL,
      nextAttempt INTEGER NOT NULL,
      leaseUntil INTEGER,
      state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'sent', 'cancelled'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS reminders_queue
      ON reminders (nextAttempt, dueAt) WHERE state = 'pending';
    CREATE TABLE IF NOT EXISTS gemini_requests (
      messageId TEXT PRIMARY KEY
    ) STRICT;
  `);

  const insert = db.prepare(`
    INSERT INTO reminders (id, userId, channelId, body, dueAt, nextAttempt)
    VALUES ($id, $userId, $channelId, $body, $dueAt, $dueAt)
    ON CONFLICT(id) DO NOTHING
  `);
  const claimGeminiRequest = db.prepare(`
    INSERT INTO gemini_requests (messageId)
    SELECT ? WHERE NOT EXISTS (SELECT 1 FROM reminders WHERE id = ?)
    ON CONFLICT(messageId) DO NOTHING
  `);
  const claim = db.prepare(`
    UPDATE reminders SET leaseUntil = ?
    WHERE id = (
      SELECT id FROM reminders
      WHERE state = 'pending' AND nextAttempt <= ?
        AND (leaseUntil IS NULL OR leaseUntil <= ?)
      ORDER BY nextAttempt, dueAt LIMIT 1
    )
    RETURNING id, userId, channelId, body, dueAt, leaseUntil
  `);
  const cancel = db.prepare(`
    UPDATE reminders SET state = 'cancelled', leaseUntil = NULL, body = ''
    WHERE ${EDITABLE_REMINDER}
  `);
  const getEditable = db.prepare(`SELECT dueAt, body FROM reminders WHERE ${EDITABLE_REMINDER}`);
  const edit = db.prepare(`
    UPDATE reminders SET dueAt = ?, body = ?, nextAttempt = ?, leaseUntil = NULL
    WHERE ${EDITABLE_REMINDER}
  `);
  const finish = db.prepare(`
    UPDATE reminders SET state = 'sent', leaseUntil = NULL, body = ''
    WHERE id = ? AND leaseUntil = ?
  `);
  const retry = db.prepare(`
    UPDATE reminders SET nextAttempt = ?, leaseUntil = NULL
    WHERE id = ? AND leaseUntil = ?
  `);

  return {
    add: reminder => insert.run(reminder).changes === 1,
    claimGeminiRequest: id => claimGeminiRequest.run(id, id).changes === 1,
    claim: now => claim.get(now + DELIVERY_LEASE, now, now),
    cancel: (id, userId, channelId, now) => cancel.run(id, userId, channelId, now).changes === 1,
    getEditable: (id, userId, channelId, now) => getEditable.get(id, userId, channelId, now),
    edit: (id, userId, channelId, now, { dueAt, body }) =>
      edit.run(dueAt, body, dueAt, id, userId, channelId, now).changes === 1,
    finish: ({ id, leaseUntil }) => finish.run(id, leaseUntil),
    retry: ({ id, leaseUntil }, now) => retry.run(now + RETRY_DELAY, id, leaseUntil),
    close: () => db.close(),
  };
}
