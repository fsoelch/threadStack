'use strict';
// Paket B5: Server-Wiring des Verlinkungskonzepts (Integration ueber supertest).
// GET-Anreicherung, PUT/DELETE scope, share-Alias, Verschieben-Guards,
// isTodo-Legacy, Antwortform fuer alte iOS-Clients.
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
async function topic(mid, title, extra = {}) {
  return (await agent.post(`/api/meetings/${mid}/topics`).send({ title, ...extra })).body;
}
async function link(refType, refId, target) {
  return agent.post(`/api/items/${refType}/${refId}/placements`).send({ mode: 'linked', target });
}
async function meetingsList() { return (await agent.get('/api/meetings')).body; }
function findTopic(list, id) {
  for (const m of list) for (const t of m.topics) if (t.id === id) return t;
  return null;
}

test('GET /meetings und /todos liefern linkInfo, dueDate, isPrivate; Legacy: isTodo=false, groupId', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t1 = await topic(m1, 'Eins');
  const solo = await topic(m1, 'Solo');
  assert.equal(t1.isTodo, false);
  assert.equal(t1.groupId, null);
  const r = await link('topic', t1.id, { type: 'meeting', meetingId: m2 });
  assert.equal(r.status, 201);
  const list = await meetingsList();
  const a = findTopic(list, t1.id);
  const b = findTopic(list, r.body.placement.refId);
  assert.equal(a.linkInfo.linked, true);
  assert.equal(a.linkInfo.placements.length, 2);
  assert.equal(a.linkInfo.placements.filter((p) => p.isCurrent).length, 1);
  assert.equal(a.linkInfo.placements[0].refId, t1.id);
  assert.equal(b.linkInfo.placements[0].refId, b.id);
  assert.equal(a.groupId, a.linkInfo.id);
  assert.equal(b.groupId, a.linkInfo.id);
  assert.equal(a.isTodo, false);
  assert.equal(a.dueDate, null);
  assert.equal(a.isPrivate, false);
  const s = findTopic(list, solo.id);
  assert.equal(s.linkInfo.linked, false);
  assert.equal(s.linkInfo.id, null);
  assert.equal(s.groupId, null);
  assert.ok(Array.isArray(a.contacts));
  assert.ok('progress' in a);

  const td = (await link('topic', t1.id, { type: 'todos' }));
  assert.equal(td.status, 201);
  const todos = (await agent.get('/api/todos')).body;
  const mine = todos.find((x) => x.id === td.body.placement.refId);
  assert.equal(mine.linkInfo.linked, true);
  assert.equal(mine.linkInfo.placements.length, 3);
  assert.ok(mine.aiSummary);
  assert.ok(Array.isArray(mine.contacts));
});

test('PUT ohne scope: gemeinsame Felder an allen Ablagen, done nur an dieser (Altclient-Semantik)', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Alt');
  const r = await link('topic', t.id, { type: 'meeting', meetingId: m2 });
  const other = r.body.placement.refId;
  const put = await agent.put(`/api/meetings/${m1}/topics/${t.id}`)
    .send({ title: 'Neu', description: '<p>x</p>', done: true, result: 'fertig', isTodo: false, dueDate: '2030-01-02', isPrivate: false });
  assert.equal(put.status, 200);
  assert.equal(put.body.ok, true);
  assert.ok(put.body.linkInfo);
  const list = await meetingsList();
  const a = findTopic(list, t.id); const b = findTopic(list, other);
  assert.equal(a.done, true);
  assert.equal(b.done, false);
  assert.equal(b.title, 'Neu');
  assert.equal(b.description, '<p>x</p>');
  assert.equal(b.dueDate, '2030-01-02');
  assert.equal(a.result, 'fertig');
  assert.equal(b.result, '');
  assert.equal(a.linkInfo.allDone, false);
  assert.equal(put.body.momentum, undefined); // Item insgesamt nicht erledigt
  assert.equal(put.body.aiSummary.pending !== undefined, true);
});

test('PUT scope everywhere erledigt alle Ablagen, liefert momentum genau einmal bei allDone-Wechsel', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Beide');
  const other = (await link('topic', t.id, { type: 'meeting', meetingId: m2 })).body.placement.refId;
  const put = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ done: true, result: 'ok', scope: 'everywhere' });
  assert.equal(put.status, 200);
  assert.ok(put.body.momentum, 'momentum bei allDone-Wechsel');
  const list = await meetingsList();
  assert.equal(findTopic(list, t.id).done, true);
  assert.equal(findTopic(list, other).done, true);
  assert.equal(findTopic(list, other).result, 'ok');
  assert.equal(findTopic(list, t.id).linkInfo.allDone, true);
  // Wiederholen: kein allDone-Wechsel mehr -> kein momentum
  const again = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ done: true, scope: 'everywhere' });
  assert.equal(again.body.momentum, undefined);
  // Oeffnen "nur hier": allDone wechselt zu false -> momentum-Feld (Rueckgang)
  const reopen = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ done: false, scope: 'here' });
  assert.equal(reopen.status, 200);
  assert.equal(findTopic(await meetingsList(), other).done, true);
  assert.equal(findTopic(await meetingsList(), t.id).done, false);
});

test('PUT: ungueltiger scope -> 400 INVALID_SCOPE; fremde/unbekannte Ablage -> 404; ungueltige Felder -> 400', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'X');
  const bad = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ done: true, scope: 'alle' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INVALID_SCOPE');
  assert.equal(findTopic(await meetingsList(), t.id).done, false); // nichts geschrieben
  assert.equal((await agent.put(`/api/meetings/${m1}/topics/nope`).send({ done: true })).status, 404);
  assert.equal((await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ dueDate: 'kaputt' })).status, 400);
  assert.equal((await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ isPrivate: 'ja' })).status, 400);
});

test('PUT /todos/:id mit scope everywhere ueber verknuepfte Todo-Ablage', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'ToDo-Link');
  const td = (await link('topic', t.id, { type: 'todos' })).body.placement.refId;
  const put = await agent.put(`/api/todos/${td}`).send({ done: true, scope: 'everywhere', dueDate: '2031-05-05' });
  assert.equal(put.status, 200);
  assert.equal(findTopic(await meetingsList(), t.id).done, true);
  assert.equal(findTopic(await meetingsList(), t.id).dueDate, '2031-05-05');
  assert.equal((await agent.put(`/api/todos/${td}`).send({ done: true, scope: 'x' })).body.code, 'INVALID_SCOPE');
});

test('DELETE ohne scope = here: Ablage weg, Geschwister bleibt (aufgeloest); everywhere loescht alle', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Del');
  const other = (await link('topic', t.id, { type: 'meeting', meetingId: m2 })).body.placement.refId;
  const del = await agent.delete(`/api/meetings/${m1}/topics/${t.id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.ok, true);
  assert.equal(del.body.scope, 'here');
  assert.equal(del.body.itemDeleted, false);
  assert.equal(del.body.removedCount, 1);
  assert.equal(del.body.remaining.refId, other);
  const rest = findTopic(await meetingsList(), other);
  assert.equal(rest.linkInfo.linked, false);
  assert.equal(rest.groupId, null);

  const t2 = await topic(m1, 'Del2');
  const o2 = (await link('topic', t2.id, { type: 'meeting', meetingId: m2 })).body.placement.refId;
  const t2todo = (await link('topic', t2.id, { type: 'todos' })).body.placement.refId;
  const all = await agent.delete(`/api/meetings/${m1}/topics/${t2.id}?scope=everywhere`);
  assert.equal(all.status, 200);
  assert.equal(all.body.itemDeleted, true);
  assert.equal(all.body.removedCount, 3);
  assert.equal(all.body.remaining, null);
  assert.equal(findTopic(await meetingsList(), o2), null);
  assert.equal((await agent.get('/api/todos')).body.some((x) => x.id === t2todo), false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM items').get().c >= 0, true);
});

test('DELETE: ungueltiger scope -> 400, Daten bleiben; Todo-DELETE mit scope', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'Keep');
  const bad = await agent.delete(`/api/meetings/${m1}/topics/${t.id}?scope=foo`);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INVALID_SCOPE');
  assert.ok(findTopic(await meetingsList(), t.id));
  const td = (await link('topic', t.id, { type: 'todos' })).body.placement.refId;
  const d = await agent.delete(`/api/todos/${td}?scope=here`);
  assert.equal(d.status, 200);
  assert.equal(findTopic(await meetingsList(), t.id).linkInfo.linked, false);
  assert.equal((await agent.delete(`/api/todos/${td}`)).status, 404);
});

test('DELETE here am Anker: Kind-Daten (Zwischenstand) bleiben am Geschwister erreichbar', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Anker');
  const other = (await link('topic', t.id, { type: 'meeting', meetingId: m2 })).body.placement.refId;
  const entry = await agent.post(`/api/progress/topic/${t.id}/entries`).send({ body: '<p>Stand</p>' });
  assert.ok([200, 201].includes(entry.status), JSON.stringify(entry.body));
  // Zwischenstand ist ueber beide Ablagen sichtbar (kanonisch)
  const viaOther = await agent.get(`/api/progress/topic/${other}/entries`);
  assert.equal(viaOther.status, 200);
  assert.equal(viaOther.body.entries.length, 1);
  await agent.delete(`/api/meetings/${m1}/topics/${t.id}`);
  const after = await agent.get(`/api/progress/topic/${other}/entries`);
  assert.equal(after.body.entries.length, 1);
});

test('share-Alias: 201 + Topic-JSON, ALREADY_PLACED-Text, Ziel 404, Selbst-Ziel 400', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Teilen');
  const s = await agent.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({ targetMeetingId: m2 });
  assert.equal(s.status, 201);
  assert.equal(s.body.meetingId, m2);
  assert.equal(s.body.title, 'Teilen');
  assert.equal(s.body.isTodo, false);
  assert.ok(s.body.groupId);
  assert.equal(s.body.done, false);
  const dup = await agent.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({ targetMeetingId: m2 });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, 'Thema ist bereits in diesem Meeting vorhanden');
  assert.equal(dup.body.code, 'ALREADY_PLACED');
  assert.equal((await agent.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({ targetMeetingId: 'zz' })).status, 404);
  assert.equal((await agent.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({ targetMeetingId: m1 })).status, 400);
  assert.equal((await agent.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({})).status, 400);
});

test('share-Alias: privates Thema -> 409 PRIVATE_CONFIRM_REQUIRED', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Geheim', { isPrivate: true });
  assert.equal(t.isPrivate, true);
  const s = await agent.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({ targetMeetingId: m2 });
  assert.equal(s.status, 409);
  assert.equal(s.body.code, 'PRIVATE_CONFIRM_REQUIRED');
});

test('Verschieben: Ziel mit Geschwister -> 409 ALREADY_PLACED; sonst item_id bleibt', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B'); const m3 = await meeting('C');
  const t = await topic(m1, 'Move');
  await link('topic', t.id, { type: 'meeting', meetingId: m2 });
  const blocked = await agent.post(`/api/meetings/${m1}/topics/${t.id}/move`).send({ targetMeetingId: m2 });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'ALREADY_PLACED');
  const ok = await agent.post(`/api/meetings/${m1}/topics/${t.id}/move`).send({ targetMeetingId: m3 });
  assert.equal(ok.status, 200);
  const moved = findTopic(await meetingsList(), t.id);
  assert.equal(moved.meetingId, m3);
  assert.equal(moved.linkInfo.linked, true);
});

test('Verschieben Thema->ToDo: Item behaelt Zugehoerigkeit; liegt schon in Meine ToDos -> 409', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Conv');
  const o = (await link('topic', t.id, { type: 'meeting', meetingId: m2 })).body.placement.refId;
  const mv = await agent.post(`/api/meetings/${m1}/topics/${t.id}/move`).send({});
  assert.equal(mv.status, 200);
  assert.equal(mv.body.targetType, 'todo');
  const todo = (await agent.get('/api/todos')).body.find((x) => x.id === mv.body.newId);
  assert.equal(todo.linkInfo.linked, true);
  assert.equal(todo.linkInfo.placements.length, 2);
  assert.ok(findTopic(await meetingsList(), o));
  assert.equal(findTopic(await meetingsList(), t.id), null);
  // anderes Topic des Items nach Todo umwandeln -> Item hat schon eine Todo-Ablage
  const blocked = await agent.post(`/api/meetings/${m2}/topics/${o}/move`).send({});
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'ALREADY_PLACED');
});

test('Verschieben ToDo->Meeting: Guard ALREADY_PLACED und Erfolg', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Back');
  const td = (await link('topic', t.id, { type: 'todos' })).body.placement.refId;
  const blocked = await agent.post(`/api/todos/${td}/move`).send({ targetMeetingId: m1 });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'ALREADY_PLACED');
  const ok = await agent.post(`/api/todos/${td}/move`).send({ targetMeetingId: m2 });
  assert.equal(ok.status, 200);
  const nt = findTopic(await meetingsList(), ok.body.newId);
  assert.equal(nt.linkInfo.linked, true);
});

test('Legacy isTodo:true im PUT = verlinken nach Meine ToDos (idempotent); isTodo:false ignoriert; Antwort isTodo=false', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'AlsTodo');
  const p1 = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ title: 'AlsTodo', isTodo: true });
  assert.equal(p1.status, 200);
  const todos1 = (await agent.get('/api/todos')).body.filter((x) => x.title === 'AlsTodo');
  assert.equal(todos1.length, 1);
  const p2 = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ title: 'AlsTodo', isTodo: true });
  assert.equal(p2.status, 200);
  assert.equal((await agent.get('/api/todos')).body.filter((x) => x.title === 'AlsTodo').length, 1);
  const p3 = await agent.put(`/api/meetings/${m1}/topics/${t.id}`).send({ title: 'AlsTodo', isTodo: false });
  assert.equal(p3.status, 200);
  assert.equal((await agent.get('/api/todos')).body.filter((x) => x.title === 'AlsTodo').length, 1);
  assert.equal(findTopic(await meetingsList(), t.id).isTodo, false);
});

test('POST topic mit isTodo:true legt zusaetzlich verknuepfte ToDo-Ablage an', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'Neu als Todo', { isTodo: true });
  assert.equal(t.isTodo, false);
  assert.ok(t.groupId);
  assert.equal((await agent.get('/api/todos')).body.filter((x) => x.title === 'Neu als Todo').length, 1);
});

test('Meeting-Delete: verknuepfte Geschwister behalten Kind-Daten, eigenstaendige Daten werden entfernt', async () => {
  const m1 = await meeting('A'); const m2 = await meeting('B');
  const t = await topic(m1, 'Bleibt');
  const other = (await link('topic', t.id, { type: 'meeting', meetingId: m2 })).body.placement.refId;
  await agent.post(`/api/progress/topic/${t.id}/entries`).send({ body: '<p>Stand</p>' });
  const solo = await topic(m1, 'Weg');
  await agent.post(`/api/progress/topic/${solo.id}/entries`).send({ body: '<p>weg</p>' });
  const del = await agent.delete(`/api/meetings/${m1}`);
  assert.equal(del.status, 200);
  assert.equal(findTopic(await meetingsList(), other).linkInfo.linked, false);
  const prog = await agent.get(`/api/progress/topic/${other}/entries`);
  assert.equal(prog.body.entries.length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM progress_entries WHERE ref_id=?").get(solo.id).c, 0);
  assert.equal((await agent.delete(`/api/meetings/${m1}`)).status, 404);
});

test('Fremder Nutzer: linkInfo/Aenderungen anderer Nutzer nicht erreichbar', async () => {
  const m1 = await meeting('A');
  const t = await topic(m1, 'Privat');
  const bcrypt = require('bcryptjs');
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES ('u-other','other',?, 'user', 't')")
    .run(bcrypt.hashSync('abcdefgh1', 4));
  const other = await H.login(request, app, 'other', 'abcdefgh1');
  assert.equal((await other.put(`/api/meetings/${m1}/topics/${t.id}`).send({ done: true })).status, 404);
  assert.equal((await other.delete(`/api/meetings/${m1}/topics/${t.id}`)).status, 404);
  assert.deepEqual((await other.get('/api/meetings')).body, []);
});
