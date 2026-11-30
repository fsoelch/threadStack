'use strict';
// B3 (Verlinkungskonzept): lib/progress kanonisiert Kind-Daten ueber `canonicalRef`
// (DI, Identitaets-Default) + mergeRef + summaryFor(dataRef).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runArchiveMigrations } = require('../lib/archive/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const { canonicalRef: linksCanonical } = require('../lib/links/read');
const { runProgressMigrations } = require('../lib/progress/schema');
const { createProgressRouter } = require('../lib/progress/routes');
const { mergeRef, summaryFor } = require('../lib/progress/queries');

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  runProgressMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1'); u.run('u2', 'u2');
  return db;
}
const meeting = (db, id, user) =>
  db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,'M','#000',0,'t')").run(id, user);
const topic = (db, id, mid, item = null, done = 0) =>
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id,done) VALUES (?,?,'T','2020-01-01T00:00:00Z',?,?)").run(id, mid, item, done);
const todo = (db, id, user, item = null, done = 0) =>
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id,done) VALUES (?,?,'T','2020-01-01T00:00:00Z',?,?)").run(id, user, item, done);
const item = (db, id, user, type, ref) =>
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,'t','t')").run(id, user, type, ref);

// Verknuepft: Anker todo "td1" (Meine ToDos) + Ablage topic "tp1" in m1.
function seed(db) {
  meeting(db, 'm1', 'u1'); meeting(db, 'm2', 'u2');
  item(db, 'i1', 'u1', 'todo', 'td1');
  todo(db, 'td1', 'u1', 'i1');
  topic(db, 'tp1', 'm1', 'i1');
  topic(db, 'tpS', 'm1');                       // eigenstaendig
  topic(db, 'tpX', 'm2');                       // fremd
}

function mkApp(db, extra = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { uid: req.get('x-uid') || 'u1' }; next(); });
  const ownsRef = (uid, t, id) => {
    if (t === 'todo') return !!db.prepare('SELECT 1 FROM todos WHERE id=? AND user_id=?').get(id, uid);
    if (t === 'topic') return !!db.prepare('SELECT 1 FROM topics t JOIN meetings m ON m.id=t.meeting_id WHERE t.id=? AND m.user_id=?').get(id, uid);
    return false;
  };
  app.use('/p', createProgressRouter({ db, requireAuth: (q, s, n) => n(), ownsRef, ...extra }));
  return app;
}
const canonicalRef = (db) => (refType, refId) => linksCanonical(db, { refType, refId });

test('Identitaets-Default: ohne canonicalRef landen Eintraege an der angefragten Ablage', async () => {
  const db = mkDb(); seed(db);
  const app = mkApp(db);
  const r = await request(app).post('/p/topic/tp1/entries').send({ body: '<p>A</p>' });
  assert.equal(r.status, 201);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM progress_entries WHERE ref_type='topic' AND ref_id='tp1'").get().n, 1);
});

test('Linked: Eintrag ueber Nicht-Anker-Ablage landet am Anker, Antwort nennt angefragten Ref', async () => {
  const db = mkDb(); seed(db);
  const hooks = [];
  const app = mkApp(db, { canonicalRef: canonicalRef(db), onProgressEntriesChanged: (c) => { hooks.push(c); return { enqueued: true }; } });
  const r = await request(app).post('/p/topic/tp1/entries').send({ body: '<p>A</p>' });
  assert.equal(r.status, 201);
  assert.equal(r.body.entry.refType, 'topic');
  assert.equal(r.body.entry.refId, 'tp1');
  assert.equal(r.body.stats.entryCount, 1);
  assert.equal(r.body.summary.entryCount, 1);
  const rows = db.prepare('SELECT ref_type, ref_id FROM progress_entries').all();
  assert.deepEqual(rows.map((x) => ({ ...x })), [{ ref_type: 'todo', ref_id: 'td1' }]);
  assert.equal(hooks[0].refType, 'todo');
  assert.equal(hooks[0].refId, 'td1');
  for (const [t, id] of [['topic', 'tp1'], ['todo', 'td1']]) {
    const g = await request(app).get(`/p/${t}/${id}`);
    assert.equal(g.status, 200);
    assert.equal(g.body.entries.length, 1);
    assert.equal(g.body.entries[0].refId, id);
    assert.equal(g.body.ref.id, id);
    assert.equal(g.body.stats.entryCount, 1);
    const l = await request(app).get(`/p/${t}/${id}/entries`);
    assert.equal(l.body.entries.length, 1);
    assert.equal(l.body.entries[0].refType, t);
  }
});

test('Offline-Sync: gleicher clientToken ueber beide Ablagen -> genau ein Eintrag', async () => {
  const db = mkDb(); seed(db);
  const app = mkApp(db, { canonicalRef: canonicalRef(db) });
  const tok = 'tok-aaaaaaaa-1';
  const a = await request(app).post('/p/topic/tp1/entries').send({ body: '<p>A</p>', clientToken: tok });
  const b = await request(app).post('/p/todo/td1/entries').send({ body: '<p>A</p>', clientToken: tok });
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(b.body.idempotent, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM progress_entries').get().n, 1);
});

test('next-step ueber Ablage wird am Anker gespeichert und ueberall gelesen', async () => {
  const db = mkDb(); seed(db);
  const app = mkApp(db, { canonicalRef: canonicalRef(db) });
  const r = await request(app).put('/p/topic/tp1/next-step').send({ nextStep: 'Anrufen' });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT ref_id FROM progress_meta').get().ref_id, 'td1');
  const g = await request(app).get('/p/todo/td1');
  assert.equal(g.body.nextStep, 'Anrufen');
});

test('Guards: ownsRef/isRefReadOnly auf angefragtem Ref, Fremd-Ref 404, Archiv-Guard 409', async () => {
  const db = mkDb(); seed(db);
  const seen = [];
  const app = mkApp(db, {
    canonicalRef: canonicalRef(db),
    isRefReadOnly: (t, id) => { seen.push(`${t}:${id}`); return id === 'tp1'; },
  });
  const ro = await request(app).post('/p/topic/tp1/entries').send({ body: '<p>A</p>' });
  assert.equal(ro.status, 409);
  assert.equal(ro.body.code, 'ARCHIVED_READONLY');
  assert.deepEqual(seen, ['topic:tp1']);
  const ok = await request(app).post('/p/todo/td1/entries').send({ body: '<p>A</p>' });
  assert.equal(ok.status, 201);
  const foreign = await request(app).post('/p/topic/tpX/entries').send({ body: '<p>A</p>' });
  assert.equal(foreign.status, 404);
  const other = await request(app).get('/p/topic/tp1').set('x-uid', 'u2');
  assert.equal(other.status, 404);
});

test('canonicalRef: ungueltige Rueckgabe oder Wurf -> 500 (nicht geschluckt), contact-Refs gehen nie an den Resolver', async () => {
  const db = mkDb(); seed(db);
  for (const bad of [() => ({ refType: 'evil', refId: 5 }), () => { throw new Error('boom'); }]) {
    const app = mkApp(db, { canonicalRef: bad });
    const r = await request(app).post('/p/topic/tpS/entries').send({ body: '<p>A</p>' });
    assert.equal(r.status, 500);
    assert.equal(r.body.code, 'internal');
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM progress_entries').get().n, 0);
  const { makeCanon } = require('../lib/links/canon');
  let calls = 0;
  const canon = makeCanon(() => { calls++; return { refType: 'todo', refId: 'x' }; });
  assert.deepEqual(canon('contact', 'c1'), { refType: 'contact', refId: 'c1' });
  assert.equal(calls, 0);
  assert.deepEqual(makeCanon()('topic', 't'), { refType: 'topic', refId: 't' });
});

test('PUT/DELETE /entries/:entryId bei verknuepftem Item: Antwort-Ref = Anker', async () => {
  const db = mkDb(); seed(db);
  const app = mkApp(db, { canonicalRef: canonicalRef(db) });
  const c = await request(app).post('/p/topic/tp1/entries').send({ body: '<p>A</p>' });
  const id = c.body.entry.id;
  const put = await request(app).put(`/p/entries/${id}`).send({ body: '<p>B</p>' });
  assert.equal(put.status, 200);
  assert.equal(put.body.entry.refType, 'todo');
  assert.equal(put.body.entry.refId, 'td1');
  assert.equal(put.body.summary.entryCount, 1);
  const del = await request(app).delete(`/p/entries/${id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.stats.entryCount, 0);
});

test('summaryFor: dataRefType/dataRefId zaehlt am Anker, Key bleibt angefragter Ref; ohne Felder unveraendert', () => {
  const db = mkDb(); seed(db);
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('e1','u1','todo','td1','note','manual','<p>x</p>','x','2024-01-01T00:00:00.000Z')").run();
  const m = summaryFor(db, 'u1', [
    { refType: 'topic', refId: 'tp1', dataRefType: 'todo', dataRefId: 'td1' },
    { refType: 'topic', refId: 'tpS' },
  ]);
  assert.equal(m.get('topic:tp1').entryCount, 1);
  assert.equal(m.get('topic:tpS').entryCount, 0);
  const plain = summaryFor(db, 'u1', [{ refType: 'topic', refId: 'tp1' }]);
  assert.equal(plain.get('topic:tp1').entryCount, 0);
});

test('mergeRef: Eintraege wandern, Meta-Konflikt: spaeteres next_step_updated_at gewinnt', () => {
  const db = mkDb(); seed(db);
  const ent = db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES (?,?,?,?,'note','manual','<p>x</p>','x','2024-01-01T00:00:00.000Z')");
  ent.run('e1', 'u1', 'topic', 'tp1'); ent.run('e2', 'u1', 'todo', 'td1');
  const meta = db.prepare("INSERT INTO progress_meta(ref_type,ref_id,user_id,next_step,next_step_updated_at,created_at) VALUES (?,?,'u1',?,?,'t')");
  meta.run('topic', 'tp1', 'neu', '2024-05-01T00:00:00.000Z');
  meta.run('todo', 'td1', 'alt', '2024-01-01T00:00:00.000Z');
  mergeRef(db, { refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM progress_entries WHERE ref_id='td1'").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM progress_entries WHERE ref_id='tp1'").get().n, 0);
  const rows = db.prepare('SELECT ref_id, next_step FROM progress_meta').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ref_id, 'td1');
  assert.equal(rows[0].next_step, 'neu');
});

test('mergeRef: Gleichstand -> Ziel gewinnt; ungueltige Eingabe wirft', () => {
  const db = mkDb(); seed(db);
  const meta = db.prepare("INSERT INTO progress_meta(ref_type,ref_id,user_id,next_step,next_step_updated_at,created_at) VALUES (?,?,'u1',?,?,'t')");
  meta.run('topic', 'tp1', 'quelle', '2024-01-01T00:00:00.000Z');
  meta.run('todo', 'td1', 'ziel', '2024-01-01T00:00:00.000Z');
  mergeRef(db, { refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' });
  assert.equal(db.prepare('SELECT next_step FROM progress_meta').get().next_step, 'ziel');
  assert.throws(() => mergeRef(db, null, { refType: 'todo', refId: 'a' }));
  assert.throws(() => mergeRef(db, { refType: 'contact', refId: 'a' }, { refType: 'todo', refId: 'a' }));
  assert.throws(() => mergeRef(db, { refType: 'topic', refId: '' }, { refType: 'todo', refId: 'a' }));
});

test('mergeRef: NULL-Quelle verliert, Quelle ohne Ziel-Meta wandert, from==to No-Op', () => {
  const db = mkDb(); seed(db);
  const meta = db.prepare("INSERT INTO progress_meta(ref_type,ref_id,user_id,next_step,next_step_updated_at,created_at) VALUES (?,?,'u1',?,?,'t')");
  meta.run('topic', 'tp1', 'quelle', null);
  meta.run('todo', 'td1', 'ziel', '2024-01-01T00:00:00.000Z');
  mergeRef(db, { refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' });
  const rows = db.prepare('SELECT ref_id, next_step FROM progress_meta').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].next_step, 'ziel');
  meta.run('topic', 'tpS', 'wandert', '2024-01-01T00:00:00.000Z');
  mergeRef(db, { refType: 'topic', refId: 'tpS' }, { refType: 'topic', refId: 'tp1' });
  assert.equal(db.prepare("SELECT next_step FROM progress_meta WHERE ref_id='tp1'").get().next_step, 'wandert');
  mergeRef(db, { refType: 'topic', refId: 'tp1' }, { refType: 'topic', refId: 'tp1' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM progress_meta WHERE ref_id='tp1'").get().n, 1);
});
