'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ops = require('../lib/links/ops');
const read = require('../lib/links/read');
const h = require('./links_ops_helpers');
const { NOW, T, D } = h;

// Item i1 mit Ablagen: t1 (m1, Anker), t2 (m2), d1 (todos)
function linked3() {
  const db = h.mkDb();
  h.meeting(db, 'm1', 'u1', 0); h.meeting(db, 'm2', 'u1', 1); h.meeting(db, 'mx', 'u2', 0);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1', title: 'T' });
  h.topic(db, 't2', 'm2', { item: 'i1', title: 'T' });
  h.todo(db, 'd1', 'u1', { item: 'i1', title: 'T' });
  return { db, childOps: h.mkChildOps() };
}
const upd = (db, childOps, o) => ops.applyUpdate(db, {
  userId: 'u1', shared: {}, state: {}, scope: 'here', nowIso: NOW, childOps, ...o,
});
const rem = (db, childOps, o) => ops.removePlacement(db, { userId: 'u1', childOps, ...o });
const done = (db, tb, id) => db.prepare(`SELECT done FROM ${tb} WHERE id=?`).get(id).done;

// ---- applyUpdate --------------------------------------------------------

test('applyUpdate: gemeinsame Felder an allen Ablagen, done nur hier (Default scope)', () => {
  const { db, childOps } = linked3();
  const r = upd(db, childOps, { ref: T('t2'), shared: { title: 'Neu', description: 'd2' }, state: { done: true, result: 'R', resultDate: '2026-01-02' } });
  assert.equal(r.ok, true);
  assert.equal(r.descriptionChanged, true);
  for (const [tb, id] of [['topics', 't1'], ['topics', 't2'], ['todos', 'd1']]) {
    assert.equal(db.prepare(`SELECT title FROM ${tb} WHERE id=?`).get(id).title, 'Neu');
  }
  assert.equal(done(db, 'topics', 't2'), 1);
  assert.equal(done(db, 'topics', 't1'), 0);
  assert.equal(db.prepare("SELECT result FROM topics WHERE id='t1'").get().result, '');
  assert.equal(r.itemDoneBefore, false); assert.equal(r.itemDoneAfter, false);
  assert.deepEqual(r.anchorRef, T('t1')); assert.equal(r.anchorTitle, 'Neu');
});

test('applyUpdate scope everywhere: alle NICHT archivierten Ablagen, archivierte eingefroren', () => {
  const { db, childOps } = linked3();
  h.archiveMeeting(db, 'm2');
  const r = upd(db, childOps, { ref: D('d1'), scope: 'everywhere', state: { done: true, result: 'Fertig', resultDate: '2026-02-02' } });
  assert.equal(done(db, 'topics', 't1'), 1); assert.equal(done(db, 'todos', 'd1'), 1);
  assert.equal(done(db, 'topics', 't2'), 0);
  assert.equal(db.prepare("SELECT result r FROM topics WHERE id='t1'").get().r, 'Fertig');
  assert.equal(db.prepare("SELECT result_date r FROM topics WHERE id='t2'").get().r, '');
  assert.equal(r.itemDoneBefore, false); assert.equal(r.itemDoneAfter, true);
  assert.equal(r.changedRefs.length >= 3, true);
});

test('applyUpdate: allDone-Wechsel (ueber letzte offene Ablage) wird gemeldet; Wiederoeffnen', () => {
  const { db, childOps } = linked3();
  upd(db, childOps, { ref: T('t1'), state: { done: true } });
  upd(db, childOps, { ref: T('t2'), state: { done: true } });
  const r = upd(db, childOps, { ref: D('d1'), state: { done: true } });
  assert.equal(r.itemDoneBefore, false); assert.equal(r.itemDoneAfter, true);
  const re = upd(db, childOps, { ref: D('d1'), state: { done: false } });
  assert.equal(re.itemDoneBefore, true); assert.equal(re.itemDoneAfter, false);
});

test('applyUpdate: eigenstaendiges Item ignoriert scope; INVALID_SCOPE und NOT_FOUND', () => {
  const { db, childOps } = linked3();
  h.todo(db, 'solo');
  const r = upd(db, childOps, { ref: D('solo'), scope: 'everywhere', state: { done: true } });
  assert.equal(r.ok, true); assert.equal(r.itemDoneAfter, true);
  assert.equal(upd(db, childOps, { ref: D('solo'), scope: 'all' }).code, 'INVALID_SCOPE');
  assert.equal(upd(db, childOps, { ref: D('solo'), scope: 'all' }).status, 400);
  h.topic(db, 'tx', 'mx');
  for (const ref of [T('tx'), D('nope')]) assert.equal(upd(db, childOps, { ref }).code, 'NOT_FOUND');
});

test('applyUpdate: descriptionChanged false bei gleichem Text; null/undefined-State bleibt unveraendert', () => {
  const { db, childOps } = linked3();
  const r = upd(db, childOps, { ref: T('t1'), shared: { description: '' }, state: { done: null, result: undefined } });
  assert.equal(r.descriptionChanged, false);
  assert.equal(done(db, 'topics', 't1'), 0);
});

test('applyUpdate legacyIsTodo: verlinkt nach Meine ToDos, idempotent', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1');
  h.topic(db, 't1', 'm1');
  const childOps = h.mkChildOps();
  const a = upd(db, childOps, { ref: T('t1'), legacyIsTodo: true });
  assert.equal(a.ok, true);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 1);
  const b = upd(db, childOps, { ref: T('t1'), legacyIsTodo: true });
  assert.equal(b.ok, true);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 1);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 1);
  upd(db, childOps, { ref: T('t1'), legacyIsTodo: false });
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 1);
});

test('applyUpdate: Fachfehler NACH Schreibvorgang rollt alles zurueck und wird als Fehlerobjekt geliefert', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.topic(db, 't1', 'm1', { title: 'Alt' });
  const childOps = h.mkChildOps();
  const orig = ops._impl.createPlacement;
  ops._impl.createPlacement = () => ({ ok: false, status: 409, code: 'PRIVATE_CONFIRM_REQUIRED', message: 'x' });
  try {
    const r = upd(db, childOps, { ref: T('t1'), shared: { title: 'Neu' }, state: { done: true }, legacyIsTodo: true });
    assert.equal(r.ok, false); assert.equal(r.code, 'PRIVATE_CONFIRM_REQUIRED');
  } finally { ops._impl.createPlacement = orig; }
  const row = db.prepare("SELECT title, done FROM topics WHERE id='t1'").get();
  assert.deepEqual([row.title, row.done], ['Alt', 0]);
});

// ---- removePlacement ----------------------------------------------------

test('removePlacement here (Nicht-Anker): Kind-Daten bleiben, Item bleibt bei >= 2 Ablagen', () => {
  const { db, childOps } = linked3();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p1','u1','topic','t1','note','manual','x','x','t')").run();
  const r = rem(db, childOps, { ref: D('d1'), scope: 'here' });
  assert.equal(r.ok, true); assert.equal(r.itemDeleted, false);
  assert.deepEqual(r.removedRefs, [D('d1')]);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t1'"), 1);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 1);
  assert.equal(r.remainingRef.refType, 'topic');
});

test('removePlacement here (Anker, 3 Ablagen): Re-Anchoring ohne Datenverlust', () => {
  const { db, childOps } = linked3();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p1','u1','topic','t1','note','manual','x','x','t')").run();
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES ('at','u1','topic','t1','f','s.bin','t')").run();
  db.prepare("INSERT INTO stack_frames(id,user_id,ref_type,ref_id,next_step_note,pushed_at) VALUES ('s1','u1','topic','t1','n','t')").run();
  db.prepare("INSERT INTO graph_node_positions(user_id,node_type,node_id,x,y,updated_at) VALUES ('u1','topic','t1',1,2,'t')").run();
  db.prepare("UPDATE topics SET completed_at='2026-01-01T00:00:00Z' WHERE id='t1'").run();
  const r = rem(db, childOps, { ref: T('t1'), scope: 'here' });
  assert.equal(r.ok, true);
  // neuer Anker: todos-Ablage hat Vorrang (Ordnung todos, aktive Meetings)
  assert.deepEqual(r.anchorRef, D('d1'));
  const it = db.prepare('SELECT * FROM items WHERE id=?').get('i1');
  assert.deepEqual([it.anchor_ref_type, it.anchor_ref_id], ['todo', 'd1']);
  for (const sql of [
    "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='todo' AND ref_id='d1'",
    "SELECT COUNT(*) c FROM attachments WHERE ref_type='todo' AND ref_id='d1'",
    "SELECT COUNT(*) c FROM stack_frames WHERE ref_type='todo' AND ref_id='d1'",
    "SELECT COUNT(*) c FROM graph_node_positions WHERE node_type='todo' AND node_id='d1'",
  ]) assert.equal(h.count(db, sql), 1, sql);
  assert.equal(db.prepare("SELECT completed_at c FROM todos WHERE id='d1'").get().c, '2026-01-01T00:00:00Z');
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM topics WHERE id='t1'"), 0);
  assert.equal(r.storedFiles.length, 0);
});

test('removePlacement here: Item mit 2 Ablagen wird aufgeloest (item_id NULL, items-Zeile weg)', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' });
  const childOps = h.mkChildOps();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p1','u1','topic','t1','note','manual','x','x','t')").run();
  const r = rem(db, childOps, { ref: T('t1'), scope: 'here' });
  assert.equal(r.ok, true);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(db.prepare("SELECT item_id i FROM topics WHERE id='t2'").get().i, null);
  assert.deepEqual(r.remainingRef, T('t2'));
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_id='t2'"), 1);
});

test('removePlacement here: itemDone-Wechsel (letzte offene Ablage entfernt)', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.meeting(db, 'm2', 'u1', 1);
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1', done: true }); h.topic(db, 't2', 'm2', { item: 'i1' });
  const r = rem(db, h.mkChildOps(), { ref: T('t2'), scope: 'here' });
  assert.equal(r.itemDoneBefore, false); assert.equal(r.itemDoneAfter, true);
});

test('removePlacement here eigenstaendig = vollstaendiges Loeschen inkl. Kind-Daten + storedFiles', () => {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.todo(db, 'd1');
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES ('at','u1','todo','d1','f','abc.bin','t')").run();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p1','u1','todo','d1','note','manual','x','x','t')").run();
  const r = rem(db, h.mkChildOps(), { ref: D('d1'), scope: 'here' });
  assert.equal(r.ok, true); assert.equal(r.itemDeleted, true); assert.equal(r.remainingRef, null);
  assert.deepEqual(r.storedFiles, ['abc.bin']);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 0);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM attachments'), 0);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM progress_entries'), 0);
});

test('removePlacement everywhere: alle Ablagen (auch archivierte) + alle Kind-Daten', () => {
  const { db, childOps } = linked3();
  h.archiveMeeting(db, 'm2');
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES ('at','u1','topic','t1','f','x.bin','t')").run();
  db.prepare("INSERT INTO ai_artifacts(id,user_id,ref_type,ref_id,feature,content,created_at) VALUES ('a','u1','topic','t1','brief','c','t')").run();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p1','u1','topic','t1','note','manual','x','x','t')").run();
  const r = rem(db, childOps, { ref: D('d1'), scope: 'everywhere' });
  assert.equal(r.itemDeleted, true); assert.equal(r.removedRefs.length, 3);
  assert.deepEqual(r.storedFiles, ['x.bin']);
  for (const q of ['topics', 'todos', 'items', 'attachments', 'ai_artifacts', 'progress_entries']) {
    assert.equal(h.count(db, `SELECT COUNT(*) c FROM ${q}`), 0, q);
  }
});

test('removePlacement: INVALID_SCOPE, NOT_FOUND (fremd), andere Nutzer unberuehrt', () => {
  const { db, childOps } = linked3();
  h.topic(db, 'tx', 'mx');
  assert.equal(rem(db, childOps, { ref: T('t1'), scope: 'weg' }).code, 'INVALID_SCOPE');
  assert.equal(rem(db, childOps, { ref: T('tx'), scope: 'here' }).code, 'NOT_FOUND');
  assert.equal(rem(db, childOps, { ref: D('nope'), scope: 'everywhere' }).status, 404);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics'), 3);
});

test('removePlacement: Self-Healing - verirrte Kind-Daten an Nicht-Anker werden zusammengefuehrt', () => {
  const { db, childOps } = linked3();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p9','u1','todo','d1','note','manual','x','x','t')").run();
  rem(db, childOps, { ref: D('d1'), scope: 'here' });
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM progress_entries WHERE ref_type='topic' AND ref_id='t1'"), 1);
});

test('removePlacement atomar: Fehler in retarget rollt Re-Anchoring + Loeschen zurueck', () => {
  const { db } = linked3();
  const boom = { retarget() { throw new Error('boom'); }, deleteAll() {}, copyForCopy() {} };
  assert.throws(() => rem(db, boom, { ref: T('t1'), scope: 'here' }), /boom/);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics'), 2);
  assert.equal(db.prepare("SELECT anchor_ref_id a FROM items WHERE id='i1'").get().a, 't1');
});

test('Invarianten nach Remove: LinkInfo konsistent', () => {
  const { db, childOps } = linked3();
  rem(db, childOps, { ref: T('t1'), scope: 'here' });
  const info = read.linkInfoFor(db, 'u1', [D('d1')]).get('todo:d1');
  assert.equal(info.linked, true); assert.equal(info.placements.length, 2);
});
