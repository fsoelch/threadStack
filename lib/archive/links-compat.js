'use strict';
// Kompatibilitaets-Weiche fuer das Verlinkungskonzept: Module in lib/momentum,
// ai/ und graph/ nutzen die SQL-Bausteine aus lib/links/sql.js nur, wenn das
// Links-Schema (topics.item_id, todos.item_id, Tabelle items) vorhanden ist.
// Ohne Schema (aeltere Test-DBs, Boot vor runLinksSchemaMigrations) bleibt das
// bisherige Verhalten bestehen (Identitaets-Default).
const ready = new WeakSet();

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function hasLinksSchema(db) {
  if (!db) return false;
  if (ready.has(db)) return true;
  const ok = hasColumn(db, 'topics', 'item_id') && hasColumn(db, 'todos', 'item_id') &&
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='items'").get();
  if (ok) ready.add(db); // nur positives Ergebnis cachen (Schema kann spaeter entstehen)
  return ok;
}

module.exports = { hasLinksSchema };
