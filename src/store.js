import { DatabaseSync } from 'node:sqlite';

const DELIVERY_LEASE = 120_000;
const RETRY_DELAY = 30_000;
const RETENTION_PERIOD = 7 * 24 * 60 * 60 * 1000;
const EDITABLE_REMINDER = `id = ? AND userId = ? AND channelId = ? AND state = 'pending'
  AND (leaseUntil IS NULL OR leaseUntil <= ?)`;

function initializeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      channelId TEXT NOT NULL,
      body TEXT NOT NULL,
      dueAt INTEGER NOT NULL,
      nextAttempt INTEGER NOT NULL,
      leaseUntil INTEGER,
      state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'sent', 'cancelled')),
      completedAt INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS reminders_queue
      ON reminders (nextAttempt, dueAt) WHERE state = 'pending';
    CREATE TABLE IF NOT EXISTS gemini_requests (
      messageId TEXT PRIMARY KEY,
      requestedAt INTEGER NOT NULL
    ) STRICT;
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    const migratedAt = Date.now();
    const reminderColumns = db.prepare('PRAGMA table_info(reminders)').all();
    if (!reminderColumns.some(({ name }) => name === 'completedAt')) {
      db.exec('ALTER TABLE reminders ADD COLUMN completedAt INTEGER');
      db.prepare("UPDATE reminders SET completedAt = ? WHERE state IN ('sent', 'cancelled')").run(migratedAt);
    }
    const geminiColumns = db.prepare('PRAGMA table_info(gemini_requests)').all();
    if (!geminiColumns.some(({ name }) => name === 'requestedAt')) {
      db.exec('ALTER TABLE gemini_requests ADD COLUMN requestedAt INTEGER NOT NULL DEFAULT 0');
      db.prepare('UPDATE gemini_requests SET requestedAt = ?').run(migratedAt);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openReminders(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  initializeSchema(db);

  const insert = db.prepare(`
    INSERT INTO reminders (id, userId, channelId, body, dueAt, nextAttempt)
    VALUES ($id, $userId, $channelId, $body, $dueAt, $dueAt)
    ON CONFLICT(id) DO NOTHING
  `);
  const claimGeminiRequest = db.prepare(`
    INSERT INTO gemini_requests (messageId, requestedAt)
    SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM reminders WHERE id = ?)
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
    UPDATE reminders SET state = 'cancelled', leaseUntil = NULL, body = '', completedAt = ?
    WHERE ${EDITABLE_REMINDER}
  `);
  const getEditable = db.prepare(`SELECT dueAt, body FROM reminders WHERE ${EDITABLE_REMINDER}`);
  const edit = db.prepare(`
    UPDATE reminders SET dueAt = ?, body = ?, nextAttempt = ?, leaseUntil = NULL
    WHERE ${EDITABLE_REMINDER}
  `);
  const finish = db.prepare(`
    UPDATE reminders SET state = 'sent', leaseUntil = NULL, body = '', completedAt = ?
    WHERE id = ? AND leaseUntil = ?
  `);
  const retry = db.prepare(`
    UPDATE reminders SET nextAttempt = ?, leaseUntil = NULL
    WHERE id = ? AND leaseUntil = ?
  `);
  const deleteCompleted = db.prepare(`
    DELETE FROM reminders
    WHERE state IN ('sent', 'cancelled') AND completedAt <= ?
  `);
  const deleteGeminiRequests = db.prepare('DELETE FROM gemini_requests WHERE requestedAt <= ?');

  return {
    add: reminder => insert.run(reminder).changes === 1,
    claimGeminiRequest: (id, now = Date.now()) => claimGeminiRequest.run(id, now, id).changes === 1,
    claim: now => claim.get(now + DELIVERY_LEASE, now, now),
    cancel: (id, userId, channelId, now) => cancel.run(now, id, userId, channelId, now).changes === 1,
    getEditable: (id, userId, channelId, now) => getEditable.get(id, userId, channelId, now),
    edit: (id, userId, channelId, now, { dueAt, body }) =>
      edit.run(dueAt, body, dueAt, id, userId, channelId, now).changes === 1,
    finish: ({ id, leaseUntil }, now = Date.now()) => finish.run(now, id, leaseUntil),
    retry: ({ id, leaseUntil }, now) => retry.run(now + RETRY_DELAY, id, leaseUntil),
    prune: now => {
      const cutoff = now - RETENTION_PERIOD;
      deleteCompleted.run(cutoff);
      deleteGeminiRequests.run(cutoff);
    },
    close: () => db.close(),
  };
}
