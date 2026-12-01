'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runArchiveMigrations } = require('../lib/archive/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const { canonicalTopicSql, canonicalTodoSql, itemOpenSql, itemDoneSql } = require('../lib/links/sql');
const { itemDoneOf } = require('../lib/links/read');

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  runArchiveMigrations(db);
  runLinksSchemaMigrations(db);
  db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES ('u','u','x','t')").run();
  return db;
}

test('Alias-Validierung: ungueltige Aliase werfen TypeError', () => {
  for (const bad of ['', 'T', "t; DROP TABLE x", 't.x', '1a', 'a b', null, undefined, 5, "t'--"]) {
    assert.throws(() => canonicalTopicSql(bad), TypeError);
    assert.throws(() => canonicalTodoSql(bad), TypeError);
    assert.throws(() => itemOpenSql(bad, 'topic'), TypeError);
  }
  assert.throws(() => itemOpenSql('t', 'meeting'), TypeError);
  assert.throws(() => itemOpenSql('t'), TypeError);
  assert.doesNotThrow(() => canonicalTopicSql('_t1'));
  // Reservierte interne Aliase (Shadowing-Schutz)
  assert.throws(() => canonicalTopicSql('li'), TypeError);
  assert.throws(() => canonicalTodoSql('li'), TypeError);
  assert.throws(() => itemOpenSql('_lk_t', 'topic'), TypeError);
  assert.throws(() => itemOpenSql('_lk_o', 'todo'), TypeError);
  assert.throws(() => itemOpenSql('_lk_a', 'todo'), TypeError);
});

test('canonicalTopicSql entspricht der Referenz-Implementierung', () => {
  assert.equal(canonicalTopicSql('t'),
    "(t.item_id IS NULL OR EXISTS (SELECT 1 FROM items li WHERE li.id = t.item_id AND li.anchor_ref_type = 'topic' AND li.anchor_ref_id = t.id))");
});

test('canonical*Sql: eigenstaendig und Anker true, Nicht-Anker false', () => {
  const db = mkDb();
  db.prepare("INSERT INTO meetings(id,user_id,title,created_at) VALUES ('m1','u','A','t'),('m2','u','B','t')").run();
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES ('i1','u','topic','p1','t','t')").run();
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('p1','m1','x','t','i1'),('p2','m2','x','t','i1'),('p3','m1','y','t',NULL)").run();
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id) VALUES ('d1','u','x','t','i1'),('d2','u','y','t',NULL)").run();
  const tp = db.prepare(`SELECT t.id FROM topics t WHERE ${canonicalTopicSql('t')} ORDER BY t.id`).all().map((r) => r.id);
  assert.deepEqual(tp, ['p1', 'p3']);
  const td = db.prepare(`SELECT d.id FROM todos d WHERE ${canonicalTodoSql('d')} ORDER BY d.id`).all().map((r) => r.id);
  assert.deepEqual(td, ['d2']); // d1 ist Nicht-Anker (Anker ist topic p1)
});

test('canonicalTodoSql: Todo-Anker ist kanonisch', () => {
  const db = mkDb();
  db.prepare("INSERT INTO meetings(id,user_id,title,created_at) VALUES ('m1','u','A','t')").run();
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES ('i1','u','todo','d1','t','t')").run();
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id) VALUES ('p1','m1','x','t','i1')").run();
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id) VALUES ('d1','u','x','t','i1')").run();
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM todos d WHERE ${canonicalTodoSql('d')}`).get().c, 1);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM topics t WHERE ${canonicalTopicSql('t')}`).get().c, 0);
});

// Aequivalenz itemOpenSql <-> itemDoneOf: alle Kombinationen aus
// (Anzahl Meeting-Ablagen 0..3 x done/archived je Ablage) x (Todo-Ablage: keine/offen/erledigt).
test('itemOpenSql ist aequivalent zu itemDoneOf fuer alle Archiv-/Done-Kombinationen', () => {
  const db = mkDb();
  const states = [
    { done: 0, arch: 0 }, { done: 1, arch: 0 }, { done: 0, arch: 1 }, { done: 1, arch: 1 },
  ];
  let combos = 0;
  let n = 0;
  const insMeeting = db.prepare("INSERT INTO meetings(id,user_id,title,created_at) VALUES (?, 'u','M','t')");
  const insArch = db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting',?,'u','t')");
  const insItem = db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,'u','topic',?,'t','t')");
  const insTopic = db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,item_id,done) VALUES (?,?, 'x','t',?,?)");
  const insTodo = db.prepare("INSERT INTO todos(id,user_id,title,created_at,item_id,done) VALUES (?,'u','x','t',?,?)");
  const todoOptions = [null, 0, 1];

  const gen = (k) => {
    if (k === 0) return [[]];
    const out = [];
    for (const rest of gen(k - 1)) for (const s of states) out.push([s, ...rest]);
    return out;
  };

  const expectations = [];
  for (let k = 0; k <= 3; k++) {
    for (const ms of gen(k)) {
      for (const todo of todoOptions) {
        if (k + (todo === null ? 0 : 1) < 2) continue; // verknuepft = mind. 2 Ablagen
        n++;
        const itemId = `i${n}`;
        const placements = [];
        const topicIds = [];
        ms.forEach((s, j) => {
          const mid = `m${n}_${j}`;
          insMeeting.run(mid);
          if (s.arch) insArch.run(mid);
          topicIds.push([`p${n}_${j}`, mid, s.done]);
          placements.push({ done: !!s.done, archived: !!s.arch });
        });
        if (todo !== null) placements.push({ done: !!todo, archived: false });
        const anchor = topicIds.length ? topicIds[0][0] : `d${n}`;
        insItem.run(itemId, anchor);
        // Anker-Typ ist fuer die Statusregel irrelevant; fuer Todo-only-Anker korrigieren
        if (!topicIds.length) db.prepare("UPDATE items SET anchor_ref_type='todo' WHERE id=?").run(itemId);
        for (const [pid, mid, d] of topicIds) insTopic.run(pid, mid, itemId, d);
        if (todo !== null) insTodo.run(`d${n}`, itemId, todo);
        expectations.push({ itemId, done: itemDoneOf(placements), ids: [...topicIds.map((x) => x[0]), ...(todo !== null ? [`d${n}`] : [])] });
        combos++;
      }
    }
  }
  assert.ok(combos > 100);

  const openTopic = db.prepare(`SELECT t.id, ${itemOpenSql('t', 'topic')} AS open FROM topics t WHERE t.item_id IS NOT NULL`).all();
  const openTodo = db.prepare(`SELECT d.id, ${itemOpenSql('d', 'todo')} AS open FROM todos d WHERE d.item_id IS NOT NULL`).all();
  const openById = new Map([...openTopic, ...openTodo].map((r) => [r.id, r.open]));
  for (const e of expectations) {
    for (const id of e.ids) { // ALLE Ablagen des Items liefern denselben Wert
      assert.equal(openById.get(id), e.done ? 0 : 1, `Item ${e.itemId} via ${id}`);
    }
  }

  // itemDoneSql ist das exakte Komplement (0/1-Integer) fuer alle Kombinationen.
  const doneTopic = db.prepare(`SELECT t.id, ${itemDoneSql('t', 'topic')} AS d FROM topics t WHERE t.item_id IS NOT NULL`).all();
  const doneTodo = db.prepare(`SELECT d.id, ${itemDoneSql('d', 'todo')} AS d FROM todos d WHERE d.item_id IS NOT NULL`).all();
  for (const r of [...doneTopic, ...doneTodo]) assert.equal(r.d, 1 - openById.get(r.id), r.id);
});

test('itemDoneSql: eigenstaendig = done-Spalte; Alias-/Art-Validierung wie itemOpenSql', () => {
  const db = mkDb();
  db.prepare("INSERT INTO meetings(id,user_id,title,created_at) VALUES ('m','u','A','t')").run();
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,done) VALUES ('a','m','x','t',0),('b','m','x','t',1)").run();
  const t = db.prepare(`SELECT t.id, ${itemDoneSql('t', 'topic')} AS d FROM topics t ORDER BY t.id`).all();
  assert.deepEqual(t.map((r) => r.d), [0, 1]);
  for (const bad of ['', 'T', '1a', 'a b', 'a;--', null, 'li', '_lk_t']) {
    assert.throws(() => itemDoneSql(bad, 'topic'), TypeError);
  }
  assert.throws(() => itemDoneSql('t', 'meeting'), TypeError);
});

test('itemOpenSql: eigenstaendig -> offen gdw. done = 0', () => {
  const db = mkDb();
  db.prepare("INSERT INTO meetings(id,user_id,title,created_at) VALUES ('m','u','A','t')").run();
  db.prepare("INSERT INTO topics(id,meeting_id,title,created_at,done) VALUES ('a','m','x','t',0),('b','m','x','t',1)").run();
  db.prepare("INSERT INTO todos(id,user_id,title,created_at,done) VALUES ('c','u','x','t',0),('d','u','x','t',1)").run();
  const t = db.prepare(`SELECT t.id, ${itemOpenSql('t', 'topic')} AS o FROM topics t ORDER BY t.id`).all();
  assert.deepEqual(t.map((r) => r.o), [1, 0]);
  const d = db.prepare(`SELECT d.id, ${itemOpenSql('d', 'todo')} AS o FROM todos d ORDER BY d.id`).all();
  assert.deepEqual(d.map((r) => r.o), [1, 0]);
});

test('itemOpenSql: nutzbar in WHERE mit Parametern (kein Parameter im Baustein)', () => {
  const db = mkDb();
  assert.ok(!itemOpenSql('t', 'topic').includes('?'));
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM topics t WHERE ${itemOpenSql('t', 'topic')}`).get().c, 0);
});
