'use strict';
// Verlinkungskonzept, Paket B4 (Graph): `done` von todo/topic-Knoten ist
// Item-Ebene (allDone-Regel); Knoten entstehen nur fuer den Anker.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const Database = require('better-sqlite3');
const graphRoutes = require('../graph');
const archiveLib = require('../lib/archive');
const { runLinksSchemaMigrations } = require('../lib/links/schema');

const NOW = '2026-01-01T00:00:00.000Z';

function buildDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT);
    CREATE TABLE meetings(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, created_at TEXT);
    CREATE TABLE topics(id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, title TEXT, done INTEGER NOT NULL DEFAULT 0, created_at TEXT);
    CREATE TABLE todos(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, done INTEGER NOT NULL DEFAULT 0, due_date TEXT NOT NULL DEFAULT '', created_at TEXT);
    CREATE TABLE themes(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, description TEXT NOT NULL DEFAULT '', parent_id TEXT, created_at TEXT);
    CREATE TABLE theme_links(id TEXT PRIMARY KEY, theme_id TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL, created_at TEXT, UNIQUE(theme_id, ref_id));
    CREATE TABLE knowledge_pages(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, updated_at TEXT, created_at TEXT);
    CREATE TABLE knowledge_topic_links(id TEXT PRIMARY KEY, knowledge_page_id TEXT NOT NULL, theme_id TEXT NOT NULL, created_at TEXT, UNIQUE(knowledge_page_id, theme_id));
    CREATE TABLE knowledge_links(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, page_a_id TEXT NOT NULL, page_b_id TEXT NOT NULL, created_at TEXT, UNIQUE(page_a_id, page_b_id), CHECK(page_a_id < page_b_id));
    CREATE TABLE contacts(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT, role TEXT NOT NULL DEFAULT '', created_at TEXT);
    CREATE TABLE graph_node_positions(user_id TEXT NOT NULL, node_type TEXT NOT NULL, node_id TEXT NOT NULL, x REAL, y REAL, updated_at TEXT, PRIMARY KEY(user_id, node_type, node_id));
  `);
  archiveLib.runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  db.prepare("INSERT INTO users VALUES ('u1','u')").run();
  db.prepare("INSERT INTO meetings VALUES ('m1','u1','M1',?)").run(NOW);
  db.prepare("INSERT INTO meetings VALUES ('m2','u1','M2',?)").run(NOW);
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th1','u1','T',?)").run(NOW);
  return db;
}

function buildApp(db, itemLevel = true) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { uid: 'u1' }; next(); });
  graphRoutes(app, {
    db, requireAuth: (q, s, n) => n(), uid: (req) => req.session.uid,
    ownsRef: () => true, themeDescendantIds: (id) => [id],
    fail: (res, status, code, msg) => res.status(status).json({ error: msg, code }),
    htmlToText: (h) => String(h || ''), itemLevel, NODE_TYPES: ['theme', 'knowledge', 'todo', 'topic', 'contact'],
  });
  return app;
}

async function nodes(db, itemLevel = true) {
  const r = await request(buildApp(db, itemLevel)).get('/api/graph');
  assert.equal(r.status, 200);
  return r.body.nodes;
}

function linkedTopics(db, doneA, doneB) {
  db.prepare("INSERT INTO items VALUES ('i1','u1','topic','a',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at,item_id) VALUES ('a','m1','Item',?,?,'i1')").run(doneA, NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at,item_id) VALUES ('b','m2','Item',?,?,'i1')").run(doneB, NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l1','th1','topic','a',?)").run(NOW);
}

test('Graph: Anker erledigt, andere aktive Ablage offen -> Knoten done=false (Item-Ebene)', async () => {
  const db = buildDb();
  linkedTopics(db, 1, 0);
  const n = (await nodes(db)).find((x) => x.type === 'topic' && x.id === 'a');
  assert.ok(n);
  assert.equal(n.done, false);
});

test('Graph: alle aktiven Ablagen erledigt -> done=true; nur ein Knoten fuer das Item', async () => {
  const db = buildDb();
  linkedTopics(db, 1, 1);
  const all = (await nodes(db)).filter((x) => x.type === 'topic');
  assert.equal(all.length, 1);
  assert.equal(all[0].done, true);
});

test('Graph: archivierte offene Ablage zaehlt nicht, solange aktive Ablagen existieren', async () => {
  const db = buildDb();
  linkedTopics(db, 1, 0);
  archiveLib.archive(db, 'u1', 'meeting', 'm2', NOW);
  const n = (await nodes(db)).find((x) => x.type === 'topic' && x.id === 'a');
  assert.equal(n.done, true);
});

test('Graph: Todo-Anker folgt Item-Ebene; eigenstaendige Eintraege unveraendert', async () => {
  const db = buildDb();
  db.prepare("INSERT INTO items VALUES ('i2','u1','todo','t1',?,?)").run(NOW, NOW);
  db.prepare("INSERT INTO todos(id,user_id,title,done,created_at,item_id) VALUES ('t1','u1','X',1,?,'i2')").run(NOW);
  db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at,item_id) VALUES ('c','m1','X',0,?,'i2')").run(NOW);
  db.prepare("INSERT INTO todos(id,user_id,title,done,created_at) VALUES ('t2','u1','Solo',1,?)").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l1','th1','todo','t1',?)").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l2','th1','todo','t2',?)").run(NOW);
  const ns = await nodes(db);
  assert.equal(ns.find((x) => x.id === 't1').done, false);
  assert.equal(ns.find((x) => x.id === 't2').done, true);
});

test('Graph itemLevel=false: bisheriges done der Zeile', async () => {
  const db = buildDb();
  db.prepare("INSERT INTO topics(id,meeting_id,title,done,created_at) VALUES ('a','m1','Item',1,?)").run(NOW);
  db.prepare("INSERT INTO theme_links VALUES ('l1','th1','topic','a',?)").run(NOW);
  assert.equal((await nodes(db, false)).find((x) => x.id === 'a').done, true);
});
