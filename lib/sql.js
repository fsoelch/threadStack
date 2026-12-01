'use strict';
// Gemeinsame, modulunabhaengige SQL-Helfer (SQLite/better-sqlite3).
//
// - `isSqlIdent`: einzige Quelle fuer die Bezeichner-Regex, mit der SQL-
//   Aliase/Tabellennamen geprueft werden, bevor sie (als Code-Konstanten) in
//   SQL-Fragmente interpoliert werden (Defense-in-Depth, kein Nutzer-Input).
// - `hasColumn`: Existenzcheck einer Spalte fuer additive Migrationen
//   (ALTER TABLE ... ADD COLUMN nach PRAGMA table_info).

const SQL_IDENT_RE = /^[a-z_][a-z0-9_]*$/;

/** TRUE gdw. `name` ein einfacher, kleingeschriebener SQL-Bezeichner ist. */
function isSqlIdent(name) {
  return typeof name === 'string' && SQL_IDENT_RE.test(name);
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} table  Code-Konstante, wird gegen SQL_IDENT_RE geprueft
 * @param {string} column
 * @returns {boolean}
 */
function hasColumn(db, table, column) {
  if (!isSqlIdent(table)) throw new TypeError('hasColumn: ungueltiger Tabellenname');
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

module.exports = { isSqlIdent, hasColumn };
