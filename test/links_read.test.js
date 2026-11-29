'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runArchiveMigrations } = require('../lib/archive/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const { canonicalRef, canonicalRefs, linkInfoFor, itemDoneOf, placementsOf } = require('../lib/links/read');

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1');
  u.run('u2', 'u2');
  return db;
}

// Zaehlt ausgefuehrte Queries (all/get/run) ueber einen db.prepare-Wrapper.
function counting(db) {
  const state = { n: 0 };
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql) => {
          const st = target.prepare(sql);
          return new Proxy(st, {
            get(s, p) {
              if (p === 'all' || p === 'get' || p === 'run') return (...a) => { state.n++; return s[p](...a); };
              const v = s[p];
              return typeof v === 'function' ? v.bind(s) : v;
            },
          });
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db: proxy, state };
}

const meeting = (db, id, user, title, color, sort, created) =>
  db.prepare('INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,?,?,?,?)')
    .run(id, user, title, color, sort, created);
const topic = (db, id, mid, item, done = 0) =>
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id,done) VALUES (?,?,'x','t',?,?)").run(id, mid, item, done);
const todo = (db, id, user, item, done = 0) =>
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id,done) VALUES (?,?,'x','t',?,?)").run(id, user, item, done);
const item = (db, id, user, type, ref) =>
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,'t','t')").run(id, user, type, ref);
const archive = (db, mid) =>
  db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting',?,'u1','t')").run(mid);

test('itemDoneOf: Regel aktive/alle Ablagen', () => {
  assert.equal(itemDoneOf([]), false);
  assert.equal(itemDoneOf(undefined), false);
  assert.equal(itemDoneOf([{ done: true, archived: false }, { done: true, archived: false }]), true);
  assert.equal(itemDoneOf([{ done: true, archived: false }, { done: false, archived: false }]), false);
  // archivierte Ablage offen, aktive erledigt -> insgesamt erledigt
  assert.equal(itemDoneOf([{ done: true, archived: false }, { done: false, archived: true }]), true);
  // alle archiviert: alle muessen erledigt sein
  assert.equal(itemDoneOf([{ done: true, archived: true }, { done: false, archived: true }]), false);
  assert.equal(itemDoneOf([{ done: true, archived: true }, { done: true, archived: true }]), true);
});

test('canonicalRef/canonicalRefs: Anker, eigenstaendig, unbekannt, ungueltig', () => {
  const db = mkDb();
  meeting(db, 'm1', 'u1', 'A', '#111111', 0, '1');
  meeting(db, 'm2', 'u1', 'B', '#222222', 1, '2');
  item(db, 'i1', 'u1', 'topic', 'p1');
  topic(db, 'p1', 'm1', 'i1');
  topic(db, 'p2', 'm2', 'i1');
  todo(db, 'd1', 'u1', 'i1');
  topic(db, 'p3', 'm1', null);

  assert.deepEqual(canonicalRef(db, { refType: 'topic', refId: 'p2' }), { refType: 'topic', refId: 'p1' });
  assert.deepEqual(canonicalRef(db, { refType: 'todo', refId: 'd1' }), { refType: 'topic', refId: 'p1' });
  assert.deepEqual(canonicalRef(db, { refType: 'topic', refId: 'p1' }), { refType: 'topic', refId: 'p1' });
  assert.deepEqual(canonicalRef(db, { refType: 'topic', refId: 'p3' }), { refType: 'topic', refId: 'p3' });
  assert.deepEqual(canonicalRef(db, { refType: 'topic', refId: 'gibtsnicht' }), { refType: 'topic', refId: 'gibtsnicht' });

  const m = canonicalRefs(db, [
    { refType: 'topic', refId: 'p2' }, { refType: 'topic', refId: 'p2' },
    { refType: 'bogus', refId: 'x' }, { refType: 'topic', refId: 5 }, null,
    { refType: 'todo', refId: 'x'.repeat(101) },
  ]);
  assert.equal(m.size, 1);
  assert.deepEqual(m.get('topic:p2'), { refType: 'topic', refId: 'p1' });
  assert.equal(canonicalRefs(db, 'kein array').size, 0);
  assert.equal(canonicalRefs(db, []).size, 0);
});

test('Todo als Anker wird aufgeloest', () => {
  const db = mkDb();
  meeting(db, 'm1', 'u1', 'A', '#111111', 0, '1');
  item(db, 'i1', 'u1', 'todo', 'd1');
  todo(db, 'd1', 'u1', 'i1');
  topic(db, 'p1', 'm1', 'i1');
  assert.deepEqual(canonicalRef(db, { refType: 'topic', refId: 'p1' }), { refType: 'todo', refId: 'd1' });
});

test('linkInfoFor: eigenstaendige Eintraege', () => {
  const db = mkDb();
  meeting(db, 'm1', 'u1', 'Jour fixe', '#abcdef', 0, '1');
  topic(db, 'p1', 'm1', null, 1);
  todo(db, 'd1', 'u1', null, 0);
  const m = linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'p1' }, { refType: 'todo', refId: 'd1' }]);
  assert.deepEqual(m.get('topic:p1'), {
    id: null, linked: false, allDone: true,
    placements: [{ refType: 'topic', refId: 'p1', location: 'meeting', meetingId: 'm1',
      meetingTitle: 'Jour fixe', meetingColor: '#abcdef', archived: false, done: true, isCurrent: true }],
  });
  assert.deepEqual(m.get('todo:d1'), {
    id: null, linked: false, allDone: false,
    placements: [{ refType: 'todo', refId: 'd1', location: 'todos', meetingId: null,
      meetingTitle: null, meetingColor: null, archived: false, done: false, isCurrent: true }],
  });
});

test('linkInfoFor: verknuepftes Item, Sortierung, isCurrent, allDone', () => {
  const db = mkDb();
  meeting(db, 'mA', 'u1', 'A', '#aaaaaa', 2, '1');
  meeting(db, 'mB', 'u1', 'B', '#bbbbbb', 1, '2');
  meeting(db, 'mC', 'u1', 'C', '#cccccc', 0, '3'); // archiviert
  archive(db, 'mC');
  item(db, 'i1', 'u1', 'topic', 'pA');
  topic(db, 'pA', 'mA', 'i1', 1);
  topic(db, 'pB', 'mB', 'i1', 1);
  topic(db, 'pC', 'mC', 'i1', 0); // archiviert+offen zaehlt nicht
  todo(db, 'd1', 'u1', 'i1', 1);

  const m = linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'pA' }, { refType: 'topic', refId: 'pC' }]);
  const a = m.get('topic:pA');
  assert.equal(a.id, 'i1');
  assert.equal(a.linked, true);
  assert.equal(a.allDone, true);
  assert.deepEqual(a.placements.map((p) => p.refId), ['pA', 'd1', 'pB', 'pC']);
  assert.deepEqual(a.placements.map((p) => p.isCurrent), [true, false, false, false]);
  assert.equal(a.placements[3].archived, true);
  assert.equal(a.placements[3].done, false);
  assert.equal(a.placements[1].location, 'todos');

  const c = m.get('topic:pC');
  assert.deepEqual(c.placements.map((p) => p.refId), ['pC', 'd1', 'pB', 'pA']);
  assert.equal(c.placements.filter((p) => p.isCurrent).length, 1);
  assert.equal(c.allDone, true);
});

test('linkInfoFor: nicht alle erledigt, alle archiviert', () => {
  const db = mkDb();
  meeting(db, 'mA', 'u1', 'A', '#aaaaaa', 0, '1');
  meeting(db, 'mB', 'u1', 'B', '#bbbbbb', 1, '2');
  item(db, 'i1', 'u1', 'topic', 'pA');
  topic(db, 'pA', 'mA', 'i1', 1);
  topic(db, 'pB', 'mB', 'i1', 0);
  assert.equal(linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'pA' }]).get('topic:pA').allDone, false);
  archive(db, 'mA');
  archive(db, 'mB');
  assert.equal(linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'pA' }]).get('topic:pA').allDone, false);
  db.prepare("UPDATE topics SET done=1").run();
  assert.equal(linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'pA' }]).get('topic:pA').allDone, true);
});

test('linkInfoFor: fremde und unbekannte Refs fehlen; Fremd-Ablagen leaken nicht', () => {
  const db = mkDb();
  meeting(db, 'mA', 'u1', 'Geheim', '#aaaaaa', 0, '1');
  meeting(db, 'mX', 'u2', 'Fremd', '#bbbbbb', 0, '1');
  item(db, 'i1', 'u1', 'topic', 'pA');
  topic(db, 'pA', 'mA', 'i1');
  todo(db, 'd1', 'u1', 'i1');
  topic(db, 'pX', 'mX', null);
  todo(db, 'dX', 'u2', null);
  const refs = [{ refType: 'topic', refId: 'pA' }, { refType: 'topic', refId: 'pX' },
    { refType: 'todo', refId: 'dX' }, { refType: 'todo', refId: 'nix' }];
  const m = linkInfoFor(db, 'u2', refs);
  assert.deepEqual([...m.keys()].sort(), ['todo:dX', 'topic:pX']);
  const m1 = linkInfoFor(db, 'u1', refs);
  assert.deepEqual([...m1.keys()].sort(), ['topic:pA']);
  assert.equal(linkInfoFor(db, 'u2', [{ refType: 'topic', refId: 'pA' }]).size, 0);
  // Fremd-Ablage im selben Item wird nicht ausgegeben (defensiv)
  topic(db, 'pX2', 'mX', 'i1');
  const p = linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'pA' }]).get('topic:pA').placements.map((x) => x.refId);
  assert.deepEqual(p.sort(), ['d1', 'pA']);
});

test('linkInfoFor: Eingabe wird validiert/dedupliziert', () => {
  const db = mkDb();
  assert.equal(linkInfoFor(db, 'u1', []).size, 0);
  assert.equal(linkInfoFor(db, 'u1', null).size, 0);
  assert.equal(linkInfoFor(db, 'u1', [{ refType: "topic'; DROP TABLE topics;--", refId: 'a' }]).size, 0);
  // SQL-artige IDs werden nur als Daten behandelt
  assert.equal(linkInfoFor(db, 'u1', [{ refType: 'topic', refId: "' OR 1=1 --" }]).size, 0);
});

test('placementsOf: gleiche Form ohne isCurrent, nutzergebunden', () => {
  const db = mkDb();
  meeting(db, 'mA', 'u1', 'A', '#aaaaaa', 0, '1');
  item(db, 'i1', 'u1', 'topic', 'pA');
  topic(db, 'pA', 'mA', 'i1');
  todo(db, 'd1', 'u1', 'i1', 1);
  const p = placementsOf(db, 'u1', 'i1');
  assert.deepEqual(p.map((x) => x.refId), ['d1', 'pA']);
  assert.ok(p.every((x) => !('isCurrent' in x) && !('_m' in x)));
  assert.deepEqual(placementsOf(db, 'u2', 'i1'), []);
  assert.deepEqual(placementsOf(db, 'u1', 'nix'), []);
  assert.deepEqual(placementsOf(db, 'u1', null), []);
});

function seedMany(db, n) {
  // Je Item: Ablage in eigenem Meeting ma_i plus (gerade i) Topic in mb_i bzw. (ungerade i) Todo.
  const refs = [];
  for (let i = 0; i < n; i++) {
    meeting(db, `ma_${i}`, 'u1', `A${i}`, '#123456', i, '1');
    meeting(db, `mb_${i}`, 'u1', `B${i}`, '#123456', i, '2');
    item(db, `it${i}`, 'u1', 'topic', `pa${i}`);
    topic(db, `pa${i}`, `ma_${i}`, `it${i}`);
    if (i % 2 === 0) {
      topic(db, `pb${i}`, `mb_${i}`, `it${i}`);
      refs.push({ refType: 'topic', refId: `pb${i}` });
    } else {
      todo(db, `d${i}`, 'u1', `it${i}`);
      refs.push({ refType: 'todo', refId: `d${i}` });
    }
  }
  return refs;
}

test('dangling item_id ohne items-Zeile: Ref unveraendert, LinkInfo nicht verknuepft', () => {
  const db = mkDb();
  db.pragma('foreign_keys = OFF');
  meeting(db, 'm1', 'u1', 'A', '#111111', 0, '1');
  topic(db, 'p1', 'm1', 'weg');
  assert.deepEqual(canonicalRef(db, { refType: 'topic', refId: 'p1' }), { refType: 'topic', refId: 'p1' });
  const li = linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'p1' }]).get('topic:p1');
  assert.equal(li.id, 'weg');
  assert.equal(li.linked, false);
  assert.equal(li.placements.length, 1);
  assert.equal(li.placements[0].isCurrent, true);
});

test('Sortierung: gleiche sort_order -> meetings.created_at, dann refId', () => {
  const db = mkDb();
  meeting(db, 'm1', 'u1', 'Neu', '#111111', 5, '2025-03');
  meeting(db, 'm2', 'u1', 'Alt', '#222222', 5, '2025-01');
  meeting(db, 'm3', 'u1', 'Mitte', '#333333', 5, '2025-02');
  item(db, 'i1', 'u1', 'topic', 'p1');
  topic(db, 'p1', 'm1', 'i1');
  topic(db, 'p2', 'm2', 'i1');
  topic(db, 'p3', 'm3', 'i1');
  const ids = placementsOf(db, 'u1', 'i1').map((p) => p.refId);
  assert.deepEqual(ids, ['p2', 'p3', 'p1']);
  const li = linkInfoFor(db, 'u1', [{ refType: 'topic', refId: 'p1' }]).get('topic:p1');
  assert.deepEqual(li.placements.map((p) => p.refId), ['p1', 'p2', 'p3']);
});

test('Query-Anzahl von canonicalRefs/linkInfoFor ist bei 200 Refs konstant', () => {
  const small = mkDb();
  const refsSmall = seedMany(small, 4);
  const big = mkDb();
  const refsBig = seedMany(big, 200);
  assert.equal(refsBig.length, 200);

  const cs = counting(small);
  canonicalRefs(cs.db, refsSmall);
  const cb = counting(big);
  const resBig = canonicalRefs(cb.db, refsBig);
  assert.equal(cb.state.n, cs.state.n);
  assert.ok(cb.state.n <= 3, `canonicalRefs: ${cb.state.n} Queries`);
  assert.equal(resBig.size, 200);

  const ls = counting(small);
  linkInfoFor(ls.db, 'u1', refsSmall);
  const lb = counting(big);
  const infoBig = linkInfoFor(lb.db, 'u1', refsBig);
  assert.equal(lb.state.n, ls.state.n);
  assert.ok(lb.state.n <= 5, `linkInfoFor: ${lb.state.n} Queries`);
  assert.equal(infoBig.size, 200);
  for (const info of infoBig.values()) {
    assert.equal(info.linked, true);
    assert.equal(info.placements.filter((p) => p.isCurrent).length, 1);
  }
});
