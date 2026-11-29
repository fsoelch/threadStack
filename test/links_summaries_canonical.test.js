'use strict';
// B3 (Verlinkungskonzept): lib/summaries - canonicalRef (DI) in service.forRefs
// und createSummaryRouter; Identitaets-Default.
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
const service = require('../lib/summaries/service');
const queries = require('../lib/summaries/queries');
const { createSummaryRouter } = require('../lib/summaries/routes');

const LONG = 'x'.repeat(700);
const ENABLED = {
  globally_disabled: false, provider: 'mock', api_key_encrypted: 'enc',
  features_enabled: { progress_summary: true, description_summary: true },
  max_monthly_cost_cents: 0, confirm_threshold_cents: 10,
};

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  runProgressMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1'); u.run('u2', 'u2');
  db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES ('m1','u1','M','#000',0,'t')").run();
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES ('i1','u1','todo','td1','t','t')").run();
  db.prepare("INSERT INTO todos(id,user_id,title,description,created_at,item_id) VALUES ('td1','u1','T',?,'t','i1')").run(LONG);
  db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at,item_id) VALUES ('tp1','m1','T',?,'t','i1')").run(LONG);
  db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at) VALUES ('tpS','m1','T',?,'t')").run(LONG);
  return db;
}
const canonicalRef = (db) => (refType, refId) => linksCanonical(db, { refType, refId });
function artifactAt(db, refType, refId) {
  const plain = LONG;
  db.prepare("INSERT INTO ai_artifacts(id,user_id,ref_type,ref_id,feature,content,model,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(`a-${refType}-${refId}`, 'u1', refType, refId, 'description_summary',
      JSON.stringify({ summary: 'Kurz', sourceVersion: queries.descriptionSourceVersion(plain) }), 'mock', '2024-01-01T00:00:00Z');
}

test.beforeEach(() => service._setAiForTests({ assertActive: () => {} }));
test.afterEach(() => service._setAiForTests(undefined));

test('forRefs ohne canonicalRef: Artefakt am Anker bleibt fuer die Ablage unsichtbar (Identitaet)', () => {
  const db = mkDb(); artifactAt(db, 'todo', 'td1');
  const m = service.forRefs(db, 'u1', [{ refType: 'topic', refId: 'tp1' }], { settings: ENABLED });
  assert.equal(m.get('topic:tp1').description.status, 'not_applicable');
});

test('forRefs mit canonicalRef: Ablage zeigt Artefakt des Ankers, Key bleibt angefragter Ref', () => {
  const db = mkDb(); artifactAt(db, 'todo', 'td1');
  const m = service.forRefs(db, 'u1', [{ refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' }, { refType: 'topic', refId: 'tpS' }],
    { settings: ENABLED, canonicalRef: canonicalRef(db) });
  assert.equal(m.get('topic:tp1').description.status, 'ready');
  assert.equal(m.get('topic:tp1').description.text, 'Kurz');
  assert.equal(m.get('todo:td1').description.status, 'ready');
  assert.equal(m.get('topic:tpS').description.status, 'not_applicable');
});

test('forRefs: Scheduler-Status wird am kanonischen Ref gefragt; fremder Ref bleibt draussen', () => {
  const db = mkDb();
  const asked = [];
  const scheduler = { status: (u, kind, t, id) => { asked.push(`${kind}:${t}:${id}`); return kind === 'description' ? { state: 'pending' } : null; } };
  const m = service.forRefs(db, 'u2', [{ refType: 'topic', refId: 'tp1' }], { settings: ENABLED, scheduler, canonicalRef: canonicalRef(db) });
  assert.equal(m.size, 0);
  const m1 = service.forRefs(db, 'u1', [{ refType: 'topic', refId: 'tp1' }], { settings: ENABLED, scheduler, canonicalRef: canonicalRef(db) });
  assert.equal(m1.get('topic:tp1').description.status, 'pending');
  assert.ok(asked.includes('description:todo:td1'));
});

test('forRefs: defensiv bei werfendem/ungueltigem canonicalRef -> Identitaet', () => {
  const db = mkDb(); artifactAt(db, 'topic', 'tpS');
  for (const bad of [() => { throw new Error('x'); }, () => ({ refType: 'evil', refId: 'q' }), () => null]) {
    const m = service.forRefs(db, 'u1', [{ refType: 'topic', refId: 'tpS' }], { settings: ENABLED, canonicalRef: bad });
    assert.equal(m.get('topic:tpS').description.status, 'ready');
  }
});

function mkApp(db, extra = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { uid: 'u1' }; next(); });
  const enqueued = [];
  app.use('/api', createSummaryRouter({
    db, requireAuth: (q, s, n) => n(),
    ownsRef: (uid, t, id) => (t === 'todo'
      ? !!db.prepare('SELECT 1 FROM todos WHERE id=? AND user_id=?').get(id, uid)
      : !!db.prepare('SELECT 1 FROM topics t JOIN meetings m ON m.id=t.meeting_id WHERE t.id=? AND m.user_id=?').get(id, uid)),
    isRefReadOnly: () => false,
    scheduler: { enqueue: (j) => { enqueued.push(j); return true; }, status: () => null },
    aiSettingsLoader: () => ENABLED,
    ...extra,
  }));
  return { app, enqueued };
}

test('Router GET /summaries: ueber Ablage kanonisch gelesen, Antwort nach angefragtem Ref', async () => {
  const db = mkDb(); artifactAt(db, 'todo', 'td1');
  const { app } = mkApp(db, { canonicalRef: canonicalRef(db) });
  const r = await request(app).get('/api/summaries?refs=topic:tp1,todo:td1');
  assert.equal(r.status, 200);
  assert.equal(r.body.summaries['topic:tp1'].description.status, 'ready');
  assert.equal(r.body.summaries['todo:td1'].description.status, 'ready');
  const plain = await request(mkApp(db).app).get('/api/summaries?refs=topic:tp1');
  assert.equal(plain.body.summaries['topic:tp1'].description.status, 'not_applicable');
});

test('Router regenerate: Job wird fuer den kanonischen Ref eingeplant; Ownership/Guards am angefragten Ref', async () => {
  const db = mkDb();
  const { app, enqueued } = mkApp(db, { canonicalRef: canonicalRef(db) });
  const r = await request(app).post('/api/summaries/description/topic/tp1/regenerate');
  assert.equal(r.status, 202);
  assert.equal(enqueued[0].refType, 'todo');
  assert.equal(enqueued[0].refId, 'td1');
  const { app: a2, enqueued: e2 } = mkApp(db);
  assert.equal((await request(a2).post('/api/summaries/description/topic/tp1/regenerate')).status, 202);
  assert.equal(e2[0].refType, 'topic');
  const ro = mkApp(db, { canonicalRef: canonicalRef(db), isRefReadOnly: (t, id) => id === 'tp1' });
  assert.equal((await request(ro.app).post('/api/summaries/description/topic/tp1/regenerate')).status, 409);
  assert.equal(ro.enqueued.length, 0);
  const nf = mkApp(db, { canonicalRef: canonicalRef(db), ownsRef: () => false });
  assert.equal((await request(nf.app).post('/api/summaries/description/topic/tp1/regenerate')).status, 404);
});
