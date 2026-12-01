'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runMomentumMigrations } = require('../lib/momentum/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const archiveLib = require('../lib/archive');
const {
  applyTodoDoneChange, applyTopicDoneChange, syncItemCompletion, transferCompletion,
} = require('../lib/momentum');

function mk() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, created_at TEXT);
    CREATE TABLE todos (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, done INTEGER NOT NULL DEFAULT 0, created_at TEXT);
    CREATE TABLE meetings (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, created_at TEXT);
    CREATE TABLE topics (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, title TEXT, done INTEGER NOT NULL DEFAULT 0, created_at TEXT);
    CREATE TABLE contacts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT, created_at TEXT);
    CREATE TABLE contact_assignments (id TEXT PRIMARY KEY, user_id TEXT, contact_id TEXT, ref_type TEXT, ref_id TEXT, created_at TEXT);
  `);
  runMomentumMigrations(db);
  archiveLib.runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  db.prepare("INSERT INTO users VALUES ('u1','u1','x')").run();
  for (const m of ['m1', 'm2']) db.prepare("INSERT INTO meetings VALUES (?,?,?,'x')").run(m, 'u1', m);
  db.prepare("INSERT INTO contacts VALUES ('c1','u1','Anna','x')").run();
  return db;
}
const topic = (db, id, mid, done, item) => {
  if (item === undefined) {
    db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at) VALUES (?,?,?,?,'x')").run(id, mid, id, done);
  } else {
    db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at,item_id) VALUES (?,?,?,?,'x',?)").run(id, mid, id, done, item);
  }
};
const completed = (db, t, id) => db.prepare(`SELECT completed_at c FROM ${t} WHERE id=?`).get(id).c;

test('syncItemCompletion setzt/leert completed_at am Anker ohne Meilenstein', () => {
  const db = mk();
  topic(db, 'a', 'm1', 1, null);
  assert.equal(syncItemCompletion(db, { anchorRef: { refType: 'topic', refId: 'a' }, done: true, now: new Date('2026-01-02T03:04:05Z') }), true);
  assert.equal(completed(db, 'topics', 'a'), '2026-01-02T03:04:05.000Z');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM momentum_milestones').get().c, 0);
  syncItemCompletion(db, { anchorRef: { refType: 'topic', refId: 'a' }, done: false, now: new Date() });
  assert.equal(completed(db, 'topics', 'a'), '');
});

test('syncItemCompletion: ungueltige Refs/unbekannte Zeile -> false', () => {
  const db = mk();
  assert.equal(syncItemCompletion(db, { anchorRef: { refType: 'users; DROP', refId: 'a' }, done: true, now: new Date() }), false);
  assert.equal(syncItemCompletion(db, { anchorRef: { refType: 'todo', refId: 'nope' }, done: true, now: new Date() }), false);
  assert.equal(syncItemCompletion(db, { anchorRef: null, done: true, now: new Date() }), false);
  assert.equal(syncItemCompletion(db, { anchorRef: { refType: 'todo', refId: 'x'.repeat(101) }, done: true, now: new Date() }), false);
});

test('transferCompletion: uebertraegt nur vom alten Anker und leert ihn', () => {
  const db = mk();
  topic(db, 'a', 'm1', 1, null);
  topic(db, 'b', 'm2', 1, null);
  db.prepare("UPDATE topics SET completed_at='T1' WHERE id='a'").run();
  assert.deepEqual(transferCompletion(db, { refType: 'topic', refId: 'a' }, { refType: 'topic', refId: 'b' }), { transferred: true });
  assert.equal(completed(db, 'topics', 'b'), 'T1');
  assert.equal(completed(db, 'topics', 'a'), '');
  db.prepare("UPDATE topics SET completed_at='KEEP' WHERE id='b'").run();
  assert.deepEqual(transferCompletion(db, { refType: 'topic', refId: 'a' }, { refType: 'topic', refId: 'b' }), { transferred: false });
  assert.equal(completed(db, 'topics', 'b'), 'KEEP');
});

test('transferCompletion: Topic -> Todo, verschachtelbar und rollback-faehig', () => {
  const db = mk();
  topic(db, 'a', 'm1', 1, null);
  db.prepare("INSERT INTO todos(id,user_id,title,done,created_at) VALUES ('t1','u1','t',1,'x')").run();
  db.prepare("UPDATE topics SET completed_at='T1' WHERE id='a'").run();
  assert.throws(() => db.transaction(() => {
    transferCompletion(db, { refType: 'topic', refId: 'a' }, { refType: 'todo', refId: 't1' });
    throw new Error('boom');
  })());
  assert.equal(completed(db, 'topics', 'a'), 'T1');
  assert.equal(completed(db, 'todos', 't1'), '');
  db.transaction(() => transferCompletion(db, { refType: 'topic', refId: 'a' }, { refType: 'todo', refId: 't1' }))();
  assert.equal(completed(db, 'todos', 't1'), 'T1');
  assert.deepEqual(transferCompletion(db, { refType: 'bad', refId: 'a' }, { refType: 'todo', refId: 't1' }), { transferred: false });
});

function linkedFixture(db) {
  db.prepare("INSERT INTO items VALUES ('i1','u1','topic','a','x','x')").run();
  topic(db, 'a', 'm1', 1, 'i1');
  topic(db, 'b', 'm2', 0, 'i1');
  db.prepare("INSERT INTO contact_assignments VALUES ('ca1','u1','c1','topic','a','x')").run();
}

test('Kontakt-Meilenstein: Item-Ebene - offene andere Ablage verhindert Meilenstein', () => {
  const db = mk();
  linkedFixture(db);
  const r = applyTopicDoneChange(db, { topicId: 'a', userId: 'u1', done: true, topicTitle: 'a', now: new Date(), itemLevel: true });
  assert.deepEqual(r.milestones.map((m) => m.type), ['topic']);
});

test('Kontakt-Meilenstein: alle Ablagen erledigt -> Kontakt-Meilenstein', () => {
  const db = mk();
  linkedFixture(db);
  db.prepare("UPDATE topics SET done=1 WHERE id='b'").run();
  const r = applyTopicDoneChange(db, { topicId: 'a', userId: 'u1', done: true, topicTitle: 'a', now: new Date(), itemLevel: true });
  assert.deepEqual(r.milestones.map((m) => m.type), ['topic', 'contact']);
});

test('Kontakt-Meilenstein: archivierte offene Ablage zaehlt nicht (aktive entscheiden)', () => {
  const db = mk();
  linkedFixture(db);
  archiveLib.archive(db, 'u1', 'meeting', 'm2', new Date().toISOString());
  const r = applyTopicDoneChange(db, { topicId: 'a', userId: 'u1', done: true, topicTitle: 'a', now: new Date(), itemLevel: true });
  assert.ok(r.milestones.some((m) => m.type === 'contact'));
});

test('itemLevel=false (Default): Verhalten wie bisher (done = 0), auch bei vorhandenem Schema', () => {
  const db = mk();
  db.prepare("INSERT INTO todos(id,user_id,title,done,created_at) VALUES ('t1','u1','t',1,'x')").run();
  db.prepare("INSERT INTO contact_assignments VALUES ('ca1','u1','c1','todo','t1','x')").run();
  const r = applyTodoDoneChange(db, { todoId: 't1', userId: 'u1', done: true, now: new Date() });
  assert.equal(r.milestones.length, 1);
});

test('itemLevel=false: offene andere Ablage verhindert den Kontakt-Meilenstein NICHT (Altverhalten)', () => {
  const db = mk();
  linkedFixture(db);
  const r = applyTopicDoneChange(db, { topicId: 'a', userId: 'u1', done: true, topicTitle: 'a', now: new Date() });
  assert.deepEqual(r.milestones.map((m) => m.type), ['topic', 'contact']);
});

test('syncItemCompletion: done=true ohne now wirft TypeError', () => {
  const db = mk();
  topic(db, 'a', 'm1', 1, null);
  assert.throws(() => syncItemCompletion(db, { anchorRef: { refType: 'topic', refId: 'a' }, done: true }), TypeError);
  assert.equal(syncItemCompletion(db, { anchorRef: { refType: 'topic', refId: 'a' }, done: false }), true);
});
