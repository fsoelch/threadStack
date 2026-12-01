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
const { canonicalRef: linksCanonical, canonicalRefs: linksCanonicalRefs } = require('../lib/links/read');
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

const withData = (db, refs) => {
  const m = linksCanonicalRefs(db, refs);
  return refs.map((r) => { const c = m.get(`${r.refType}:${r.refId}`); return { ...r, dataRefType: c.refType, dataRefId: c.refId }; });
};

test('forRefs ohne dataRef-Felder: Artefakt am Anker bleibt fuer die Ablage unsichtbar (Identitaet)', () => {
  const db = mkDb(); artifactAt(db, 'todo', 'td1');
  const m = service.forRefs(db, 'u1', [{ refType: 'topic', refId: 'tp1' }], { settings: ENABLED });
  assert.equal(m.get('topic:tp1').description.status, 'not_applicable');
});

test('forRefs mit dataRef-Feldern: Ablage zeigt Artefakt des Ankers, Key bleibt angefragter Ref', () => {
  const db = mkDb(); artifactAt(db, 'todo', 'td1');
  const refs = [{ refType: 'topic', refId: 'tp1' }, { refType: 'todo', refId: 'td1' }, { refType: 'topic', refId: 'tpS' }];
  const m = service.forRefs(db, 'u1', withData(db, refs), { settings: ENABLED });
  assert.equal(m.get('topic:tp1').description.status, 'ready');
  assert.equal(m.get('topic:tp1').description.text, 'Kurz');
  assert.equal(m.get('todo:td1').description.status, 'ready');
  assert.equal(m.get('topic:tpS').description.status, 'not_applicable');
});

test('forRefs: Scheduler-Status am Daten-Ref; fremder Ref bleibt draussen; ungueltige dataRef-Felder -> Identitaet', () => {
  const db = mkDb();
  const asked = [];
  const scheduler = { status: (u, kind, t, id) => { asked.push(`${kind}:${t}:${id}`); return kind === 'description' ? { state: 'pending' } : null; } };
  const refs = withData(db, [{ refType: 'topic', refId: 'tp1' }]);
  assert.equal(service.forRefs(db, 'u2', refs, { settings: ENABLED, scheduler }).size, 0);
  const m1 = service.forRefs(db, 'u1', refs, { settings: ENABLED, scheduler });
  assert.equal(m1.get('topic:tp1').description.status, 'pending');
  assert.ok(asked.includes('description:todo:td1'));
  artifactAt(db, 'topic', 'tpS');
  const m2 = service.forRefs(db, 'u1', [{ refType: 'topic', refId: 'tpS', dataRefType: 'evil', dataRefId: 5 }], { settings: ENABLED });
  assert.equal(m2.get('topic:tpS').description.status, 'ready');
});

function counting(db) {
  const state = { n: 0 };
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          const st = target.prepare(sql);
          return new Proxy(st, {
            get(x, p) {
              if (p === 'all' || p === 'get' || p === 'run') return (...a) => { state.n++; return x[p](...a); };
              const v = x[p]; return typeof v === 'function' ? v.bind(x) : v;
            },
          });
        };
      }
      const v = target[prop]; return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db: proxy, state };
}

test('GET /summaries mit canonicalRefs: Statement-Zahl unabhaengig von der Ref-Anzahl (kein N+1 durch Kanonisierung)', async () => {
  const db = mkDb();
  // 40 verknuepfte Items (Anker = ToDo, Ablage = Thema); Refs sind ToDos (die
  // Archiv-Pruefung fuer Themen-Refs deckt der forRefs-Budget-Test unten ab).
  for (let i = 0; i < 40; i++) {
    db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,'u1','M','#000',0,'t')").run(`mx${i}`);
    db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,'u1','todo',?,'t','t')").run(`ix${i}`, `x${i}`);
    db.prepare("INSERT INTO todos(id,user_id,title,description,created_at,item_id) VALUES (?,'u1','T',?,'t',?)").run(`x${i}`, LONG, `ix${i}`);
    db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at,item_id) VALUES (?,?,'T',?,'t',?)").run(`y${i}`, `mx${i}`, LONG, `ix${i}`);
  }
  const run = async (n) => {
    const { db: cdb, state } = counting(db);
    const { app } = mkApp(cdb, { canonicalRefs: (refs) => linksCanonicalRefs(cdb, refs) });
    const refs = Array.from({ length: n }, (_, i) => `todo:x${i}`).join(',');
    const r = await request(app).get(`/api/summaries?refs=${refs}`);
    assert.equal(r.status, 200);
    assert.equal(Object.keys(r.body.summaries).length, n);
    return state.n;
  };
  const small = await run(2);
  const big = await run(40);
  assert.equal(big, small);
});

test('service.forRefs: Archiv-Pruefung fuer Themen-Refs gebuendelt (N=2 vs N=40 gleiche Statement-Zahl)', () => {
  const db = mkDb();
  for (let i = 0; i < 40; i++) {
    db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,'u1','M','#000',0,'t')").run(`ma${i}`);
    db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at) VALUES (?,?,'T',?,'t')").run(`z${i}`, `ma${i}`, LONG);
  }
  // Jedes zweite Meeting archiviert -> Ergebnis muss weiterhin pro Ref stimmen.
  for (let i = 0; i < 40; i += 2) {
    db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting',?,'u1','t')").run(`ma${i}`);
  }
  const run = (n) => {
    const { db: cdb, state } = counting(db);
    const items = Array.from({ length: n }, (_, i) => ({ refType: 'topic', refId: `z${i}` }));
    // Scheduler-Stub meldet "pending" -> sichtbar, welche Refs anwendbar sind.
    const scheduler = { status: () => ({ state: 'pending' }) };
    const res = service.forRefs(cdb, 'u1', items, { settings: ENABLED, scheduler });
    assert.equal(res.size, n);
    for (let i = 0; i < n; i++) {
      const view = res.get(`topic:z${i}`);
      // archiviert -> not_applicable; nicht archiviert -> Beschreibung anwendbar
      assert.equal(view.description.status, i % 2 === 0 ? 'not_applicable' : 'pending', `z${i}`);
    }
    return state.n;
  };
  const small = run(2);
  const big = run(40);
  assert.equal(big, small, `Statements N=40: ${big}, N=2: ${small}`);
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
  const { app } = mkApp(db, { canonicalRefs: (refs) => linksCanonicalRefs(db, refs) });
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

test('Router regenerate: werfendes canonicalRef -> 500, nichts eingeplant', async () => {
  const db = mkDb();
  const { app, enqueued } = mkApp(db, { canonicalRef: () => { throw new Error('boom'); } });
  const r = await request(app).post('/api/summaries/description/topic/tp1/regenerate');
  assert.equal(r.status, 500);
  assert.equal(enqueued.length, 0);
});

test('GET /summaries: kaputter canonicalRefs-Eintrag -> 500; fehlender Eintrag = Identitaet; makeCanonBatch/dataRefOf', async () => {
  const db = mkDb();
  const broken = mkApp(db, { canonicalRefs: () => new Map([['topic:tp1', { refType: 'evil', refId: 'x' }]]) });
  const r = await request(broken.app).get('/api/summaries?refs=topic:tp1');
  assert.equal(r.status, 500);
  const missing = mkApp(db, { canonicalRefs: () => new Map() });
  assert.equal((await request(missing.app).get('/api/summaries?refs=topic:tp1')).status, 200);
  const { makeCanonBatch, dataRefOf } = require('../lib/links/canon');
  const items = [{ refType: 'topic', refId: 'a' }];
  assert.equal(makeCanonBatch()(items), items);
  assert.deepEqual(makeCanonBatch(() => new Map())(items), items);
  assert.deepEqual(makeCanonBatch(() => new Map([['topic:a', { refType: 'todo', refId: 'b' }]]))(items),
    [{ refType: 'topic', refId: 'a', dataRefType: 'todo', dataRefId: 'b' }]);
  assert.throws(() => makeCanonBatch(() => null)(items));
  assert.deepEqual(dataRefOf({ refType: 'topic', refId: 'a', dataRefType: 'contact', dataRefId: 'z' }), { refType: 'topic', refId: 'a' });
});
