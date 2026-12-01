'use strict';
// Gemeinsame SQL-Helfer (lib/sql.js): isSqlIdent, hasColumn.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { isSqlIdent, hasColumn } = require('../lib/sql');

test('isSqlIdent: nur einfache, kleingeschriebene Bezeichner', () => {
  for (const ok of ['t', 'tp', '_a', 'topics', 'm2', 'knowledge_pages']) assert.equal(isSqlIdent(ok), true, ok);
  for (const bad of ['', 'T', '1a', 'a b', 'a;--', 'a.b', 'x)', null, undefined, 42, {}]) {
    assert.equal(isSqlIdent(bad), false, String(bad));
  }
});

test('hasColumn: erkennt vorhandene/fehlende Spalten, fremde Tabelle -> false', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE topics (id TEXT PRIMARY KEY, done INTEGER)');
  assert.equal(hasColumn(db, 'topics', 'done'), true);
  assert.equal(hasColumn(db, 'topics', 'item_id'), false);
  assert.equal(hasColumn(db, 'missing_table', 'id'), false);
});

test('hasColumn: ungueltiger Tabellenname wirft TypeError (kein Interpolationspfad)', () => {
  const db = new Database(':memory:');
  for (const bad of ['topics); DROP TABLE x; --', 'Topics', '', null]) {
    assert.throws(() => hasColumn(db, bad, 'id'), TypeError);
  }
});
