'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createChildDataOps } = require('../lib/links/child-data');
const h = require('./links_ops_helpers');
const { NOW, T, D } = h;

// Tabellen mit ref_type/node_type-Spalte, die childOps bewusst behandelt.
const HANDLED = new Set([
  'theme_links', 'ai_artifacts', 'attachments', 'stack_frames', 'graph_node_positions',
  'progress_entries', 'progress_meta', 'contact_assignments',
]);
// Bewusst NICHT von childOps bewegt (Begruendung):
const IGNORED = new Set([
  'search_index',          // Trigger-gepflegt je Zeile (Dedupe in GET /search)
  'client_create_tokens',  // Anlage-Token je Ablage
  'archive_state',         // nur ref_type='meeting'
]);

test('childOps kennt ALLE Tabellen mit ref_type/node_type-Spalte (Fail bei unbekannten)', () => {
  const db = h.mkDb();
  const found = [];
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    const cols = db.prepare(`PRAGMA table_info(${t.name})`).all().map((c) => c.name);
    if (cols.includes('ref_type') || cols.includes('node_type')) found.push(t.name);
  }
  const unknown = found.filter((n) => !HANDLED.has(n) && !IGNORED.has(n));
  assert.deepEqual(unknown, [],
    `Neue ref-gebundene Tabelle(n) ${unknown.join(', ')}: in lib/links/child-data.js aufnehmen und hier eintragen`);
  for (const n of HANDLED) assert.ok(found.includes(n), `${n} existiert nicht mehr`);
});

function seed(db, ref, tag) {
  const { refType, refId } = ref;
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES (?,?,?,'t') ON CONFLICT DO NOTHING").run('th1', 'u1', 'Th');
  db.prepare("INSERT INTO theme_links(id,theme_id,ref_type,ref_id,created_at) VALUES (?,?,?,?,'t')").run(`tl${tag}`, 'th1', refType, refId);
  db.prepare("INSERT INTO ai_artifacts(id,user_id,ref_type,ref_id,feature,content,created_at) VALUES (?,?,?,?,?,'c','t')").run(`ab${tag}`, 'u1', refType, refId, 'brief');
  db.prepare("INSERT INTO ai_artifacts(id,user_id,ref_type,ref_id,feature,content,created_at) VALUES (?,?,?,?,?,'c','t')").run(`as${tag}`, 'u1', refType, refId, 'description_summary');
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,created_at) VALUES (?,?,?,?,'f',?,'t')").run(`at${tag}`, 'u1', refType, refId, `${tag}.bin`);
  db.prepare("INSERT INTO stack_frames(id,user_id,ref_type,ref_id,next_step_note,pushed_at) VALUES (?,?,?,?,'n','t')").run(`sf${tag}`, 'u1', refType, refId);
  db.prepare("INSERT INTO graph_node_positions(user_id,node_type,node_id,x,y,updated_at) VALUES ('u1',?,?,1,2,'t')").run(refType, refId);
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES (?,?,?,?,'note','manual','x','x','t')").run(`pe${tag}`, 'u1', refType, refId);
  db.prepare("INSERT INTO progress_meta(ref_type,ref_id,user_id,created_at) VALUES (?,?,'u1','t')").run(refType, refId);
  db.prepare("INSERT INTO contacts(id,user_id,name,created_at) VALUES (?,?,'C','t') ON CONFLICT DO NOTHING").run(`c${tag}`, 'u1');
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES (?,?,?,?,?,'t')").run(`ca${tag}`, 'u1', `c${tag}`, refType, refId);
}
const cnt = (db, ref) => ({
  theme_links: h.count(db, 'SELECT COUNT(*) c FROM theme_links WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
  ai: h.count(db, 'SELECT COUNT(*) c FROM ai_artifacts WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
  att: h.count(db, 'SELECT COUNT(*) c FROM attachments WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
  stack: h.count(db, 'SELECT COUNT(*) c FROM stack_frames WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
  graph: h.count(db, 'SELECT COUNT(*) c FROM graph_node_positions WHERE node_type=? AND node_id=?', ref.refType, ref.refId),
  pe: h.count(db, 'SELECT COUNT(*) c FROM progress_entries WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
  pm: h.count(db, 'SELECT COUNT(*) c FROM progress_meta WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
  ca: h.count(db, 'SELECT COUNT(*) c FROM contact_assignments WHERE ref_type=? AND ref_id=?', ref.refType, ref.refId),
});

function world() {
  const db = h.mkDb();
  h.meeting(db, 'm1'); h.topic(db, 't1', 'm1'); h.todo(db, 'd1');
  return { db, childOps: h.mkChildOps() };
}

test('retarget: alle Tabellen wandern, Quelle leer, KI-Zusammenfassung der Quelle verworfen', () => {
  const { db, childOps } = world();
  seed(db, T('t1'), 'a');
  db.prepare("UPDATE topics SET completed_at='2026-01-01T00:00:00Z' WHERE id='t1'").run();
  childOps.retarget(db, 'u1', T('t1'), D('d1'));
  assert.deepEqual(cnt(db, T('t1')), { theme_links: 0, ai: 0, att: 0, stack: 0, graph: 0, pe: 0, pm: 0, ca: 0 });
  const to = cnt(db, D('d1'));
  assert.deepEqual(to, { theme_links: 1, ai: 1, att: 1, stack: 1, graph: 1, pe: 1, pm: 1, ca: 1 });
  assert.equal(db.prepare("SELECT feature f FROM ai_artifacts WHERE ref_id='d1'").get().f, 'brief');
  assert.equal(db.prepare("SELECT completed_at c FROM todos WHERE id='d1'").get().c, '2026-01-01T00:00:00Z');
});

test('retarget: Konflikte (theme_links/graph/assignments) fuehren zusammen statt zu werfen', () => {
  const { db, childOps } = world();
  seed(db, T('t1'), 'a');
  seed(db, D('d1'), 'b'); // gleiche Theme, gleicher Kontakt? (Kontakt cb) - Theme gleich
  db.prepare("INSERT OR IGNORE INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES ('ca2','u1','ca','todo','d1','t')").run();
  childOps.retarget(db, 'u1', T('t1'), D('d1'));
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_id='d1'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_id='t1'"), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM graph_node_positions WHERE node_id='d1'"), 1);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM graph_node_positions WHERE node_id='t1'"), 0);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM attachments WHERE ref_id='d1'"), 2);
});

test('retarget: No-Op bei from == to; ungueltige Eingaben werfen; fremder Nutzer unberuehrt', () => {
  const { db, childOps } = world();
  seed(db, T('t1'), 'a');
  childOps.retarget(db, 'u1', T('t1'), T('t1'));
  assert.equal(cnt(db, T('t1')).att, 1);
  assert.throws(() => childOps.retarget(db, 'u1', { refType: 'x', refId: 'a' }, D('d1')), TypeError);
  assert.throws(() => childOps.retarget(db, 'u1', T('t1'), { refType: 'todo', refId: '' }), TypeError);
  assert.throws(() => childOps.retarget(db, '', T('t1'), D('d1')), TypeError);
  childOps.retarget(db, 'u2', T('t1'), D('d1')); // user-gebundene Tabellen: nichts von u1
  assert.equal(cnt(db, T('t1')).att, 1);
});

test('retarget atomar: Fehler im momentum-Schritt rollt alles zurueck', () => {
  const { db } = world();
  seed(db, T('t1'), 'a');
  const deps = h.stubDeps();
  deps.momentum.transferCompletion = () => { throw new Error('boom'); };
  assert.throws(() => createChildDataOps(deps).retarget(db, 'u1', T('t1'), D('d1')), /boom/);
  assert.equal(cnt(db, T('t1')).att, 1);
  assert.equal(cnt(db, D('d1')).att, 0);
});

test('copyForCopy: nur theme_links + assignments, neue IDs; Quelle bleibt', () => {
  const { db, childOps } = world();
  seed(db, T('t1'), 'a');
  childOps.copyForCopy(db, 'u1', T('t1'), D('d1'), NOW);
  assert.deepEqual(cnt(db, D('d1')), { theme_links: 1, ai: 0, att: 0, stack: 0, graph: 0, pe: 0, pm: 0, ca: 1 });
  assert.equal(cnt(db, T('t1')).att, 1);
  const ids = db.prepare('SELECT id FROM theme_links').all().map((r) => r.id);
  assert.equal(new Set(ids).size, 2);
  childOps.copyForCopy(db, 'u1', T('t1'), D('d1'), NOW); // idempotent
  assert.equal(cnt(db, D('d1')).theme_links, 1);
});

test('copyForCopy: fremde Themes werden nicht kopiert', () => {
  const { db, childOps } = world();
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('thx','u2','X','t')").run();
  db.prepare("INSERT INTO theme_links(id,theme_id,ref_type,ref_id,created_at) VALUES ('lx','thx','topic','t1','t')").run();
  childOps.copyForCopy(db, 'u1', T('t1'), D('d1'), NOW);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM theme_links WHERE ref_id='d1'"), 0);
});

test('deleteAll: loescht alle Tabellen fuer die Refs, liefert storedFiles, andere Refs bleiben', () => {
  const { db, childOps } = world();
  h.topic(db, 't2', 'm1');
  seed(db, T('t1'), 'a'); seed(db, D('d1'), 'b'); seed(db, T('t2'), 'c');
  const r = childOps.deleteAll(db, 'u1', [T('t1'), D('d1'), T('t1')]);
  assert.deepEqual(r.storedFiles.sort(), ['a.bin', 'b.bin']);
  assert.deepEqual(cnt(db, T('t1')), { theme_links: 0, ai: 0, att: 0, stack: 0, graph: 0, pe: 0, pm: 0, ca: 0 });
  assert.deepEqual(cnt(db, D('d1')), { theme_links: 0, ai: 0, att: 0, stack: 0, graph: 0, pe: 0, pm: 0, ca: 0 });
  assert.equal(cnt(db, T('t2')).att, 1);
  assert.deepEqual(childOps.deleteAll(db, 'u1', []), { storedFiles: [] });
  assert.throws(() => childOps.deleteAll(db, 'u1', [{ refType: 'bogus', refId: 'a' }]), TypeError);
});

test('createChildDataOps validiert DI-Buendel', () => {
  assert.throws(() => createChildDataOps({}), TypeError);
  const d = h.stubDeps(); delete d.assignments.copyAssignments;
  assert.throws(() => createChildDataOps(d), /copyAssignments/);
});
