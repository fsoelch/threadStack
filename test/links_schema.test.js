'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');

function coreDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  return db;
}
const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const idx = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);

function addUser(db) {
  db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES ('u','u','x','t')").run();
}

test('legt Spalten, Tabellen und Indizes an (auf echtem Kernschema)', () => {
  const db = coreDb();
  runLinksSchemaMigrations(db);
  assert.ok(cols(db, 'topics').includes('item_id'));
  assert.ok(cols(db, 'topics').includes('due_date'));
  assert.ok(cols(db, 'topics').includes('is_private'));
  assert.ok(cols(db, 'todos').includes('item_id'));
  assert.deepEqual(cols(db, 'items').sort(),
    ['anchor_ref_id', 'anchor_ref_type', 'created_at', 'id', 'updated_at', 'user_id']);
  assert.deepEqual(cols(db, 'links_migrations').sort(), ['applied_at', 'stats_json', 'version']);
  const names = idx(db);
  for (const n of ['ux_items_anchor', 'idx_items_user', 'idx_topics_item', 'idx_todos_item',
    'ux_topics_item_meeting', 'ux_todos_item']) assert.ok(names.includes(n), n);
});

test('idempotent und ohne Datenverlust', () => {
  const db = coreDb();
  addUser(db);
  db.prepare("INSERT INTO todos(id, user_id, title, created_at) VALUES ('t1','u','Titel','t')").run();
  runLinksSchemaMigrations(db);
  runLinksSchemaMigrations(db);
  const row = db.prepare("SELECT title, item_id FROM todos WHERE id='t1'").get();
  assert.equal(row.title, 'Titel');
  assert.equal(row.item_id, null);
});

test('Defaults fuer bestehende Topics: due_date leer, is_private 0, item_id NULL', () => {
  const db = coreDb();
  addUser(db);
  db.prepare("INSERT INTO meetings(id, user_id, title, created_at) VALUES ('m','u','M','t')").run();
  db.prepare("INSERT INTO topics(id, meeting_id, title, created_at) VALUES ('p','m','T','t')").run();
  runLinksSchemaMigrations(db);
  const r = db.prepare("SELECT item_id, due_date, is_private FROM topics WHERE id='p'").get();
  assert.deepEqual({ ...r }, { item_id: null, due_date: '', is_private: 0 });
});

test('CHECK auf anchor_ref_type und Unique-Indizes (I2, I3)', () => {
  const db = coreDb();
  runLinksSchemaMigrations(db);
  addUser(db);
  const ins = db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,'t','t')");
  assert.throws(() => ins.run('i1', 'u', 'meeting', 'x'));
  ins.run('i1', 'u', 'topic', 'p1');
  assert.throws(() => ins.run('i2', 'u', 'topic', 'p1')); // Anker eindeutig
  db.prepare("INSERT INTO meetings(id, user_id, title, created_at) VALUES ('m','u','M','t')").run();
  const tp = db.prepare("INSERT INTO topics(id, meeting_id, title, created_at, item_id) VALUES (?,'m','T','t',?)");
  tp.run('p1', 'i1');
  assert.throws(() => tp.run('p2', 'i1')); // je Item hoechstens eine Ablage pro Meeting
  tp.run('p3', null);
  tp.run('p4', null); // NULL ist nicht eindeutig-beschraenkt
  const td = db.prepare("INSERT INTO todos(id, user_id, title, created_at, item_id) VALUES (?,'u','T','t',?)");
  td.run('a', 'i1');
  assert.throws(() => td.run('b', 'i1'));
});

test('items kaskadiert beim Loeschen des Nutzers', () => {
  const db = coreDb();
  runLinksSchemaMigrations(db);
  addUser(db);
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES ('i','u','todo','a','t','t')").run();
  db.prepare("DELETE FROM users WHERE id='u'").run();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM items').get().c, 0);
});
