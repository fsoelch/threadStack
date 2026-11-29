'use strict';
// Links-Fundament (Paket B0): additive, idempotente Schema-Erweiterung fuer das
// Verlinkungskonzept ToDos/Themen (Tabelle `items`, Spalten item_id/due_date/
// is_private, Indizes, `links_migrations`). Keine Datenmigration, kein DROP.
//
// Wird beim Serverstart NACH den Kern-Tabellen (users/meetings/topics/todos)
// und den Spalten-Migrationen (db/schema.js) aufgerufen.

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function runLinksSchemaMigrations(db) {
  if (!hasColumn(db, 'topics', 'item_id')) {
    db.exec('ALTER TABLE topics ADD COLUMN item_id TEXT');
  }
  if (!hasColumn(db, 'topics', 'due_date')) {
    db.exec("ALTER TABLE topics ADD COLUMN due_date TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, 'topics', 'is_private')) {
    db.exec('ALTER TABLE topics ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'todos', 'item_id')) {
    db.exec('ALTER TABLE todos ADD COLUMN item_id TEXT');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id              TEXT PRIMARY KEY,
      user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      anchor_ref_type TEXT NOT NULL CHECK (anchor_ref_type IN ('topic','todo')),
      anchor_ref_id   TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_items_anchor        ON items(anchor_ref_type, anchor_ref_id);
    CREATE INDEX        IF NOT EXISTS idx_items_user         ON items(user_id);
    CREATE INDEX        IF NOT EXISTS idx_topics_item        ON topics(item_id) WHERE item_id IS NOT NULL;
    CREATE INDEX        IF NOT EXISTS idx_todos_item         ON todos(item_id)  WHERE item_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS ux_topics_item_meeting ON topics(item_id, meeting_id) WHERE item_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS ux_todos_item          ON todos(item_id)  WHERE item_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS links_migrations (
      version    INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL,
      stats_json TEXT NOT NULL DEFAULT '{}'
    );
  `);
}

module.exports = { runLinksSchemaMigrations };
