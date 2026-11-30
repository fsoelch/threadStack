'use strict';
// Paket B5 (Nachbesserung): placementsOfMany - Batch-Variante von placementsOf.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runArchiveMigrations } = require('../lib/archive/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const { placementsOf, placementsOfMany } = require('../lib/links/read');

function mkDb(nItems) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1'); u.run('u2', 'u2');
  const m = db.prepare('INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,?,?,?,?)');
  m.run('ma', 'u1', 'A', '#111111', 0, 't'); m.run('mb', 'u1', 'B', '#222222', 1, 't');
  db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting','mb','u1','t')").run();
  for (let i = 0; i < nItems; i++) {
    db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,'topic',?,'t','t')").run(`i${i}`, 'u1', `a${i}`);
    db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES (?,?,'x','t',?)").run(`a${i}`, 'ma', `i${i}`);
    db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES (?,?,'x','t',?)").run(`b${i}`, 'mb', `i${i}`);
    db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id) VALUES (?,?,'x','t',?)").run(`t${i}`, 'u1', `i${i}`);
  }
  return db;
}

function counting(db) {
  const state = { n: 0 };
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => new Proxy(target.prepare(sql), {
          get(s, p) {
            if (p === 'all' || p === 'get' || p === 'run') return (...a) => { state.n++; return s[p](...a); };
            const v = s[p];
            return typeof v === 'function' ? v.bind(s) : v;
          },
        });
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db: proxy, state };
}

test('placementsOfMany: gleiche Ergebnisse wie placementsOf je Item, nutzergebunden, dedupliziert', () => {
  const db = mkDb(3);
  const map = placementsOfMany(db, 'u1', ['i0', 'i1', 'i1', 'nix', '', null]);
  assert.deepEqual([...map.keys()].sort(), ['i0', 'i1']);
  for (const id of ['i0', 'i1']) assert.deepEqual(map.get(id), placementsOf(db, 'u1', id));
  // Reihenfolge: todos, aktive Meetings, archivierte
  assert.deepEqual(map.get('i0').map((p) => p.refId), ['t0', 'a0', 'b0']);
  assert.equal(map.get('i0')[2].archived, true);
  assert.equal(placementsOfMany(db, 'u2', ['i0']).size, 0);
  assert.equal(placementsOfMany(db, 'u1', []).size, 0);
  assert.equal(placementsOfMany(db, 'u1', undefined).size, 0);
});

test('placementsOfMany: Query-Anzahl konstant (N=2 vs N=40)', () => {
  const small = counting(mkDb(2));
  placementsOfMany(small.db, 'u1', ['i0', 'i1']);
  const bigDb = mkDb(40);
  const big = counting(bigDb);
  placementsOfMany(big.db, 'u1', Array.from({ length: 40 }, (_, i) => `i${i}`));
  assert.equal(big.state.n, small.state.n);
  assert.ok(big.state.n <= 2);
});
