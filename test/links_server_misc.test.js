'use strict';
// Paket B5: Stack, Anhaenge, Suche (Dedupe), Themen, Archiv, Backup-Restore-Reparatur,
// Boot-Migration und Query-Budget des Server-Wirings.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const H = require('./helpers');

let dir; let app; let db; let agent; let admin;

before(async () => {
  dir = H.setupEnv();
  ({ app, db } = H.loadServer(H.REPO_ROOT));
  admin = H.ensureTestAdmin(db);
  agent = await H.login(request, app, admin.username, admin.password);
});
after(() => H.cleanup(dir));

async function meeting(title) {
  return (await agent.post('/api/meetings').send({ title, color: '#6366f1' })).body.id;
}
async function topic(mid, title) {
  return (await agent.post(`/api/meetings/${mid}/topics`).send({ title })).body;
}
async function linkTo(refType, refId, target) {
  const r = await agent.post(`/api/items/${refType}/${refId}/placements`).send({ mode: 'linked', target });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.placement.refId;
}

test('Stack: push ueber Ablage liegt am Anker; zweite Ablage -> 409 conflict_existing; pop done = ueberall erledigt', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'StackItem');
  const other = await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  const push = await agent.post('/api/stack/push').send({ refType: 'topic', refId: other, nextStepNote: 'weiter' });
  assert.equal(push.status, 201);
  assert.equal(push.body.frame.ref_id, t.id); // Anker (erste Ablage)
  const dup = await agent.post('/api/stack/push').send({ refType: 'topic', refId: t.id, nextStepNote: 'nochmal' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'conflict_existing');
  const dup2 = await agent.post('/api/stack/push').send({ refType: 'topic', refId: other, nextStepNote: 'nochmal' });
  assert.equal(dup2.status, 409);

  const pop = await agent.post(`/api/stack/pop/${push.body.frame.id}`).send({ resolution: 'done', result: 'erledigt' });
  assert.equal(pop.status, 200);
  assert.equal(pop.body.applied.topicDone, true);
  const list = (await agent.get('/api/meetings')).body;
  const rows = list.flatMap((m) => m.topics).filter((x) => x.id === t.id || x.id === other);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((x) => x.done === true && x.result === 'erledigt'));
});

test('Stack: pop snoozed schreibt Schlafen-bis an alle Ablagen', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Snooze');
  const other = await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  const push = await agent.post('/api/stack/push').send({ refType: 'topic', refId: t.id, nextStepNote: 'n' });
  const until = '2031-01-01T09:00:00.000Z';
  const pop = await agent.post(`/api/stack/pop/${push.body.frame.id}`).send({ resolution: 'snoozed', snoozedUntil: until });
  assert.equal(pop.status, 200);
  assert.equal(pop.body.applied.snoozedUntil, until);
  const rows = (await agent.get('/api/meetings')).body.flatMap((m) => m.topics).filter((x) => x.id === t.id || x.id === other);
  assert.ok(rows.every((x) => x.snoozedUntil === until));
});

test('Anhaenge: Upload ueber Ablage B ist an Ablage A sichtbar (Anker), Fremder 404', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Anhang');
  const other = await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  const up = await agent.post(`/api/attachments/topic/${other}?filename=a.txt`)
    .set('Content-Type', 'text/plain').send(Buffer.from('hallo'));
  assert.equal(up.status, 201);
  assert.equal(up.body.refId, t.id);
  const listA = await agent.get(`/api/attachments/topic/${t.id}`);
  const listB = await agent.get(`/api/attachments/topic/${other}`);
  assert.equal(listA.body.length, 1);
  assert.equal(listB.body.length, 1);
  assert.equal(listB.body[0].id, up.body.id);
  // Ablage entfernen ("nur hier") - Anhang bleibt am Geschwister
  await agent.delete(`/api/meetings/${m1}/topics/${t.id}`);
  const after2 = await agent.get(`/api/attachments/topic/${other}`);
  assert.equal(after2.body.length, 1);
  // ueberall loeschen entfernt Anhang inkl. Datei
  const f = require('node:fs'); const p = require('node:path');
  const stored = db.prepare('SELECT stored_as FROM attachments WHERE id=?').get(up.body.id).stored_as;
  const full = p.join(process.env.DATA_DIR, 'uploads', stored);
  assert.equal(f.existsSync(full), true);
  await agent.delete(`/api/meetings/${m2}/topics/${other}?scope=everywhere`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attachments WHERE id=?').get(up.body.id).c, 0);
  assert.equal(f.existsSync(full), false);
});

test('Suche: Treffer derselben verknuepften Item werden dedupliziert; Repraesentant = aktive Ablage, linkInfo', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Zebrafisch Quartalsplan');
  await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  await linkTo('topic', t.id, { type: 'todos' });
  const res = await agent.get('/api/search?q=Zebrafisch');
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  const hit = res.body[0];
  assert.ok(hit.linkInfo);
  assert.equal(hit.linkInfo.placements.length, 3);
  assert.equal(hit.linkInfo.placements.filter((p) => p.isCurrent).length, 1);
  assert.equal(hit.linkInfo.placements[0].refId, hit.id);
  assert.equal(hit.type, 'todo'); // todos-Ablage zuerst in der Reihenfolge
  assert.equal(hit.archived, false);
  // Eigenstaendiges Item: Form wie bisher plus linkInfo
  const solo = await topic(m1, 'Kolibri Einzelstueck');
  const r2 = await agent.get('/api/search?q=Kolibri');
  assert.equal(r2.body.length, 1);
  assert.equal(r2.body[0].id, solo.id);
  assert.equal(r2.body[0].meetingId, m1);
  assert.equal(r2.body[0].linkInfo.linked, false);
});

test('Themen: GET /themes/:id/todos findet Todo-Ablage auch wenn der Anker ein Thema ist; Links liegen am Anker', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'Themen-Item');
  const todoId = await linkTo('topic', t.id, { type: 'todos' });
  const th = (await agent.post('/api/themes').send({ title: 'Thema X' })).body;
  const lk = await agent.post(`/api/themes/${th.id}/links`).send({ refType: 'todo', refId: todoId });
  assert.equal(lk.status, 201);
  assert.equal(lk.body.refType, 'todo'); // Antwort = angefragte Ablage
  assert.equal(lk.body.refId, todoId);
  assert.equal(db.prepare('SELECT ref_id FROM theme_links WHERE id=?').get(lk.body.id).ref_id, t.id); // gespeichert am Anker
  const again = await agent.post(`/api/themes/${th.id}/links`).send({ refType: 'topic', refId: t.id });
  assert.equal(again.status, 409);
  const todos = await agent.get(`/api/themes/${th.id}/todos`);
  assert.equal(todos.status, 200);
  assert.equal(todos.body.length, 1);
  assert.equal(todos.body[0].id, todoId);
  assert.ok(todos.body[0].linkInfo);
  // PUT /todos/:id/themes ersetzt am Anker
  const th2 = (await agent.post('/api/themes').send({ title: 'Thema Y' })).body;
  const put = await agent.put(`/api/todos/${todoId}/themes`).send({ themeIds: [th2.id] });
  assert.equal(put.status, 200);
  const links = db.prepare('SELECT theme_id, ref_type, ref_id FROM theme_links WHERE ref_id=?').all(t.id);
  assert.deepEqual(links.map((l) => l.theme_id), [th2.id]);
});

test('Archiv: Archivieren re-ankert (I5), Archiv-Detail enthaelt linkInfo/progress je Thema, Ablage im Archiv schreibgeschuetzt', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Archivtest');
  const other = await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  await agent.post(`/api/progress/topic/${t.id}/entries`).send({ body: '<p>Stand</p>' });
  const arch = await agent.post(`/api/archive/meeting/${m1}`);
  assert.ok([200, 201].includes(arch.status), JSON.stringify(arch.body));
  const anchor = db.prepare('SELECT anchor_ref_id FROM items').all().map((x) => x.anchor_ref_id);
  assert.ok(anchor.includes(other), 'Anker wanderte in aktive Ablage');
  const detail = await agent.get(`/api/archive/meetings/${m1}`);
  assert.equal(detail.status, 200);
  const td = detail.body.topics.find((x) => x.id === t.id);
  assert.ok(td.linkInfo);
  assert.equal(td.linkInfo.linked, true);
  assert.equal(td.progress.entryCount, 1);
  assert.ok(Array.isArray(td.contacts));
  assert.equal(td.linkInfo.placements.find((p) => p.refId === t.id).archived, true);
  // Schreibschutz ueber die archivierte Ablage
  assert.equal((await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ title: 'x' })).status, 409);
  // aber aktive Ablage bleibt beschreibbar und aendert gemeinsame Felder (auch archivierte Zeile)
  assert.equal((await agent.put(`/api/meetings/${m2}/topics/${other}`).send({ title: 'Neu', done: true })).status, 200);
  assert.equal(db.prepare('SELECT title FROM topics WHERE id=?').get(t.id).title, 'Neu');
});

// ---- Query-Budget ---------------------------------------------------------
function countQueries(fn) {
  const origPrepare = db.prepare.bind(db);
  let n = 0;
  db.prepare = (sql) => {
    const st = origPrepare(sql);
    return new Proxy(st, {
      get(s, p) {
        if (p === 'all' || p === 'get' || p === 'run') return (...a) => { n++; return s[p](...a); };
        const v = s[p];
        return typeof v === 'function' ? v.bind(s) : v;
      },
    });
  };
  return Promise.resolve(fn()).then((r) => { delete db.prepare; return { n, r }; },
    (e) => { delete db.prepare; throw e; });
}

test('Query-Budget GET /meetings: 250 Zeilen (davon 50 verknuepfte Paare) <= Basis + 10 Queries', async () => {
  const bcrypt = require('bcryptjs');
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES ('u-budget','budget',?, 'user', 't')")
    .run(bcrypt.hashSync('abcdefgh1', 4));
  const ag = await H.login(request, app, 'budget', 'abcdefgh1');
  const insM = db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,?,?,?,?)");
  insM.run('bm1', 'u-budget', 'M1', '#6366f1', 0, 't1');
  insM.run('bm2', 'u-budget', 'M2', '#6366f1', 1, 't2');
  const insT = db.prepare("INSERT INTO topics(id,meeting_id,title,description,sort_order,created_at) VALUES (?,?,?,?,?,?)");
  db.transaction(() => {
    for (let i = 0; i < 150; i++) insT.run(`b1-${i}`, 'bm1', `T${i}`, 'd', i, `c${i}`);
    for (let i = 0; i < 50; i++) insT.run(`b2-${i}`, 'bm2', `L${i}`, 'd', i, `c${i}`);
  })();
  // M1 hat 200 Themen, M2 weitere 50 (= 250 Zeilen); unten werden 50 Paare (je 1 M1- und 1 M2-Thema) verknuepft
  db.transaction(() => { for (let i = 150; i < 200; i++) insT.run(`b1-${i}`, 'bm1', `T${i}`, 'd', i, `c${i}`); })();

  const base = await countQueries(() => ag.get('/api/meetings'));
  assert.equal(base.r.status, 200);
  assert.equal(base.r.body.flatMap((m) => m.topics).length, 250);

  db.transaction(() => {
    for (let i = 0; i < 50; i++) {
      db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,'topic',?,'t','t')")
        .run(`bi-${i}`, 'u-budget', `b1-${i}`);
      db.prepare('UPDATE topics SET item_id=? WHERE id IN (?,?)').run(`bi-${i}`, `b1-${i}`, `b2-${i}`);
    }
  })();
  const linked = await countQueries(() => ag.get('/api/meetings'));
  assert.equal(linked.r.status, 200);
  const rows = linked.r.body.flatMap((m) => m.topics);
  assert.equal(rows.filter((x) => x.linkInfo.linked).length, 100);
  assert.ok(linked.n <= base.n + 10, `Queries verknuepft=${linked.n}, Basis=${base.n}`);
  // und unabhaengig von N: deutlich weniger Queries als Zeilen
  assert.ok(linked.n < 60, `Queries=${linked.n}`);
});

// ---- Suche: Query-Budget ----------------------------------------------------
async function seedSearchUser(name, n) {
  const bcrypt = require('bcryptjs');
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES (?,?,?, 'user', 't')")
    .run(`u-${name}`, name, bcrypt.hashSync('abcdefgh1', 4));
  const ag = await H.login(request, app, name, 'abcdefgh1');
  const m1 = (await ag.post('/api/meetings').send({ title: 'S1', color: '#6366f1' })).body.id;
  const m2 = (await ag.post('/api/meetings').send({ title: 'S2', color: '#6366f1' })).body.id;
  for (let i = 0; i < n; i++) {
    const t = (await ag.post(`/api/meetings/${m1}/topics`).send({ title: `Quokka ${i}` })).body;
    await ag.post(`/api/items/topic/${t.id}/placements`).send({ mode: 'linked', target: { type: 'meeting', meetingId: m2 } });
    await ag.post(`/api/items/topic/${t.id}/placements`).send({ mode: 'linked', target: { type: 'todos' } });
  }
  return ag;
}

test('Query-Budget GET /search: konstant (N=2 vs N=40 verknuepfte Items), Dedupe je Item', async () => {
  const small = await seedSearchUser('sbs', 2);
  const big = await seedSearchUser('sbb', 40);
  const cs = await countQueries(() => small.get('/api/search?q=Quokka'));
  const cb = await countQueries(() => big.get('/api/search?q=Quokka'));
  assert.equal(cs.r.body.length, 2);
  assert.equal(cb.r.body.length, 40);
  assert.equal(cb.n, cs.n, `Queries N=40: ${cb.n}, N=2: ${cs.n}`);
});

// ---- Momentum bei Entfernen von Ablagen (Meeting-Delete, Archivieren, Wiederherstellen) ----
async function offenInMeetingErledigtInTodos(title) {
  const m = await meeting(title + '-M');
  const t = await topic(m, title);
  const td = await linkTo('topic', t.id, { type: 'todos' });
  assert.equal((await agent.put(`/api/todos/${td}`).send({ done: true })).status, 200); // nur hier
  const anchor = db.prepare('SELECT anchor_ref_type, anchor_ref_id FROM items WHERE id=(SELECT item_id FROM todos WHERE id=?)').get(td);
  assert.equal(anchor.anchor_ref_id, t.id);
  assert.equal(db.prepare('SELECT completed_at c FROM topics WHERE id=?').get(t.id).c, '');
  return { m, t, td };
}

test('Momentum: Meeting loeschen macht das Item insgesamt erledigt -> completed_at am neuen Anker', async () => {
  const { m, td } = await offenInMeetingErledigtInTodos('MomDel');
  assert.equal((await agent.delete(`/api/meetings/${m}`)).status, 200);
  assert.notEqual(db.prepare('SELECT completed_at c FROM todos WHERE id=?').get(td).c, '');
});

test('Momentum: Archivieren setzt completed_at, Wiederherstellen nimmt es wieder zurueck', async () => {
  const { m, td } = await offenInMeetingErledigtInTodos('MomArch');
  const arch = await agent.post(`/api/archive/meeting/${m}`).send({ acknowledgeStackConflict: true });
  assert.equal(arch.status, 200);
  assert.notEqual(db.prepare('SELECT completed_at c FROM todos WHERE id=?').get(td).c, '');
  const rest = await agent.delete(`/api/archive/meeting/${m}`);
  assert.equal(rest.status, 200);
  assert.equal(db.prepare('SELECT completed_at c FROM todos WHERE id=?').get(td).c, '');
});

test('Momentum: Stack-Pop done auf verknuepftem Item setzt completed_at (A-ARCH-2)', async () => {
  const m1 = await meeting('MP1'); const m2 = await meeting('MP2');
  const t = await topic(m1, 'PopMom');
  await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  const push = await agent.post('/api/stack/push').send({ refType: 'topic', refId: t.id, nextStepNote: 'n' });
  await agent.post(`/api/stack/pop/${push.body.frame.id}`).send({ resolution: 'done' });
  assert.notEqual(db.prepare('SELECT completed_at c FROM topics WHERE id=?').get(t.id).c, '');
});

// ---- Theme-Links ueber Nicht-Anker-Ablagen --------------------------------
test('Theme-Links: Zuordnung ueber Nicht-Anker-Ablage ist an allen Ablagen sichtbar, 2. Klick 409, Loeschen ueber Link-ID', async () => {
  const m1 = await meeting('TL1'); const m2 = await meeting('TL2');
  const t = await topic(m1, 'TL-Item');
  const other = await linkTo('topic', t.id, { type: 'meeting', meetingId: m2 });
  const th = (await agent.post('/api/themes').send({ title: 'Thema TL' })).body;
  const lk = await agent.post(`/api/themes/${th.id}/links`).send({ refType: 'topic', refId: other });
  assert.equal(lk.status, 201);
  assert.equal(lk.body.refId, other); // angefragte Ablage
  assert.equal(db.prepare('SELECT ref_id FROM theme_links WHERE id=?').get(lk.body.id).ref_id, t.id); // gespeichert am Anker
  const themes = (await agent.get('/api/themes')).body.find((x) => x.id === th.id);
  assert.deepEqual(themes.links.map((l) => l.refId).sort(), [t.id, other].sort());
  assert.ok(themes.links.every((l) => l.id === lk.body.id));
  assert.equal((await agent.post(`/api/themes/${th.id}/links`).send({ refType: 'topic', refId: t.id })).status, 409);
  assert.equal((await agent.post(`/api/themes/${th.id}/links`).send({ refType: 'topic', refId: other })).status, 409);
  const del = await agent.delete(`/api/themes/${th.id}/links/${themes.links[1].id}`);
  assert.equal(del.status, 200);
  assert.equal((await agent.get('/api/themes')).body.find((x) => x.id === th.id).links.length, 0);
});
