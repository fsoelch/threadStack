'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ops = require('../lib/links/ops');
const read = require('../lib/links/read');
const h = require('./links_ops_helpers');
const { NOW, T, D } = h;

function setup() {
  const db = h.mkDb();
  h.meeting(db, 'm1', 'u1', 0); h.meeting(db, 'm2', 'u1', 1); h.meeting(db, 'mx', 'u2', 0);
  return { db, childOps: h.mkChildOps() };
}
const create = (db, childOps, o) => ops.createPlacement(db, {
  userId: 'u1', confirmPrivate: false, nowIso: NOW, childOps, ...o,
});

test('linked: eigenstaendige Quelle -> items-Zeile, Anker = Quelle, neue Ablage done=0', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1', { title: 'Titel', description: '<p>x</p>', due: '2026-05-01', done: true, sort: 3 });
  h.topic(db, 'other', 'm2', { sort: 4 });
  const r = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'meeting', meetingId: 'm2' } });
  assert.equal(r.ok, true);
  assert.equal(r.newRef.refType, 'topic');
  const it = db.prepare('SELECT * FROM items').all();
  assert.equal(it.length, 1);
  assert.deepEqual([it[0].anchor_ref_type, it[0].anchor_ref_id], ['topic', 't1']);
  const n = db.prepare('SELECT * FROM topics WHERE id=?').get(r.newRef.refId);
  assert.equal(n.item_id, it[0].id);
  assert.equal(db.prepare('SELECT item_id FROM topics WHERE id=?').get('t1').item_id, it[0].id);
  assert.equal(n.title, 'Titel'); assert.equal(n.description, '<p>x</p>'); assert.equal(n.due_date, '2026-05-01');
  assert.equal(n.done, 0); assert.equal(n.result, ''); assert.equal(n.completed_at, '');
  assert.equal(n.sort_order, 5); // MAX(4)+1
  assert.deepEqual(r.anchorRef, T('t1'));
  assert.equal(r.itemDoneBefore, true); assert.equal(r.itemDoneAfter, false);
});

test('linked nach Meine ToDos und aus ToDo ins Meeting; weiteres Verlinken haengt am selben Item', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1');
  const a = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'todos' } });
  assert.equal(a.newRef.refType, 'todo');
  const b = create(db, childOps, { source: a.newRef, mode: 'linked', target: { type: 'meeting', meetingId: 'm2' } });
  assert.equal(b.ok, true);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 1);
  assert.deepEqual(b.anchorRef, T('t1'));
  const info = read.linkInfoFor(db, 'u1', [T('t1')]).get('topic:t1');
  assert.equal(info.placements.length, 3);
});

test('copy: neues eigenstaendiges Item, Zuweisungen+Topic-Zuordnung kopiert, kein done/snooze/Zwischenstand', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1', { title: 'A', due: '2026-02-02', priv: true, done: true, snooze: '2026-03-03' });
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th','u1','Th','t')").run();
  db.prepare("INSERT INTO theme_links(id,theme_id,ref_type,ref_id,created_at) VALUES ('l1','th','topic','t1','t')").run();
  db.prepare("INSERT INTO contacts(id,user_id,name,created_at) VALUES ('c1','u1','C','t')").run();
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES ('a1','u1','c1','topic','t1','t')").run();
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES ('p1','u1','topic','t1','note','manual','x','x','t')").run();
  const r = create(db, childOps, {
    source: T('t1'), mode: 'copy', target: { type: 'meeting', meetingId: 'm2' }, confirmPrivate: true,
  });
  assert.equal(r.ok, true);
  const n = db.prepare('SELECT * FROM topics WHERE id=?').get(r.newRef.refId);
  assert.equal(n.item_id, null);
  assert.equal(n.title, 'A'); assert.equal(n.due_date, '2026-02-02'); assert.equal(n.is_private, 1);
  assert.equal(n.done, 0); assert.equal(n.snoozed_until, '');
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM theme_links WHERE ref_id=?', r.newRef.refId), 1);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM contact_assignments WHERE ref_id=?', r.newRef.refId), 1);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM progress_entries WHERE ref_id=?', r.newRef.refId), 0);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(r.itemDoneBefore, r.itemDoneAfter);
});

test('copy eines verknuepften Items nimmt Kind-Daten vom KANONISCHEN Anker', () => {
  const { db, childOps } = setup();
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.todo(db, 'd1', 'u1', { item: 'i1' });
  db.prepare("INSERT INTO contacts(id,user_id,name,created_at) VALUES ('c1','u1','C','t')").run();
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES ('a1','u1','c1','topic','t1','t')").run();
  const r = create(db, childOps, { source: D('d1'), mode: 'copy', target: { type: 'meeting', meetingId: 'm2' } });
  assert.equal(r.ok, true);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM contact_assignments WHERE ref_id=?', r.newRef.refId), 1);
  assert.deepEqual(r.anchorRef, T('t1'));
});

test('Fehlercodes: fehlende/fremde Quelle -> NOT_FOUND', () => {
  const { db, childOps } = setup();
  h.topic(db, 'tx', 'mx');
  const tgt = { type: 'meeting', meetingId: 'm2' };
  for (const source of [T('nope'), T('tx'), D('nope'), { refType: 'x', refId: 'a' }]) {
    const r = create(db, childOps, { source, mode: 'linked', target: tgt });
    assert.equal(r.ok, false); assert.equal(r.status, 404); assert.equal(r.code, 'NOT_FOUND');
  }
});

test('Fehlercodes: INVALID_INPUT (mode/target/confirmPrivate)', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1');
  const bad = [
    { mode: 'x', target: { type: 'todos' } },
    { mode: 'linked', target: null },
    { mode: 'linked', target: { type: 'meeting' } },
    { mode: 'linked', target: { type: 'meeting', meetingId: 5 } },
    { mode: 'linked', target: { type: 'bogus' } },
    { mode: 'linked', target: { type: 'todos' }, confirmPrivate: 'true' },
  ];
  for (const b of bad) {
    const r = create(db, childOps, { source: T('t1'), ...b });
    assert.equal(r.code, 'INVALID_INPUT', JSON.stringify(b)); assert.equal(r.status, 400);
  }
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics'), 1);
});

test('TARGET_NOT_FOUND: fehlend, fremd, archiviert (identisch)', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1'); h.meeting(db, 'ma', 'u1', 2); h.archiveMeeting(db, 'ma');
  for (const id of ['nope', 'mx', 'ma']) {
    const r = create(db, childOps, { source: T('t1'), mode: 'copy', target: { type: 'meeting', meetingId: id } });
    assert.equal(r.status, 404); assert.equal(r.code, 'TARGET_NOT_FOUND');
  }
});

test('SAME_LOCATION (Meeting und todos), beide Modi', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1'); h.todo(db, 'd1');
  for (const mode of ['copy', 'linked']) {
    let r = create(db, childOps, { source: T('t1'), mode, target: { type: 'meeting', meetingId: 'm1' } });
    assert.equal(r.code, 'SAME_LOCATION'); assert.equal(r.status, 400);
    r = create(db, childOps, { source: D('d1'), mode, target: { type: 'todos' } });
    assert.equal(r.code, 'SAME_LOCATION');
  }
});

test('ALREADY_PLACED in beiden Modi, auch ueber andere Ablage des Items', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1');
  const a = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'meeting', meetingId: 'm2' } });
  for (const mode of ['copy', 'linked']) {
    const r = create(db, childOps, { source: T('t1'), mode, target: { type: 'meeting', meetingId: 'm2' } });
    assert.equal(r.code, 'ALREADY_PLACED'); assert.equal(r.status, 409);
  }
  const t = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'todos' } });
  const again = create(db, childOps, { source: a.newRef, mode: 'copy', target: { type: 'todos' } });
  assert.equal(t.ok, true); assert.equal(again.code, 'ALREADY_PLACED');
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics'), 2);
});

test('PRIVATE_CONFIRM_REQUIRED nur fuer Meeting-Ziel; mit confirmPrivate:true ok', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1', { priv: true });
  let r = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'meeting', meetingId: 'm2' } });
  assert.equal(r.code, 'PRIVATE_CONFIRM_REQUIRED'); assert.equal(r.status, 409);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 0);
  r = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'todos' } });
  assert.equal(r.ok, true);
  h.topic(db, 't2', 'm1', { priv: true });
  r = create(db, childOps, { source: T('t2'), mode: 'copy', target: { type: 'meeting', meetingId: 'm2' }, confirmPrivate: true });
  assert.equal(r.ok, true);
});

test('Pruefreihenfolge: INVALID_INPUT vor TARGET_NOT_FOUND vor SAME_LOCATION', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1', { priv: true });
  assert.equal(create(db, childOps, { source: T('t1'), mode: 'zzz', target: { type: 'meeting', meetingId: 'nope' } }).code, 'INVALID_INPUT');
  assert.equal(create(db, childOps, { source: T('t1'), mode: 'copy', target: { type: 'meeting', meetingId: 'nope' } }).code, 'TARGET_NOT_FOUND');
  assert.equal(create(db, childOps, { source: T('t1'), mode: 'copy', target: { type: 'meeting', meetingId: 'm1' } }).code, 'SAME_LOCATION');
});

test('confirmPrivate:null ist ungueltig (INVALID_INPUT), einheitlich mit der Route', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1');
  const r = create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'todos' }, confirmPrivate: null });
  assert.equal(r.code, 'INVALID_INPUT');
  assert.equal(ops.parseCreateInput({ mode: 'copy', target: { type: 'todos' }, confirmPrivate: null }).ok, false);
  assert.equal(ops.parseCreateInput({ mode: 'copy', target: { type: 'todos', extra: 1 } }).ok, true);
});

test('Atomaritaet: Fehler in childOps.copyForCopy rollt alles zurueck', () => {
  const { db } = setup();
  h.topic(db, 't1', 'm1');
  const boom = { retarget() {}, deleteAll() {}, copyForCopy() { throw new Error('boom'); } };
  assert.throws(() => ops.createPlacement(db, {
    userId: 'u1', source: T('t1'), mode: 'copy', target: { type: 'meeting', meetingId: 'm2' },
    confirmPrivate: false, nowIso: NOW, childOps: boom,
  }), /boom/);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics'), 1);
});

test('Verschachtelbar: aeussere Transaktion rollt auch createPlacement zurueck', () => {
  const { db, childOps } = setup();
  h.topic(db, 't1', 'm1');
  assert.throws(() => db.transaction(() => {
    create(db, childOps, { source: T('t1'), mode: 'linked', target: { type: 'todos' } });
    throw new Error('outer');
  })(), /outer/);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM items'), 0);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 0);
  assert.equal(db.prepare('SELECT item_id FROM topics WHERE id=?').get('t1').item_id, null);
});

test('writeShared: Patch an ALLEN Ablagen identisch (auch archivierte), eigenstaendig nur eigene Zeile', () => {
  const { db } = setup();
  h.item(db, 'i1', 'u1', 'topic', 't1');
  h.topic(db, 't1', 'm1', { item: 'i1' }); h.topic(db, 't2', 'm2', { item: 'i1' }); h.todo(db, 'd1', 'u1', { item: 'i1' });
  h.archiveMeeting(db, 'm2');
  const r = ops.writeShared(db, { ref: D('d1'), nowIso: NOW, patch: { title: 'N', description: 'D', snoozedUntil: '2026-09-09', dueDate: '2026-08-08', isPrivate: true } });
  assert.equal(r.refs.length, 3);
  for (const [tb, id] of [['topics', 't1'], ['topics', 't2'], ['todos', 'd1']]) {
    const row = db.prepare(`SELECT * FROM ${tb} WHERE id=?`).get(id);
    assert.deepEqual([row.title, row.description, row.snoozed_until, row.due_date, row.is_private, row.updated_at],
      ['N', 'D', '2026-09-09', '2026-08-08', 1, NOW]);
  }
  h.todo(db, 'solo');
  assert.equal(ops.writeShared(db, { ref: D('solo'), nowIso: NOW, patch: { title: 'S', snoozedUntil: null } }).refs.length, 1);
  assert.equal(db.prepare("SELECT title FROM todos WHERE id='d1'").get().title, 'N');
  assert.equal(db.prepare("SELECT snoozed_until s FROM todos WHERE id='solo'").get().s, '');
});
