'use strict';
// Paket B2: Migration group_id/is_todo -> verknuepfte Items (Story 11, F3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./links_migrate_helpers');
const { runLinksMigrations } = require('../lib/links/migrate');

const NOW = new Date('2026-05-01T10:00:00Z');
const run = (db, childOps) => runLinksMigrations(db, { childOps: childOps || H.makeChildOps(), now: () => NOW });
const row = (db, t, id) => db.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const count = (db, sql, ...a) => db.prepare(sql).get(...a).c;

test('3er-Gruppe: ein Item, je Ablage Erledigt/Ergebnis bleibt, Kind-Daten am Anker vereinigt ohne Duplikate', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1', 0); H.meeting(db, 'm2', 'u1', 1); H.meeting(db, 'm3', 'u1', 2);
  H.topic(db, 'p1', 'm1', { group_id: 'g1', created_at: '2026-01-01T00:00:01Z', done: 1, result: 'r1', result_date: '2026-02-01', sort_order: 3,
    updated_at: '2026-03-01', snoozed_until: '2026-06-01' });
  H.topic(db, 'p2', 'm2', { group_id: 'g1', created_at: '2026-01-01T00:00:02Z', title: 'Neuer Titel', description: 'Neue Beschr.',
    updated_at: '2026-04-01', snoozed_until: '2026-09-01', sort_order: 5 });
  H.topic(db, 'p3', 'm3', { group_id: 'g1', created_at: '2026-01-01T00:00:03Z', done: 1, result: 'r3', updated_at: '2026-02-01',
    snoozed_until: '2026-07-01', sort_order: 7 });
  H.progress(db, 'e2', 'p2'); H.progress(db, 'e3', 'p3'); H.progress(db, 'e1', 'p1');
  H.attach(db, 'a1', 'p1', 'f1.bin'); H.attach(db, 'a3', 'p3', 'f3.bin');
  // theme_links-UNIQUE(theme_id, ref_id) greift nicht ueber verschiedene ref_ids; Kollision entsteht beim Retarget auf den Anker
  H.themeLink(db, 'tl1', 't1', 'p1'); H.themeLink(db, 'tl3', 't1', 'p3'); H.themeLink(db, 'tl2', 't2', 'p2');
  H.contactAssign(db, 'ca2', 'c1', 'p2'); H.contactAssign(db, 'ca3', 'c1', 'p3'); H.contactAssign(db, 'ca3b', 'c2', 'p3');
  H.stackFrame(db, 's2', 'p2'); H.stackFrame(db, 's3', 'p3');

  const stats = run(db);
  assert.deepEqual(stats, { groupsMerged: 1, todoPlacementsCreated: 0, demotedDuplicates: 0 });

  const it = row(db, 'items', 'g1');
  assert.deepEqual([it.user_id, it.anchor_ref_type, it.anchor_ref_id], ['u1', 'topic', 'p1']);
  for (const id of ['p1', 'p2', 'p3']) {
    const t = row(db, 'topics', id);
    assert.equal(t.item_id, 'g1');
    assert.equal(t.group_id, null);
    assert.equal(t.is_todo, 0);
    assert.equal(t.title, 'Neuer Titel');            // groesstes updated_at (p2)
    assert.equal(t.description, 'Neue Beschr.');
    assert.equal(t.snoozed_until, '2026-09-01');      // spaetester Wert
    assert.equal(t.updated_at, '2026-04-01');
    assert.equal(t.completed_at, '');                 // p2 offen -> nicht insgesamt erledigt
  }
  // je Ablage: Erledigt/Ergebnis/Reihenfolge unveraendert
  assert.deepEqual([row(db, 'topics', 'p1').done, row(db, 'topics', 'p1').result, row(db, 'topics', 'p1').sort_order], [1, 'r1', 3]);
  assert.deepEqual([row(db, 'topics', 'p2').done, row(db, 'topics', 'p2').result, row(db, 'topics', 'p2').sort_order], [0, '', 5]);
  assert.deepEqual([row(db, 'topics', 'p3').done, row(db, 'topics', 'p3').result, row(db, 'topics', 'p3').sort_order], [1, 'r3', 7]);

  // Kind-Daten: alles am Anker, nichts an p2/p3, keine Duplikate
  for (const t of ['progress_entries', 'attachments', 'theme_links', 'contact_assignments', 'stack_frames']) {
    assert.equal(count(db, `SELECT COUNT(*) c FROM ${t} WHERE ref_id IN ('p2','p3')`), 0, t);
  }
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 3);
  assert.equal(count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_id='p1'"), 2);
  assert.equal(count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_id='p1' AND theme_id='t1'"), 1); // Kollision -> 1
  assert.equal(count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_id='p1'"), 2);                    // t1 + t2
  assert.equal(count(db, "SELECT COUNT(*) c FROM contact_assignments WHERE ref_id='p1'"), 2);            // c1 (dedupe) + c2
  assert.equal(count(db, "SELECT COUNT(*) c FROM stack_frames WHERE ref_id='p1'"), 2);                   // kein Verlust
  const logged = db.prepare('SELECT * FROM links_migrations WHERE version = 1').get();
  assert.equal(logged.applied_at, NOW.toISOString());
  assert.deepEqual(JSON.parse(logged.stats_json), stats);
});

test('2er-Gruppe komplett erledigt: completed_at nur am Anker (max), Nicht-Anker leer', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', done: 1, completed_at: '2026-04-01T00:00:00Z', created_at: '1' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', done: 1, completed_at: '2026-04-05T00:00:00Z', created_at: '2' });
  run(db);
  assert.equal(row(db, 'topics', 'p1').completed_at, '2026-04-05T00:00:00Z');
  assert.equal(row(db, 'topics', 'p2').completed_at, '');
});

test('Gleichstand updated_at: Titel vom Mitglied mit frueherem created_at; Gruppen-ID bleibt Item-ID', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', title: 'Frueh', created_at: '2026-01-01', updated_at: '2026-03-01' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', title: 'Spaet', created_at: '2026-02-01', updated_at: '2026-03-01' });
  run(db);
  assert.equal(row(db, 'topics', 'p2').title, 'Frueh');
  assert.ok(row(db, 'items', 'g'));
});

test('Gruppe mit is_todo-Mitglied: genau eine todos-Zeile, Status vom is_todo-Mitglied, hinten angehaengt', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.todo(db, 'old1', 'u1', { sort_order: 4 });
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', snoozed_until: '2026-08-01' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2', is_todo: 1, done: 1, result: 'tr', result_date: '2026-03-03', updated_at: '2026-03-04' });
  const stats = run(db);
  assert.equal(stats.todoPlacementsCreated, 1);
  const todos = db.prepare("SELECT * FROM todos WHERE item_id = 'g'").all();
  assert.equal(todos.length, 1);
  const t = todos[0];
  assert.deepEqual([t.user_id, t.done, t.result, t.result_date, t.sort_order, t.created_at, t.completed_at],
    ['u1', 1, 'tr', '2026-03-03', 5, '2', '']);
  assert.equal(t.title, 'T p2');
  assert.equal(t.snoozed_until, '2026-08-01');
  assert.equal(row(db, 'topics', 'p2').is_todo, 0);
  assert.equal(row(db, 'items', 'g').anchor_ref_id, 'p1'); // Anker bleibt ein Thema
  assert.equal(count(db, 'SELECT COUNT(*) c FROM todos'), 2);
});

test('Einzel-is_todo: neues Item mit Thema als Anker + todos-Zeile, Kind-Daten bleiben', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1');
  H.topic(db, 'p1', 'm1', { is_todo: 1, done: 0, title: 'Solo' });
  H.progress(db, 'e1', 'p1');
  const stats = run(db);
  assert.deepEqual(stats, { groupsMerged: 0, todoPlacementsCreated: 1, demotedDuplicates: 0 });
  const t = row(db, 'topics', 'p1');
  assert.ok(t.item_id);
  const it = row(db, 'items', t.item_id);
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id, it.user_id], ['topic', 'p1', 'u1']);
  const td = db.prepare('SELECT * FROM todos WHERE item_id = ?').get(t.item_id);
  assert.equal(td.title, 'Solo');
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 1);
});

test('mehrere is_todo-Einzelthemen: todos-Reihenfolge nach meetings.sort_order, topics.sort_order', () => {
  const db = H.mkDb();
  H.meeting(db, 'mB', 'u1', 5); H.meeting(db, 'mA', 'u1', 1);
  H.topic(db, 'b1', 'mB', { is_todo: 1, sort_order: 0, created_at: '1' });
  H.topic(db, 'a2', 'mA', { is_todo: 1, sort_order: 2, created_at: '2' });
  H.topic(db, 'a1', 'mA', { is_todo: 1, sort_order: 1, created_at: '3' });
  run(db);
  const order = db.prepare('SELECT title FROM todos ORDER BY sort_order').all().map((r) => r.title);
  assert.deepEqual(order, ['T a1', 'T a2', 'T b1']);
});

test('archiviertes Mitglied: Anker ist nicht archiviert, Daten des archivierten Mitglieds am Anker', () => {
  const db = H.mkDb();
  H.meeting(db, 'mOld', 'u1'); H.meeting(db, 'mNew', 'u1', 1);
  H.archive(db, 'mOld');
  H.topic(db, 'pOld', 'mOld', { group_id: 'g', created_at: '1', done: 1 });
  H.topic(db, 'pNew', 'mNew', { group_id: 'g', created_at: '2' });
  H.progress(db, 'e', 'pOld');
  run(db);
  assert.equal(row(db, 'items', 'g').anchor_ref_id, 'pNew');
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='pNew'"), 1);
  assert.equal(row(db, 'topics', 'pOld').done, 1);
});

test('alle Mitglieder archiviert: fruehestes created_at wird Anker', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.archive(db, 'm1'); H.archive(db, 'm2');
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '2' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '1' });
  run(db);
  assert.equal(row(db, 'items', 'g').anchor_ref_id, 'p2');
});

test('zwei Mitglieder im selben Meeting: zweites wird eigenstaendig (demotedDuplicates), Daten bleiben', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1' });
  H.topic(db, 'p1b', 'm1', { group_id: 'g', created_at: '2' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '3' });
  H.progress(db, 'e', 'p1b');
  const stats = run(db);
  assert.equal(stats.demotedDuplicates, 1);
  assert.equal(stats.groupsMerged, 1);
  const dup = row(db, 'topics', 'p1b');
  assert.deepEqual([dup.item_id, dup.group_id], [null, null]);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1b'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM topics WHERE item_id='g'"), 2);
});

test('Gruppe mit nur einem Mitglied: nur group_id geleert, kein Item', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1');
  H.topic(db, 'p1', 'm1', { group_id: 'lonely' });
  assert.deepEqual(run(db), { groupsMerged: 0, todoPlacementsCreated: 0, demotedDuplicates: 0 });
  assert.equal(row(db, 'topics', 'p1').group_id, null);
  assert.equal(row(db, 'topics', 'p1').item_id, null);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM items'), 0);
});

test('gleiche group_id bei zwei Nutzern: getrennte Items, nie nutzeruebergreifend', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.meeting(db, 'm3', 'u2'); H.meeting(db, 'm4', 'u2', 1);
  H.topic(db, 'a1', 'm1', { group_id: 'g', created_at: '1' });
  H.topic(db, 'a2', 'm2', { group_id: 'g', created_at: '2' });
  H.topic(db, 'b1', 'm3', { group_id: 'g', created_at: '1' });
  H.topic(db, 'b2', 'm4', { group_id: 'g', created_at: '2' });
  assert.equal(run(db).groupsMerged, 2);
  const items = db.prepare('SELECT * FROM items ORDER BY user_id').all();
  assert.equal(items.length, 2);
  assert.notEqual(items[0].id, items[1].id);
  assert.equal(row(db, 'topics', 'a1').item_id, items[0].id);
  assert.equal(row(db, 'topics', 'b1').item_id, items[1].id);
  assert.equal(row(db, 'topics', 'a2').item_id, row(db, 'topics', 'a1').item_id);
  assert.equal(row(db, 'topics', 'b2').item_id, row(db, 'topics', 'b1').item_id);
});

test('eigenstaendige Themen/ToDos bleiben unberuehrt', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1');
  H.topic(db, 'p1', 'm1', {});
  H.todo(db, 'd1', 'u1', {});
  H.progress(db, 'e', 'p1');
  const before = H.snapshot(db);
  run(db);
  const after = JSON.parse(H.snapshot(db));
  assert.deepEqual(after.topics, JSON.parse(before).topics);
  assert.deepEqual(after.todos, JSON.parse(before).todos);
  assert.equal(after.items.length, 0);
});

test('zweiter Lauf ist ein No-Op', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2' });
  H.topic(db, 'p3', 'm2', { is_todo: 1, created_at: '3' });
  H.progress(db, 'e', 'p2');
  run(db);
  const snap = H.snapshot(db);
  const stats2 = runLinksMigrations(db, { childOps: H.makeChildOps(), now: () => new Date('2027-01-01T00:00:00Z') });
  assert.deepEqual(stats2, { groupsMerged: 0, todoPlacementsCreated: 0, demotedDuplicates: 0 });
  assert.equal(H.snapshot(db), snap);
});

test('erzwungener Fehler mitten in der Migration: DB komplett unveraendert (Rollback), Fehler propagiert', () => {
  const db = H.mkDb({ links: false }); // Legacy-Stand ohne Links-Schema: auch ALTER TABLE wird zurueckgerollt
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.meeting(db, 'm3', 'u1', 2);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).join();
  // Ohne Links-Spalten kann H.topic item_id nicht schreiben -> Legacy-Zeilen direkt anlegen
  const ins = db.prepare('INSERT INTO topics(id,meeting_id,title,created_at,group_id,is_todo) VALUES (?,?,?,?,?,?)');
  ins.run('p1', 'm1', 'a', '1', 'g', 1); ins.run('p2', 'm2', 'a', '2', 'g', 0); ins.run('p3', 'm3', 'a', '3', 'g', 0);
  const topicsBefore = JSON.stringify(db.prepare('SELECT * FROM topics ORDER BY id').all());
  const colsBefore = cols('topics') + '|' + cols('todos');
  const hadItems = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='items'").get();

  const ops = H.stubChildOps();
  let n = 0;
  const real = ops.retarget;
  ops.retarget = (...a) => { if (++n === 2) throw new Error('boom'); return real(...a); };
  assert.throws(() => run(db, ops), /boom/);

  assert.equal(JSON.stringify(db.prepare('SELECT * FROM topics ORDER BY id').all()), topicsBefore);
  assert.equal(cols('topics') + '|' + cols('todos'), colsBefore);
  assert.equal(!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='items'").get(), hadItems);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM todos'), 0);
});

test('Fehler nach Schema-Stand: Items/Todos/Kind-Daten unveraendert', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.meeting(db, 'm3', 'u1', 2);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2' });
  H.topic(db, 'p3', 'm3', { group_id: 'g', created_at: '3' });
  H.progress(db, 'e2', 'p2'); H.progress(db, 'e3', 'p3');
  const snap = H.snapshot(db);
  const ops = H.stubChildOps();
  const real = ops.retarget; let n = 0;
  ops.retarget = (...a) => { if (++n === 2) throw new Error('boom'); return real(...a); };
  assert.throws(() => run(db, ops), /boom/);
  assert.equal(H.snapshot(db), snap);
});

test('runLinksMigrations legt auch das Schema an und verlangt childOps', () => {
  const db = H.mkDb({ links: false });
  assert.throws(() => runLinksMigrations(db, {}), TypeError);
  runLinksMigrations(db, { childOps: H.makeChildOps(), now: () => NOW });
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='items'").get());
});

test('Migration loggt nichts mit Inhalten (stats_json nur Zaehler)', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', title: 'GEHEIMTITEL', created_at: '1' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', title: 'GEHEIMTITEL', created_at: '2' });
  run(db);
  const s = db.prepare('SELECT stats_json FROM links_migrations').get().stats_json;
  assert.ok(!s.includes('GEHEIM'));
  assert.deepEqual(Object.keys(JSON.parse(s)).sort(), ['demotedDuplicates', 'groupsMerged', 'todoPlacementsCreated']);
});

// --- Nachbesserung: I5 mit todos-Zeile als Anker-Kandidat -------------------------------------
const { purgeLinksOrphans, migrateLegacyLinks } = require('../lib/links/migrate');
const expectCleanRepair = (db) => {
  const r = purgeLinksOrphans(db, { childOps: H.makeChildOps() });
  assert.deepEqual(r, { dissolved: 0, reanchored: 0, cleared: 0, deleted: 0, storedFiles: [] });
};

test('Einzel-is_todo im archivierten Meeting: Anker ist die todos-Zeile, Daten + completed_at dort', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.archive(db, 'm1');
  H.topic(db, 'p1', 'm1', { is_todo: 1, done: 1, completed_at: '2026-04-01T00:00:00Z' });
  H.progress(db, 'e', 'p1');
  run(db);
  const td = db.prepare('SELECT * FROM todos').get();
  const it = db.prepare('SELECT * FROM items').get();
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id], ['todo', td.id]);
  assert.equal(td.completed_at, '2026-04-01T00:00:00Z');
  assert.equal(row(db, 'topics', 'p1').completed_at, '');
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='todo' AND ref_id=?", td.id), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 0);
  expectCleanRepair(db);
});

test('Gruppe komplett archiviert + is_todo: Anker ist die todos-Zeile, alle Themen-Daten dort vereinigt', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.archive(db, 'm1'); H.archive(db, 'm2');
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2' });
  H.progress(db, 'e1', 'p1'); H.progress(db, 'e2', 'p2');
  run(db);
  const td = db.prepare("SELECT * FROM todos WHERE item_id='g'").get();
  assert.deepEqual([row(db, 'items', 'g').anchor_ref_type, row(db, 'items', 'g').anchor_ref_id], ['todo', td.id]);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='todo' AND ref_id=?", td.id), 2);
  expectCleanRepair(db);
});

test('Einzel-is_todo in aktivem Meeting: Anker bleibt das Thema (Gleichstand created_at -> Thema zuerst)', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1');
  H.topic(db, 'p1', 'm1', { is_todo: 1 });
  run(db);
  const it = db.prepare('SELECT * FROM items').get();
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id], ['topic', 'p1']);
  expectCleanRepair(db);
});

test('nach der Migration meldet purgeLinksOrphans in gemischten Fixtures nur Nullen', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.meeting(db, 'm3', 'u1', 2); H.archive(db, 'm1');
  H.topic(db, 'a1', 'm1', { group_id: 'g1', created_at: '1', done: 1 });
  H.topic(db, 'a2', 'm2', { group_id: 'g1', created_at: '2' });
  H.topic(db, 'a3', 'm3', { group_id: 'g1', created_at: '3', is_todo: 1 });
  H.topic(db, 'b1', 'm1', { is_todo: 1, created_at: '4' });
  H.topic(db, 'b2', 'm2', { is_todo: 1, created_at: '5' });
  H.topic(db, 'c1', 'm2', { group_id: 'g2', created_at: '6' });
  H.topic(db, 'c2', 'm2', { group_id: 'g2', created_at: '7' });
  H.progress(db, 'e', 'a1'); H.progress(db, 'f', 'c2');
  run(db);
  expectCleanRepair(db);
});

test('abgestuftes Duplikat mit is_todo verliert is_todo, wenn die Gruppe schon eine Todo-Ablage erhaelt', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1 });
  H.topic(db, 'p1b', 'm1', { group_id: 'g', created_at: '2', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '3' });
  assert.equal(run(db).todoPlacementsCreated, 1);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM todos'), 1);
  assert.equal(row(db, 'topics', 'p1b').item_id, null);
});

test('abgestuftes Duplikat mit is_todo ohne Todo-Ablage der Gruppe bleibt Einzel-is_todo', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1' });
  H.topic(db, 'p1b', 'm1', { group_id: 'g', created_at: '2', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '3' });
  assert.equal(run(db).todoPlacementsCreated, 1);
  assert.ok(row(db, 'topics', 'p1b').item_id);
  assert.notEqual(row(db, 'topics', 'p1b').item_id, 'g');
});

test('is_private: ein privates Mitglied macht das Item (alle Ablagen inkl. todos-Zeile) privat', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2' });
  db.prepare("UPDATE topics SET is_private = 1 WHERE id = 'p2'").run();
  run(db);
  assert.equal(row(db, 'topics', 'p1').is_private, 1);
  assert.equal(row(db, 'topics', 'p2').is_private, 1);
  assert.equal(db.prepare("SELECT is_private p FROM todos WHERE item_id='g'").get().p, 1);
});

test('migrateLegacyLinks ist verschachtelbar (aeussere Transaktion rollt die Migration mit zurueck)', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2' });
  const snap = H.snapshot(db);
  assert.throws(() => db.transaction(() => {
    migrateLegacyLinks(db, { childOps: H.makeChildOps(), now: () => NOW });
    throw new Error('outer');
  })(), /outer/);
  assert.equal(H.snapshot(db), snap);
});

// Der Stub uebertraegt completed_at in retarget wie momentum.transferCompletion (ueberschreibt das Ziel).
test('todos-Anker: offenes is_todo-Mitglied + erledigtes Mitglied (alles archiviert) -> todos.completed_at bleibt leer', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.archive(db, 'm1'); H.archive(db, 'm2');
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1, done: 0 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2', done: 1, completed_at: '2026-04-05T00:00:00Z' });
  run(db);
  assert.equal(row(db, 'items', 'g').anchor_ref_type, 'todo');
  assert.equal(db.prepare("SELECT completed_at c FROM todos WHERE item_id='g'").get().c, '');
  assert.equal(row(db, 'topics', 'p2').completed_at, '');
  expectCleanRepair(db);
});

test('todos-Anker, alle erledigt: completed_at = Maximum aus den Themen', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.archive(db, 'm1'); H.archive(db, 'm2');
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1, done: 1, completed_at: '2026-04-01T00:00:00Z' });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2', done: 1, completed_at: '2026-04-05T00:00:00Z' });
  run(db);
  assert.equal(db.prepare("SELECT completed_at c FROM todos WHERE item_id='g'").get().c, '2026-04-05T00:00:00Z');
  assert.equal(row(db, 'topics', 'p1').completed_at, '');
  assert.equal(row(db, 'topics', 'p2').completed_at, '');
});

test('Anker-Reihenfolge: aktives Thema > todos-Zeile > archiviertes Thema (aelteres archiviertes is_todo-Mitglied)', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.archive(db, 'm1');
  H.topic(db, 'p1', 'm1', { group_id: 'g', created_at: '1', is_todo: 1 });
  H.topic(db, 'p2', 'm2', { group_id: 'g', created_at: '2' });
  H.progress(db, 'e', 'p1');
  run(db);
  const it = row(db, 'items', 'g');
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id], ['topic', 'p2']);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p2'"), 1);
  expectCleanRepair(db);
});
