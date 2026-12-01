'use strict';
// Verlinkungskonzept, Paket B4 (Archiv): purgeMeeting/meetingImpact/Router
// mit DI-Hooks `links` und `enrichTopics`; ohne Hooks unveraendertes Verhalten.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const Database = require('better-sqlite3');
const archiveLib = require('../lib/archive');
const { runProgressMigrations, deleteForRefs } = require('../lib/progress');
const { runLinksSchemaMigrations } = require('../lib/links/schema');

const NOW = '2026-01-01T00:00:00.000Z';

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, created_at TEXT);
    CREATE TABLE meetings (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE topics (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE todos (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, done INTEGER NOT NULL DEFAULT 0, created_at TEXT);
    CREATE TABLE themes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE theme_links (id TEXT PRIMARY KEY, theme_id TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE attachments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL,
      filename TEXT NOT NULL, stored_as TEXT NOT NULL, mime_type TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE stack_frames (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL,
      next_step_note TEXT NOT NULL, pushed_at TEXT NOT NULL, popped_at TEXT);
    CREATE TABLE ai_artifacts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL,
      feature TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
  `);
  archiveLib.runArchiveMigrations(db);
  runProgressMigrations(db);
  runLinksSchemaMigrations(db);
  db.prepare("INSERT INTO users VALUES ('u1','u1',?)").run(NOW);
  db.prepare("INSERT INTO meetings VALUES ('m1','u1','M1',?)").run(NOW);
  db.prepare("INSERT INTO meetings VALUES ('m2','u1','M2',?)").run(NOW);
  return db;
}

function seedLinked(db) {
  // Item i1: Anker a1 in m1, Ablage a2 in m2; eigenstaendig s1 in m1.
  db.prepare("INSERT INTO items VALUES ('i1','u1','topic','a1',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('a1','m1','Item',?,'i1')").run(NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('a2','m2','Item',?,'i1')").run(NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at) VALUES ('s1','m1','Solo',?)").run(NOW);
  db.prepare("INSERT INTO themes VALUES ('th1','u1','T',?)").run(NOW);
  for (const id of ['a1', 's1']) {
    db.prepare("INSERT INTO theme_links VALUES (?,?,?,?,?)").run(`l-${id}`, 'th1', 'topic', id, NOW);
    db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,size,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(`att-${id}`, 'u1', 'topic', id, 'f', `stored-${id}`, 10, NOW);
  }
}

// Minimaler Stub fuer links.detachPlacements/classifyForRemoval (echte Ops: Paket B1).
function stubLinks(db, calls) {
  const classify = (refs) => {
    const orphanRefs = []; const linkedRefs = [];
    for (const r of refs) {
      const row = db.prepare('SELECT item_id FROM topics WHERE id=?').get(r.refId);
      if (!row || !row.item_id) { orphanRefs.push(r); continue; }
      linkedRefs.push(r);
      const others = db.prepare('SELECT COUNT(*) c FROM topics WHERE item_id=? AND id NOT IN (' + refs.map(() => '?').join(',') + ')')
        .get(row.item_id, ...refs.map((x) => x.refId)).c;
      if (others === 0) orphanRefs.push(r);
    }
    return { orphanRefs, linkedRefs };
  };
  return {
    classifyForRemoval: (_db, refs) => classify(refs),
    detachPlacements: (_db, refs) => { calls.push({ fn: 'detach', refs }); return { orphanRefs: classify(refs).orphanRefs }; },
    reanchorAwayFromMeeting: (_db, meetingId) => { calls.push({ fn: 'reanchor', meetingId }); return { reanchored: 0 }; },
  };
}

test('purgeMeeting mit links: Kind-Daten verknuepfter Ablagen bleiben, eigenstaendige werden geloescht', () => {
  const db = mkDb();
  seedLinked(db);
  archiveLib.archive(db, 'u1', 'meeting', 'm1', NOW);
  const calls = [];
  const res = archiveLib.purgeMeeting(db, { deleteForRefs }, 'u1', 'm1', stubLinks(db, calls));
  assert.equal(res.deleted.topics, 2);
  assert.equal(res.deleted.attachments, 1); // nur s1
  assert.deepEqual(res.storedFiles, ['stored-s1']);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM attachments WHERE ref_id='a1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM theme_links WHERE ref_id='a1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM theme_links WHERE ref_id='s1'").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM topics WHERE id='a2'").get().c, 1);
  assert.equal(calls[0].fn, 'detach');
  assert.equal(calls[0].refs.length, 2);
});

test('purgeMeeting mit links: Item ohne andere Ablage -> Kind-Daten werden mitgeloescht', () => {
  const db = mkDb();
  seedLinked(db);
  db.prepare("DELETE FROM topics WHERE id='a2'").run(); // nur noch a1 (degeneriert)
  archiveLib.archive(db, 'u1', 'meeting', 'm1', NOW);
  const res = archiveLib.purgeMeeting(db, { deleteForRefs }, 'u1', 'm1', stubLinks(db, []));
  assert.equal(res.deleted.attachments, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM theme_links').get().c, 0);
});

test('purgeMeeting: ignoriert orphanRefs, die nicht zu diesem Meeting gehoeren (Defense-in-Depth)', () => {
  const db = mkDb();
  seedLinked(db);
  archiveLib.archive(db, 'u1', 'meeting', 'm1', NOW);
  const evil = {
    classifyForRemoval: () => ({ orphanRefs: [], linkedRefs: [] }),
    reanchorAwayFromMeeting: () => ({ reanchored: 0 }),
    detachPlacements: () => ({ orphanRefs: [{ refType: 'topic', refId: 'a2' }, { refType: 'todo', refId: 's1' }] }),
  };
  const res = archiveLib.purgeMeeting(db, { deleteForRefs }, 'u1', 'm1', evil);
  assert.equal(res.deleted.attachments, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments').get().c, 2);
});

test('purgeMeeting: Fehler im Hook rollt alles zurueck', () => {
  const db = mkDb();
  seedLinked(db);
  archiveLib.archive(db, 'u1', 'meeting', 'm1', NOW);
  const bad = { ...stubLinks(db, []), detachPlacements: () => { throw new Error('boom'); } };
  assert.throws(() => archiveLib.purgeMeeting(db, { deleteForRefs }, 'u1', 'm1', bad));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meetings').get().c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments').get().c, 2);
});

test('meetingImpact: ohne links unveraendert (kein linkedPlacements), mit links nur orphans + linkedPlacements', () => {
  const db = mkDb();
  seedLinked(db);
  const plain = archiveLib.meetingImpact(db, 'u1', 'm1');
  assert.equal(plain.attachments, 2);
  assert.equal('linkedPlacements' in plain, false);
  const withLinks = archiveLib.meetingImpact(db, 'u1', 'm1', stubLinks(db, []));
  assert.equal(withLinks.topics, 2);
  assert.equal(withLinks.attachments, 1);
  assert.equal(withLinks.themeLinks, 1);
  assert.equal(withLinks.linkedPlacements, 1);
});

test('meetingImpact: nur verknuepfte Zeilen -> Kind-Daten-Zaehler 0', () => {
  const db = mkDb();
  seedLinked(db);
  const imp = archiveLib.meetingImpact(db, 'u1', 'm2', stubLinks(db, []));
  assert.equal(imp.topics, 1);
  assert.equal(imp.attachments, 0);
  assert.equal(imp.linkedPlacements, 1);
});

function mkApp(db, extra) {
  const app = express();
  app.use(express.json());
  const fail = (res, status, code, msg, ex) => res.status(status).json({ error: msg, code, ...(ex || {}) });
  app.use('/api/archive', archiveLib.createArchiveRouter({
    db, requireAuth: (req, res, next) => { req.session = { uid: 'u1' }; next(); },
    uid: (req) => req.session.uid,
    parseMeeting: (m, topics) => ({ id: m.id, topics: topics.map((t) => ({ id: t.id, title: t.title })) }),
    parseTopic: (t) => t,
    progress: { deleteForRefs, summaryFor: () => new Map() },
    fail, buildFtsQuery: (q) => q, uploadsDir: '/nonexistent-uploads', ...extra,
  }));
  return app;
}

test('Router: Archivieren ruft reanchorAwayFromMeeting in der Transaktion (nur bei Aenderung)', async () => {
  const db = mkDb();
  seedLinked(db);
  const calls = [];
  const app = mkApp(db, { links: stubLinks(db, calls) });
  const r1 = await request(app).post('/api/archive/meeting/m1').send({});
  assert.equal(r1.status, 200);
  assert.equal(calls.filter((c) => c.fn === 'reanchor').length, 1);
  assert.equal(calls[0].meetingId, 'm1');
  await request(app).post('/api/archive/meeting/m1').send({}); // alreadyArchived
  assert.equal(calls.filter((c) => c.fn === 'reanchor').length, 1);
});

test('Router: Fehler im reanchor-Hook rollt das Archivieren zurueck (500)', async () => {
  const db = mkDb();
  seedLinked(db);
  const links = { ...stubLinks(db, []), reanchorAwayFromMeeting: () => { throw new Error('boom'); } };
  const origErr = console.error; console.error = () => {};
  const r = await request(mkApp(db, { links })).post('/api/archive/meeting/m1').send({});
  console.error = origErr;
  assert.equal(r.status, 500);
  assert.equal(archiveLib.isArchived(db, 'meeting', 'm1'), false);
});

test('Router: Preflight liefert linkedPlacements nur mit links', async () => {
  const db = mkDb();
  seedLinked(db);
  const a = await request(mkApp(db)).get('/api/archive/meeting/m1/preflight');
  assert.equal('linkedPlacements' in a.body.impact, false);
  const b = await request(mkApp(db, { links: stubLinks(db, []) })).get('/api/archive/meeting/m1/preflight');
  assert.equal(b.body.impact.linkedPlacements, 1);
});

test('Router: GET /meetings/:id nutzt enrichTopics (linkInfo/contacts/aiSummary/progress)', async () => {
  const db = mkDb();
  seedLinked(db);
  archiveLib.archive(db, 'u1', 'meeting', 'm1', NOW);
  let seenUser = null; let seenRows = 0; let summaryCalls = 0;
  const enrichTopics = (userId, rows) => {
    seenUser = userId; seenRows = rows.length;
    return new Map([['a1', { linkInfo: { linked: true }, contacts: [{ id: 'c' }], aiSummary: 'S', progress: { x: 1 } }]]);
  };
  const r = await request(mkApp(db, { enrichTopics, progress: { deleteForRefs, summaryFor: () => { summaryCalls += 1; return new Map(); } } })).get('/api/archive/meetings/m1');
  assert.equal(r.status, 200);
  assert.equal(seenUser, 'u1');
  assert.equal(seenRows, 2);
  assert.equal(summaryCalls, 0, 'progress.summaryFor wird bei enrichTopics uebersprungen');
  const a1 = r.body.topics.find((t) => t.id === 'a1');
  assert.deepEqual(a1.linkInfo, { linked: true });
  assert.equal(a1.aiSummary, 'S');
  assert.deepEqual(a1.progress, { x: 1 });
  const s1 = r.body.topics.find((t) => t.id === 's1');
  assert.equal(s1.linkInfo, undefined);
  assert.equal(s1.progress, null);
  assert.equal(r.body.readOnly, true);
});

test('Router: ohne enrichTopics unveraendert; ungueltige DI-Typen werden abgelehnt', async () => {
  const db = mkDb();
  seedLinked(db);
  archiveLib.archive(db, 'u1', 'meeting', 'm1', NOW);
  const r = await request(mkApp(db)).get('/api/archive/meetings/m1');
  assert.equal(r.status, 200);
  assert.equal(r.body.topics[0].linkInfo, undefined);
  assert.throws(() => mkApp(db, { enrichTopics: 'x' }), /enrichTopics/);
  assert.throws(() => mkApp(db, { links: 'x' }), /links/);
  // alles-oder-nichts
  assert.throws(() => mkApp(db, { links: { reanchorAwayFromMeeting() {}, classifyForRemoval() {} } }), /detachPlacements/);
  assert.throws(() => mkApp(db, { links: { detachPlacements() {}, classifyForRemoval() {} } }), /reanchorAwayFromMeeting/);
  assert.throws(() => archiveLib.purgeMeeting(db, { deleteForRefs }, 'u1', 'm1', { detachPlacements() {} }), TypeError);
  assert.throws(() => archiveLib.meetingImpact(db, 'u1', 'm1', { classifyForRemoval() {} }), TypeError);
  assert.equal(archiveLib.assertLinksHooks(null), false);
});
