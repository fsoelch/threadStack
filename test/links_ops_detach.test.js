'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ops = require('../lib/links/ops');
const h = require('./links_ops_helpers');
const { NOW, T, D } = h;

function linked3() {
  const db = h.mkDb();
  h.meeting(db, 'm1', 'u1', 0); h.meeting(db, 'm2', 'u1', 1); h.meeting(db, 'mx', 'u2', 0);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1', title: 'T', description: 'D', due: '2026-04-04', priv: true });
  h.topic(db, 't2', 'm2', { item: 'i1', title: 'T', description: 'D', due: '2026-04-04', priv: true });
  h.todo(db, 'd1', 'u1', { item: 'i1', title: 'T', description: 'D', due: '2026-04-04', priv: true });
  return { db, childOps: h.mkChildOps() };
}
const prog = (db, id, type, ref) =>
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES (?,?,?,?,'note','manual','x','x','t')").run(id, 'u1', type, ref);

// ---- unlinkPlacement ----------------------------------------------------

test('unlink Nicht-Anker: eigenstaendig, Zuweisungen kopiert, Status zurueckgesetzt, Zwischenstaende bleiben am Item', () => {
  const { db, childOps } = linked3();
  prog(db, 'p1', 'topic', 't1');
  db.prepare("INSERT INTO contacts(id,user_id,name,created_at) VALUES ('c1','u1','C','t')").run();
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES ('a1','u1','c1','topic','t1','t')").run();
  db.prepare("UPDATE topics SET done=1, result='R', result_date='2026-01-01', snoozed_until='2026-02-02', sort_order=7 WHERE id='t2'").run();
  const r = ops.unlinkPlacement(db, { userId: 'u1', ref: T('t2'), nowIso: NOW, childOps });
  assert.equal(r.ok, true);
  const row = db.prepare("SELECT * FROM topics WHERE id='t2'").get();
  assert.deepEqual([row.item_id, row.done, row.result, row.result_date, row.snoozed_until, row.sort_order],
    [null, 0, '', '', '', 7]);
  assert.deepEqual([row.title, row.description, row.due_date, row.is_private], ['T', 'D', '2026-04-04', 1]);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM contact_assignments WHERE ref_id='t2'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t2'"), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t1'"), 1);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 1);
});

test('unlink Nicht-Anker mit verirrten Kind-Daten: Daten am Anker, Zuordnung einmal an der Loesung, Zuweisungen kopiert', () => {
  const { db, childOps } = linked3();
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th','u1','Th','t')").run();
  db.prepare("INSERT INTO theme_links(id,theme_id,ref_type,ref_id,created_at) VALUES ('l1','th','topic','t2','t')").run();
  db.prepare("INSERT INTO contacts(id,user_id,name,created_at) VALUES ('c1','u1','C','t')").run();
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES ('a1','u1','c1','topic','t2','t')").run();
  prog(db, 'pS', 'topic', 't2');
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES ('atS','u1','topic','t2','f','s.bin','t')").run();
  const r = ops.unlinkPlacement(db, { userId: 'u1', ref: T('t2'), nowIso: NOW, childOps });
  assert.equal(r.ok, true);
  assert.deepEqual(r.anchorRef, T('t1'));
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='topic' AND ref_id='t1'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_type='topic' AND ref_id='t1'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t2'"), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_id='t2'"), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_type='topic' AND ref_id='t2'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_type='topic' AND ref_id='t1'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM contact_assignments WHERE ref_type='topic' AND ref_id='t2'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM contact_assignments WHERE ref_type='topic' AND ref_id='t1'"), 1);
});

test('unlink Anker: vorher Re-Anchoring, Kind-Daten wandern mit; bei 1 verbleibender Ablage Aufloesen', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' });
  prog(db, 'p1', 'topic', 't1');
  const r = ops.unlinkPlacement(db, { userId: 'u1', ref: T('t1'), nowIso: NOW, childOps: h.mkChildOps() });
  assert.equal(r.ok, true);
  assert.deepEqual(r.remainingRef, T('t2'));
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(db.prepare("SELECT item_id i FROM topics WHERE id='t2'").get().i, null);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t2'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t1'"), 0);
});

test('unlink: NOT_LINKED (eigenstaendig / Wiederholung), NOT_FOUND fremd, itemDone-Wechsel', () => {
  const { db, childOps } = linked3();
  h.todo(db, 'solo'); h.topic(db, 'tx', 'mx');
  assert.equal(ops.unlinkPlacement(db, { userId: 'u1', ref: D('solo'), nowIso: NOW, childOps }).code, 'NOT_LINKED');
  assert.equal(ops.unlinkPlacement(db, { userId: 'u1', ref: T('tx'), nowIso: NOW, childOps }).code, 'NOT_FOUND');
  db.prepare("UPDATE topics SET done=1 WHERE id='t1'").run();
  db.prepare("UPDATE todos SET done=1 WHERE id='d1'").run();
  const r = ops.unlinkPlacement(db, { userId: 'u1', ref: T('t2'), nowIso: NOW, childOps });
  assert.equal(r.itemDoneBefore, false); assert.equal(r.itemDoneAfter, true);
  const again = ops.unlinkPlacement(db, { userId: 'u1', ref: T('t2'), nowIso: NOW, childOps });
  assert.equal(again.status, 409); assert.equal(again.code, 'NOT_LINKED');
});

// ---- detachPlacements / classifyForRemoval ------------------------------

test('classifyForRemoval ist read-only und trennt orphan/linked', () => {
  const { db } = linked3();
  h.todo(db, 'solo');
  const before = JSON.stringify(db.prepare('SELECT * FROM items').all());
  let c = ops.classifyForRemoval(db, [T('t1'), D('solo')]);
  assert.deepEqual(c.orphanRefs, [D('solo')]); assert.deepEqual(c.linkedRefs, [T('t1')]);
  c = ops.classifyForRemoval(db, [T('t1'), T('t2'), D('d1')]);
  assert.equal(c.orphanRefs.length, 3); assert.equal(c.linkedRefs.length, 0);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM items').all()), before);
  assert.deepEqual(ops.classifyForRemoval(db, []), { orphanRefs: [], linkedRefs: [] });
  assert.deepEqual(ops.classifyForRemoval(db, [{ refType: 'x', refId: 'y' }, null]), { orphanRefs: [], linkedRefs: [] });
});

test('detachPlacements: Anker-Zeile verschwindet -> Kind-Daten wandern; nicht orphan', () => {
  const { db, childOps } = linked3();
  prog(db, 'p1', 'topic', 't1');
  const r = ops.detachPlacements(db, [T('t1')], { childOps });
  assert.deepEqual(r.orphanRefs, []);
  assert.equal(db.prepare("SELECT anchor_ref_id a FROM items WHERE id='i1'").get().a, 'd1');
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='d1'"), 1);
  db.prepare("DELETE FROM topics WHERE id='t1'").run(); // Aufrufer loescht
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 1);
});

test('detachPlacements: 2->1 loest auf; alle weg -> orphan + items weg; eigenstaendig -> orphan', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' });
  h.todo(db, 'solo');
  const childOps = h.mkChildOps();
  let r = ops.detachPlacements(db, [T('t1'), D('solo')], { childOps });
  assert.deepEqual(r.orphanRefs, [D('solo')]);
  assert.equal(db.prepare("SELECT item_id i FROM topics WHERE id='t2'").get().i, null);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 0);

  const { db: db2, childOps: c2 } = linked3();
  r = ops.detachPlacements(db2, [T('t1'), T('t2'), D('d1')], { childOps: c2 });
  assert.equal(r.orphanRefs.length, 3);
  assert.equal(h.count(db2, 'SELECT COUNT(*) c FROM items'), 0);
});

test('detachPlacements: Self-Healing fuer entfernte Nicht-Anker', () => {
  const { db, childOps } = linked3();
  prog(db, 'p9', 'todo', 'd1');
  ops.detachPlacements(db, [D('d1')], { childOps });
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='topic' AND ref_id='t1'"), 1);
});

// ---- reanchorAwayFromMeeting --------------------------------------------

test('reanchorAwayFromMeeting: Anker wandert auf aktive Ablage (I5), Kind-Daten mit', () => {
  const { db, childOps } = linked3();
  prog(db, 'p1', 'topic', 't1');
  const r = ops.reanchorAwayFromMeeting(db, 'm1', { childOps });
  assert.equal(r.reanchored, 1);
  assert.equal(db.prepare("SELECT anchor_ref_id a FROM items WHERE id='i1'").get().a, 'd1');
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='d1'"), 1);
  assert.equal(ops.reanchorAwayFromMeeting(db, 'm1', { childOps }).reanchored, 0);
});

test('reanchorAwayFromMeeting: ohne aktive Alternative bleibt Anker; Nicht-Anker-Meeting und leere ID: 0', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' });
  h.archiveMeeting(db, 'm2');
  const childOps = h.mkChildOps();
  // m1 (Anker) wird archiviert, m2 ist schon archiviert -> keine aktive Ablage
  assert.equal(ops.reanchorAwayFromMeeting(db, 'm1', { childOps }).reanchored, 0);
  assert.equal(db.prepare("SELECT anchor_ref_id a FROM items WHERE id='i1'").get().a, 't1');
  assert.equal(ops.reanchorAwayFromMeeting(db, 'm2', { childOps }).reanchored, 0);
  assert.equal(ops.reanchorAwayFromMeeting(db, '', { childOps }).reanchored, 0);
});

// ---- replacePlacementRow ------------------------------------------------

test('replacePlacementRow: neue Zeile uebernimmt Item, gemeinsame Daten werden vor Loeschen der alten gesichert', () => {
  const { db, childOps } = linked3();
  prog(db, 'p1', 'topic', 't1');
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES ('at','u1','topic','t1','f','s.bin','t')").run();
  // Anker t1 wird durch das neue Thema tn in m3 ersetzt (d1 belegt bereits den todos-Ort).
  h.meeting(db, 'm3', 'u1', 2);
  db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at) VALUES ('tn','m3','T','D','t')").run();
  ops.replacePlacementRow(db, { oldRef: T('t1'), newRef: T('tn'), childOps });
  assert.equal(db.prepare("SELECT item_id i FROM topics WHERE id='tn'").get().i, 'i1');
  const anchor = db.prepare("SELECT anchor_ref_type t, anchor_ref_id a FROM items WHERE id='i1'").get();
  assert.notDeepEqual([anchor.t, anchor.a], ['topic', 't1']);
  assert.notDeepEqual([anchor.t, anchor.a], ['topic', 'tn']);
  db.prepare("DELETE FROM topics WHERE id='t1'").run();
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type=? AND ref_id=?", anchor.t, anchor.a), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_type=? AND ref_id=?", anchor.t, anchor.a), 1);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics WHERE item_id=?', 'i1'), 2);
});

test('replacePlacementRow: Nicht-Anker mit verirrten Daten -> an Anker; eigenstaendig = No-Op', () => {
  const { db, childOps } = linked3();
  prog(db, 'p9', 'topic', 't2');
  h.meeting(db, 'm3', 'u1', 2);
  db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at) VALUES ('tn','m3','T','D','t')").run();
  ops.replacePlacementRow(db, { oldRef: T('t2'), newRef: T('tn'), childOps });
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t1'"), 1);
  assert.equal(db.prepare("SELECT anchor_ref_id a FROM items WHERE id='i1'").get().a, 't1');

  h.todo(db, 'solo');
  db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at) VALUES ('tn2','m3','T','D','t')").run();
  ops.replacePlacementRow(db, { oldRef: D('solo'), newRef: T('tn2'), childOps });
  assert.equal(db.prepare("SELECT item_id i FROM topics WHERE id='tn2'").get().i, null);
});

// Echte Verschiebe-Faelle (Schnittstelle 6): INSERT neu -> replacePlacementRow -> Retargets -> DELETE alt
test('Thema(Anker) -> ToDo: Kind-Daten am neuen Anker, I3 gewahrt, Item bleibt verknuepft', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' });
  const childOps = h.mkChildOps();
  prog(db, 'p1', 'topic', 't1');
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES ('at','u1','topic','t1','f','s.bin','t')").run();
  db.prepare("INSERT INTO todos(id,user_id,title,description,created_at) VALUES ('dn','u1','T','','t')").run();
  ops.replacePlacementRow(db, { oldRef: T('t1'), newRef: D('dn'), childOps });
  db.prepare("DELETE FROM topics WHERE id='t1'").run();
  const it = db.prepare("SELECT * FROM items WHERE id='i1'").get();
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id], ['topic', 't2']);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='topic' AND ref_id='t2'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_type='topic' AND ref_id='t2'"), 1);
  assert.equal(db.prepare("SELECT item_id i FROM todos WHERE id='dn'").get().i, 'i1');
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM todos WHERE item_id='i1'"), 1); // I3
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM topics WHERE item_id='i1'"), 1);
});

test('ToDo(Anker) -> Thema: Kind-Daten am neuen Anker, Item bleibt verknuepft', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'todo', 'd1');
  h.todo(db, 'd1', 'u1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' });
  const childOps = h.mkChildOps();
  prog(db, 'p1', 'todo', 'd1');
  db.prepare("INSERT INTO topics(id,meeting_id,title,description,created_at) VALUES ('tn','m1','T','','t')").run();
  ops.replacePlacementRow(db, { oldRef: D('d1'), newRef: T('tn'), childOps });
  db.prepare("DELETE FROM todos WHERE id='d1'").run();
  const it = db.prepare("SELECT * FROM items WHERE id='i1'").get();
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id], ['topic', 't2']);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='topic' AND ref_id='t2'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM todos WHERE item_id='i1'"), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM topics WHERE item_id='i1'"), 2);
});

test('replacePlacementRow: ungueltige Refs werfen', () => {
  const { db, childOps } = linked3();
  assert.throws(() => ops.replacePlacementRow(db, { oldRef: { refType: 'x', refId: 'a' }, newRef: T('t1'), childOps }), TypeError);
});
