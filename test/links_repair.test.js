'use strict';
// Paket B2: Reparatur (purgeLinksOrphans / repairAfterRestore), Story 10/11.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./links_migrate_helpers');
const { purgeLinksOrphans, repairAfterRestore } = require('../lib/links/migrate');

const purge = (db, calls) => purgeLinksOrphans(db, { childOps: H.makeChildOps(calls) });
const row = (db, t, id) => db.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const count = (db, sql, ...a) => db.prepare(sql).get(...a).c;
const base = () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1); H.meeting(db, 'm3', 'u1', 2);
  return db;
};

test('|P|=0, Anker-Zeile weg: items-Zeile und Kind-Daten am Anker werden geloescht', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'gone');
  H.progress(db, 'e', 'gone'); H.attach(db, 'a', 'gone', 'x.bin');
  assert.deepEqual(purge(db), { dissolved: 0, reanchored: 0, cleared: 0, deleted: 1, storedFiles: ['x.bin'] });
  assert.equal(count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='gone'"), 0);
  assert.equal(count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_id='gone'"), 0);
});

test('|P|=0, Anker-ID gehoert einer eigenstaendigen Zeile: Kind-Daten bleiben', () => {
  const db = base();
  H.topic(db, 'p1', 'm1', {});
  H.item(db, 'i1', 'u1', 'topic', 'p1');
  H.progress(db, 'e', 'p1'); H.attach(db, 'a', 'p1', 'keep.bin'); H.themeLink(db, 'tl', 't1', 'p1');
  const calls = [];
  const res = purgeLinksOrphans(db, { childOps: H.stubChildOps(calls) }); // Stub explizit: calls werden aufgezeichnet
  assert.equal(res.deleted, 1);
  assert.deepEqual(res.storedFiles, []);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_id='p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_id='p1'"), 1);
  assert.ok(!calls.some((c) => c[0] === 'deleteAll'));
});

test('|P|=1, Anker gueltig: Item aufgeloest, Daten bleiben', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'p1');
  H.topic(db, 'p1', 'm1', { item_id: 'i1' });
  H.progress(db, 'e', 'p1');
  assert.equal(purge(db).dissolved, 1);
  assert.equal(row(db, 'topics', 'p1').item_id, null);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 1);
});

test('|P|=1, Anker-Zeile weg: Kind-Daten werden auf die verbleibende Ablage umgehaengt', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'gone');
  H.todo(db, 'd1', 'u1', { item_id: 'i1' });
  H.progress(db, 'e', 'gone'); H.attach(db, 'a', 'gone', 'x.bin'); H.stackFrame(db, 's', 'gone');
  assert.equal(purge(db).dissolved, 1);
  assert.equal(row(db, 'todos', 'd1').item_id, null);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='todo' AND ref_id='d1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_type='todo' AND ref_id='d1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM stack_frames WHERE ref_type='todo' AND ref_id='d1'"), 1);
});

test('|P|>=2, Anker-Zeile weg: neuer Anker nach Regel, Kind-Daten umgehaengt', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'gone');
  H.topic(db, 'p1', 'm1', { item_id: 'i1', created_at: '2' });
  H.topic(db, 'p2', 'm2', { item_id: 'i1', created_at: '1' });
  H.progress(db, 'e', 'gone');
  assert.equal(purge(db).reanchored, 1);
  assert.equal(row(db, 'items', 'i1').anchor_ref_id, 'p2');
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p2'"), 1);
});

test('|P|>=2, Anker-ID gehoert einer eigenstaendigen Zeile: neuer Anker, deren Daten bleiben', () => {
  const db = base();
  H.topic(db, 'stale', 'm3', {});
  H.item(db, 'i1', 'u1', 'topic', 'stale');
  H.topic(db, 'p1', 'm1', { item_id: 'i1' });
  H.topic(db, 'p2', 'm2', { item_id: 'i1' });
  H.progress(db, 'e', 'stale');
  assert.equal(purge(db).reanchored, 1);
  assert.equal(row(db, 'items', 'i1').anchor_ref_id, 'p1'); // aeltestes created_at (Default) bei Gleichstand: kleinste id
  assert.equal(count(db, "SELECT COUNT(*) c FROM topics WHERE item_id='i1'"), 2);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='stale'"), 1);
});

test('I5: Anker in archiviertem Meeting, aktive Ablage vorhanden -> Re-Anchoring mit Datenumzug', () => {
  const db = base();
  H.archive(db, 'm1');
  H.item(db, 'i1', 'u1', 'topic', 'p1');
  H.topic(db, 'p1', 'm1', { item_id: 'i1', created_at: '1' });
  H.topic(db, 'p2', 'm2', { item_id: 'i1', created_at: '2' });
  H.progress(db, 'e', 'p1');
  assert.equal(purge(db).reanchored, 1);
  assert.equal(row(db, 'items', 'i1').anchor_ref_id, 'p2');
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p2'"), 1);
});

test('alle Ablagen archiviert: Anker bleibt unveraendert', () => {
  const db = base();
  H.archive(db, 'm1'); H.archive(db, 'm2');
  H.item(db, 'i1', 'u1', 'topic', 'p1');
  H.topic(db, 'p1', 'm1', { item_id: 'i1' });
  H.topic(db, 'p2', 'm2', { item_id: 'i1' });
  assert.deepEqual(purge(db), { dissolved: 0, reanchored: 0, cleared: 0, deleted: 0, storedFiles: [] });
  assert.equal(row(db, 'items', 'i1').anchor_ref_id, 'p1');
});

test('item_id ohne items-Zeile -> NULL; Zeilen anderer Nutzer verlassen das Item', () => {
  const db = base();
  H.meeting(db, 'mx', 'u2');
  H.topic(db, 'p1', 'm1', { item_id: 'missing' });
  H.todo(db, 'd1', 'u1', { item_id: 'missing' });
  H.item(db, 'i2', 'u1', 'topic', 'q1');
  H.topic(db, 'q1', 'm2', { item_id: 'i2' });
  H.topic(db, 'q2', 'm3', { item_id: 'i2' });
  H.topic(db, 'qx', 'mx', { item_id: 'i2' });
  assert.equal(purge(db).cleared, 3);
  assert.equal(row(db, 'topics', 'p1').item_id, null);
  assert.equal(row(db, 'todos', 'd1').item_id, null);
  assert.equal(row(db, 'topics', 'qx').item_id, null);
  assert.equal(row(db, 'topics', 'q1').item_id, 'i2');
});

test('gesundes Item und Zweitlauf: No-Op', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'p1');
  H.topic(db, 'p1', 'm1', { item_id: 'i1' });
  H.todo(db, 'd1', 'u1', { item_id: 'i1' });
  H.progress(db, 'e', 'p1');
  const snap = H.snapshot(db);
  assert.deepEqual(purge(db), { dissolved: 0, reanchored: 0, cleared: 0, deleted: 0, storedFiles: [] });
  assert.equal(H.snapshot(db), snap);
});

test('Fehler in childOps: Reparatur rollt komplett zurueck', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'gone');
  H.topic(db, 'p1', 'm1', { item_id: 'i1' });
  H.topic(db, 'p2', 'm2', { item_id: 'i1' });
  H.topic(db, 'p3', 'm3', { item_id: 'orphan' });
  H.progress(db, 'e', 'gone');
  const snap = H.snapshot(db);
  const ops = H.stubChildOps();
  ops.retarget = () => { throw new Error('boom'); };
  assert.throws(() => purgeLinksOrphans(db, { childOps: ops }), /boom/);
  assert.equal(H.snapshot(db), snap);
});

test('repairAfterRestore: Alt-Backup ohne Links-Schema (group_id/is_todo) wird migriert, nichts geht verloren', () => {
  const db = H.mkDb({ links: false });
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  const ins = db.prepare('INSERT INTO topics(id,meeting_id,title,created_at,group_id,is_todo,done,result) VALUES (?,?,?,?,?,?,?,?)');
  ins.run('p1', 'm1', 'A', '1', 'g', 1, 1, 'r1');
  ins.run('p2', 'm2', 'A', '2', 'g', 0, 0, '');
  ins.run('solo', 'm2', 'S', '3', null, 0, 0, '');
  const pe = db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES (?,'u1','topic',?,'note','manual','x','x','1')");
  pe.run('e2', 'p2'); pe.run('es', 'solo');

  repairAfterRestore(db, { childOps: H.makeChildOps(), now: () => new Date('2026-05-01T00:00:00Z') });

  assert.equal(count(db, "SELECT COUNT(*) c FROM topics WHERE item_id='g'"), 2);
  assert.equal(count(db, "SELECT COUNT(*) c FROM todos WHERE item_id='g'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='solo'"), 1);
  assert.equal(row(db, 'topics', 'p1').result, 'r1');
  assert.equal(row(db, 'topics', 'solo').item_id, null);
});

test('repairAfterRestore: veraltete items-Zeile aus dem Backup trifft eigenstaendige Zeile -> keine Datenverluste', () => {
  const db = base();
  H.topic(db, 'p1', 'm1', {});
  H.item(db, 'stale', 'u1', 'topic', 'p1');
  H.progress(db, 'e', 'p1'); H.attach(db, 'a', 'p1', 'f.bin');
  H.topic(db, 'g1', 'm2', { group_id: 'G', created_at: '1' });
  H.topic(db, 'g2', 'm3', { group_id: 'G', created_at: '2' });
  H.progress(db, 'eg', 'g2');
  repairAfterRestore(db, { childOps: H.makeChildOps(), now: () => new Date() });
  assert.equal(count(db, "SELECT COUNT(*) c FROM items WHERE id='stale'"), 0);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_id='p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='g1'"), 1);
  assert.equal(row(db, 'topics', 'g2').item_id, 'G');
  const snap = H.snapshot(db);
  repairAfterRestore(db, { childOps: H.makeChildOps(), now: () => new Date() });
  assert.equal(H.snapshot(db), snap);
});

test('childOps ist Pflicht', () => {
  const db = base();
  assert.throws(() => purgeLinksOrphans(db, {}), TypeError);
  assert.throws(() => repairAfterRestore(db, {}), TypeError);
});

test('repairAfterRestore schreibt den links_migrations-Eintrag und liefert storedFiles', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'gone');
  H.attach(db, 'a', 'gone', 'rest.bin');
  const res = repairAfterRestore(db, { childOps: H.makeChildOps(), now: () => new Date('2026-05-01T00:00:00Z') });
  assert.deepEqual(res.storedFiles, ['rest.bin']);
  assert.equal(res.deleted, 1);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM links_migrations WHERE version = 1'), 1);
});

test('purgeLinksOrphans: injizierbares now fuer items.updated_at beim Neu-Ankern', () => {
  const db = base();
  H.item(db, 'i1', 'u1', 'topic', 'gone');
  H.topic(db, 'p1', 'm1', { item_id: 'i1' });
  H.topic(db, 'p2', 'm2', { item_id: 'i1' });
  purgeLinksOrphans(db, { childOps: H.makeChildOps(), now: () => new Date('2030-01-02T03:04:05Z') });
  assert.equal(row(db, 'items', 'i1').updated_at, '2030-01-02T03:04:05.000Z');
});
