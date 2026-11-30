'use strict';
// Hinweis: Der Export-Rate-Limiter erlaubt 5 Exporte/Minute je Nutzer -> max. 5 Requests in dieser Datei.
// Verlinkungskonzept, Paket B4 (Export): ToDo-Export findet Themen ueber den
// kanonischen Ref (Anker); Status/Zeile bleibt je Ablage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const Database = require('better-sqlite3');
const exportRoutes = require('../export');
const archiveLib = require('../lib/archive');
const { runLinksSchemaMigrations } = require('../lib/links/schema');

const NOW = '2026-01-01T00:00:00.000Z';

function mkDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE meetings (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, created_at TEXT);
    CREATE TABLE topics (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, title TEXT, done INTEGER NOT NULL DEFAULT 0, created_at TEXT);
    CREATE TABLE todos (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, description TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL DEFAULT '', result_date TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT);
    CREATE TABLE themes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, description TEXT NOT NULL DEFAULT '', parent_id TEXT, sort_order INTEGER DEFAULT 0, created_at TEXT);
    CREATE TABLE theme_links (id TEXT PRIMARY KEY, theme_id TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL, created_at TEXT);
  `);
  archiveLib.runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  db.prepare("INSERT INTO users VALUES ('u1')").run();
  db.prepare("INSERT INTO meetings VALUES ('m1','u1','M',?)").run(NOW);
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th1','u1','ANKER-THEMA',?)").run(NOW);
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th2','u1','EIGEN-THEMA',?)").run(NOW);
  return db;
}

function app(db, itemLevel = true) {
  const a = express();
  const fail = (res, status, code, msg) => res.status(status).json({ error: msg, code });
  exportRoutes(a, { db, requireAuth: (req, res, next) => { req.session = { uid: 'u1' }; next(); }, fail, apiBase: '/api', itemLevel });
  return a;
}

const xmlOf = async (db, q = 'scope=todos&format=xml', itemLevel = true) => {
  const r = await request(app(db, itemLevel)).get(`/api/export?${q}`).buffer(true).parse((res, cb) => {
    let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => cb(null, d));
  });
  assert.equal(r.status, 200);
  return r.body;
};

test('ToDo-Export: Todo ist Nicht-Anker -> Themen des Ankers (Topic) werden gefunden', async () => {
  const db = mkDb();
  db.prepare("INSERT INTO items VALUES ('i1','u1','topic','tp1',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('tp1','m1','Item',?,'i1')").run(NOW);
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id) VALUES ('td1','u1','Item',?,'i1')").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l1','th1','topic','tp1',?)").run(NOW);
  const xml = await xmlOf(db);
  assert.match(xml, /ANKER-THEMA/);
});

test('ToDo-Export: Todo ist Anker, Themen direkt am Todo; eigenstaendiges Todo unveraendert', async () => {
  const db = mkDb();
  db.prepare("INSERT INTO items VALUES ('i1','u1','todo','td1',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('tp1','m1','Item',?,'i1')").run(NOW);
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id) VALUES ('td1','u1','Item',?,'i1')").run(NOW);
  db.prepare("INSERT INTO todos(id,user_id,title,created_at) VALUES ('td2','u1','Solo',?)").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l1','th1','todo','td1',?)").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l2','th2','todo','td2',?)").run(NOW);
  // Fremder Nutzer: dessen Todo darf nie im Export erscheinen
  db.prepare("INSERT INTO users VALUES ('u2')").run();
  db.prepare("INSERT INTO todos(id,user_id,title,created_at) VALUES ('tdx','u2','FREMD-TODO',?)").run(NOW);
  const xml = await xmlOf(db);
  assert.match(xml, /ANKER-THEMA/);
  assert.match(xml, /EIGEN-THEMA/);
  assert.doesNotMatch(xml, /FREMD-TODO/);
});

test('ToDo-Export: Status bleibt je Ablage (openOnly nutzt done der Todo-Zeile)', async () => {
  const db = mkDb();
  db.prepare("INSERT INTO items VALUES ('i1','u1','topic','tp1',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at,item_id) VALUES ('tp1','m1','Item',0,?,'i1')").run(NOW);
  db.prepare("INSERT INTO todos(id,user_id,title,done,created_at,item_id) VALUES ('td1','u1','ERLEDIGT-HIER',1,?,'i1')").run(NOW);
  const xml = await xmlOf(db, 'scope=todos&format=xml&openOnly=1');
  assert.doesNotMatch(xml, /ERLEDIGT-HIER/);
});

test('ToDo-Export itemLevel=false: bisheriges Verhalten (kein Anker-Lookup)', async () => {
  const db = mkDb();
  db.prepare("INSERT INTO todos(id,user_id,title,created_at) VALUES ('td2','u1','Solo',?)").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l2','th2','todo','td2',?)").run(NOW);
  assert.match(await xmlOf(db, 'scope=todos&format=xml', false), /EIGEN-THEMA/);
  db.prepare("INSERT INTO items VALUES ('i1','u1','topic','tp1',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('tp1','m1','Item',?,'i1')").run(NOW);
  db.prepare("UPDATE todos SET item_id='i1' WHERE id='td2'").run();
  db.prepare("INSERT INTO theme_links VALUES ('l3','th1','topic','tp1',?)").run(NOW);
  assert.doesNotMatch(await xmlOf(db, 'scope=todos&format=xml', false), /ANKER-THEMA/);
});
