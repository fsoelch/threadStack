'use strict';
// B3 (Verlinkungskonzept): lib/contacts/assignments - canonicalRef (DI),
// copyAssignments, listContactAssignments mit Item-Ebene (itemOpenSql).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runArchiveMigrations } = require('../lib/archive/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const { canonicalRef: linksCanonical } = require('../lib/links/read');
const { runAssignmentMigrations } = require('../lib/contacts/assignments/schema');
const { createAssignmentsRouter } = require('../lib/contacts/assignments/router');
const { copyAssignments, listContactAssignments, MAX_ASSIGNMENTS_PER_REF } = require('../lib/contacts/assignments/queries');

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  runAssignmentMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1'); u.run('u2', 'u2');
  return db;
}
const meeting = (db, id, user) =>
  db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,'M','#000',0,'t')").run(id, user);
const topic = (db, id, mid, item = null, done = 0) =>
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id,done) VALUES (?,?,'T','t',?,?)").run(id, mid, item, done);
const todo = (db, id, user, item = null, done = 0) =>
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id,done) VALUES (?,?,'T','t',?,?)").run(id, user, item, done);
const item = (db, id, user, type, ref) =>
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,'t','t')").run(id, user, type, ref);
const contact = (db, id, user, name = id) =>
  db.prepare("INSERT INTO contacts(id,user_id,name,created_at) VALUES (?,?,?,'t')").run(id, user, name);
const assign = (db, id, user, cid, t, rid) =>
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES (?,?,?,?,?,'2024-01-01T00:00:00Z')").run(id, user, cid, t, rid);

// Anker topic tp1 (m1), Ablage todo td1.
function seed(db) {
  meeting(db, 'm1', 'u1'); meeting(db, 'm2', 'u2');
  item(db, 'i1', 'u1', 'topic', 'tp1');
  topic(db, 'tp1', 'm1', 'i1');
  todo(db, 'td1', 'u1', 'i1');
  topic(db, 'tpX', 'm2');
  contact(db, 'c1', 'u1'); contact(db, 'c2', 'u1'); contact(db, 'cX', 'u2');
}
const anchorAssignments = (db, t, id) =>
  db.prepare('SELECT contact_id FROM contact_assignments WHERE ref_type=? AND ref_id=? ORDER BY contact_id').all(t, id).map((r) => r.contact_id);

function mkApp(db, extra = {}) {
  const app = express();
  app.use(express.json());
  const ownsRef = (uid, t, id) => {
    if (t === 'todo') return !!db.prepare('SELECT 1 FROM todos WHERE id=? AND user_id=?').get(id, uid);
    if (t === 'topic') return !!db.prepare('SELECT 1 FROM topics t JOIN meetings m ON m.id=t.meeting_id WHERE t.id=? AND m.user_id=?').get(id, uid);
    return false;
  };
  app.use('/api', (req, res, next) => { req.session = { uid: req.get('x-uid') || 'u1' }; next(); },
    createAssignmentsRouter({ db, requireAuth: (q, s, n) => n(), ownsRef, ...extra }));
  return app;
}
const canonicalRef = (db) => (refType, refId) => linksCanonical(db, { refType, refId });

test('Identitaets-Default: ohne canonicalRef bleibt Zuordnung an der angefragten Ablage', async () => {
  const db = mkDb(); seed(db);
  const app = mkApp(db);
  const r = await request(app).post('/api/assignments/todo/td1').send({ contactId: 'c1' });
  assert.equal(r.status, 201);
  assert.deepEqual(anchorAssignments(db, 'todo', 'td1'), ['c1']);
});

test('Linked: POST/PUT/DELETE/GET ueber Nicht-Anker-Ablage wirken am Anker und sind ueberall sichtbar', async () => {
  const db = mkDb(); seed(db);
  const app = mkApp(db, { canonicalRef: canonicalRef(db) });
  assert.equal((await request(app).post('/api/assignments/todo/td1').send({ contactId: 'c1' })).status, 201);
  assert.deepEqual(anchorAssignments(db, 'topic', 'tp1'), ['c1']);
  assert.deepEqual(anchorAssignments(db, 'todo', 'td1'), []);
  const put = await request(app).put('/api/assignments/todo/td1').send({ contactIds: ['c1', 'c2'] });
  assert.equal(put.body.contacts.length, 2);
  for (const [t, id] of [['topic', 'tp1'], ['todo', 'td1']]) {
    const g = await request(app).get(`/api/assignments/${t}/${id}`);
    assert.equal(g.body.contacts.length, 2);
  }
  // Doppeltes POST ueber andere Ablage -> kein Duplikat
  const dup = await request(app).post('/api/assignments/topic/tp1').send({ contactId: 'c1' });
  assert.equal(dup.body.created, false);
  assert.equal(anchorAssignments(db, 'topic', 'tp1').length, 2);
  // Loesen ueber Ablage (Vorhaben- und Kontakt-Seite)
  assert.equal((await request(app).delete('/api/assignments/todo/td1/c1')).body.removed, true);
  assert.equal((await request(app).delete('/api/contacts/c2/assignments/todo/td1')).body.removed, true);
  assert.deepEqual(anchorAssignments(db, 'topic', 'tp1'), []);
});

test('Guards: ownsRef/isRefReadOnly auf angefragtem Ref; fremder Ref 404; Archiv 409', async () => {
  const db = mkDb(); seed(db);
  const seen = [];
  const app = mkApp(db, { canonicalRef: canonicalRef(db), isRefReadOnly: (t, id) => { seen.push(`${t}:${id}`); return id === 'td1'; } });
  const ro = await request(app).post('/api/assignments/todo/td1').send({ contactId: 'c1' });
  assert.equal(ro.status, 409);
  assert.deepEqual(seen, ['todo:td1']);
  const ok = await request(app).post('/api/assignments/topic/tp1').send({ contactId: 'c1' });
  assert.equal(ok.status, 201);
  assert.equal((await request(app).get('/api/assignments/topic/tp1').set('x-uid', 'u2')).status, 404);
  assert.equal((await request(app).post('/api/assignments/topic/tpX').send({ contactId: 'c1' })).status, 404);
  assert.equal((await request(app).post('/api/assignments/topic/tp1').set('x-uid', 'u2').send({ contactId: 'cX' })).status, 404);
});

test('canonicalRef: ungueltige Rueckgabe oder Wurf -> 500, nichts geschrieben', async () => {
  const db = mkDb(); seed(db);
  for (const bad of [() => ({ refType: 'contact', refId: 'x' }), () => { throw new Error('boom'); }]) {
    const app = mkApp(db, { canonicalRef: bad });
    app.use((err, req, res, next) => res.status(500).json({ code: 'INTERNAL_ERROR' })); // eslint-disable-line no-unused-vars
    const r = await request(app).post('/api/assignments/todo/td1').send({ contactId: 'c1' });
    assert.equal(r.status, 500);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contact_assignments').get().n, 0);
});

test('copyAssignments: kopiert mit neuen IDs, INSERT OR IGNORE, Limit, No-Op, Validierung', () => {
  const db = mkDb(); seed(db);
  assign(db, 'a1', 'u1', 'c1', 'topic', 'tp1');
  assign(db, 'a2', 'u1', 'c2', 'topic', 'tp1');
  assign(db, 'a3', 'u1', 'c1', 'todo', 'td1'); // bereits vorhanden am Ziel
  const r = copyAssignments(db, { refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' }, '2025-01-01T00:00:00Z');
  assert.deepEqual(r, { copied: 1 });
  assert.deepEqual(anchorAssignments(db, 'todo', 'td1'), ['c1', 'c2']);
  assert.equal(anchorAssignments(db, 'topic', 'tp1').length, 2); // Quelle bleibt
  const ids = db.prepare('SELECT id FROM contact_assignments').all().map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(copyAssignments(db, { refType: 'topic', refId: 'tp1' }, { refType: 'topic', refId: 'tp1' }, 'x'), { copied: 0 });
  assert.deepEqual(copyAssignments(db, { refType: 'topic', refId: 'leer' }, { refType: 'todo', refId: 'td1' }, 'x'), { copied: 0 });
  assert.throws(() => copyAssignments(db, { refType: 'contact', refId: 'a' }, { refType: 'todo', refId: 'b' }, 'x'));
  assert.throws(() => copyAssignments(db, { refType: 'topic', refId: '' }, { refType: 'todo', refId: 'b' }, 'x'));
});

test('copyAssignments: Limit MAX_ASSIGNMENTS_PER_REF am Ziel bleibt gewahrt', () => {
  const db = mkDb(); seed(db);
  for (let i = 0; i < MAX_ASSIGNMENTS_PER_REF + 3; i++) {
    contact(db, `k${i}`, 'u1');
    assign(db, `s${i}`, 'u1', `k${i}`, 'topic', 'tp1');
  }
  const r = copyAssignments(db, { refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' }, 'x');
  assert.equal(r.copied, MAX_ASSIGNMENTS_PER_REF);
  assert.equal(anchorAssignments(db, 'todo', 'td1').length, MAX_ASSIGNMENTS_PER_REF);
});

test('listContactAssignments: Status open/done auf Item-Ebene; eigenstaendige Items wie bisher', () => {
  const db = mkDb(); seed(db);
  // Item i1: Anker tp1 done, Ablage td1 offen -> Item offen
  db.prepare("UPDATE topics SET done=1 WHERE id='tp1'").run();
  assign(db, 'a1', 'u1', 'c1', 'topic', 'tp1');
  todo(db, 'tdS', 'u1', null, 1);
  assign(db, 'a2', 'u1', 'c1', 'todo', 'tdS');
  const page = (status) => listContactAssignments(db, { uid: 'u1', contactId: 'c1', limit: 20, offset: 0, status, itemLevel: true });
  let open = page('open');
  assert.deepEqual(open.items.map((i) => i.refId), ['tp1']);
  assert.equal(open.items[0].done, false);
  assert.deepEqual(open.counts, { open: 1, done: 1 });
  assert.equal(open.page.total, 1);
  assert.deepEqual(page('done').items.map((i) => i.refId), ['tdS']);
  // Ablage td1 erledigt -> Item insgesamt erledigt
  db.prepare("UPDATE todos SET done=1 WHERE id='td1'").run();
  assert.deepEqual(page('open').items, []);
  assert.deepEqual(page('done').items.map((i) => i.refId).sort(), ['tdS', 'tp1']);
  assert.deepEqual(page('all').counts, { open: 0, done: 2 });
  // Nur die Anker-Zeile des Items erscheint (td1 ist keine Zuordnungs-Zeile)
  assert.equal(page('all').items.filter((i) => i.refId === 'td1').length, 0);
  // Archivierte Ablage (Meeting m1) zaehlt nicht, wenn eine aktive existiert: td1 offen -> Item offen
  db.prepare("UPDATE todos SET done=0 WHERE id='td1'").run();
  db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting','m1','u1','t')").run();
  // tp1 archiviert+done, td1 aktiv+offen -> offen
  assert.deepEqual(page('open').items.map((i) => i.refId), ['tp1']);
});

test('itemLevel Default false: bisheriges Ablage-done; Router-Flag itemLevelStatus aktiviert Item-Ebene', async () => {
  const db = mkDb(); seed(db);
  db.prepare("UPDATE topics SET done=1 WHERE id='tp1'").run(); // Anker done, Ablage td1 offen
  assign(db, 'a1', 'u1', 'c1', 'topic', 'tp1');
  const q = { uid: 'u1', contactId: 'c1', limit: 20, offset: 0, status: 'open' };
  assert.deepEqual(listContactAssignments(db, q).items, []);                       // Ablage-done
  assert.equal(listContactAssignments(db, { ...q, itemLevel: true }).items.length, 1); // Item offen
  const off = await request(mkApp(db)).get('/api/contacts/c1/assignments?status=open');
  assert.equal(off.body.items.length, 0);
  const on = await request(mkApp(db, { itemLevelStatus: true })).get('/api/contacts/c1/assignments?status=open');
  assert.equal(on.body.items.length, 1);
});
