'use strict';
// Security-Nachbesserung Verlinkungskonzept: N1 (privat -> Meeting braucht Bestaetigung),
// N3 (createLimiter an share/move), N4 (Defense in Depth: kein nutzeruebergreifendes item_id).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const H = require('./helpers');
const links = require('../lib/links');

let dir; let app; let db; let A; let B; let adminId; let bobId;

before(async () => {
  dir = H.setupEnv();
  ({ app, db } = H.loadServer(H.REPO_ROOT));
  const admin = H.ensureTestAdmin(db);
  adminId = admin.id;
  A = await H.login(request, app, admin.username, admin.password);
  const u = await A.post('/api/users').send({ username: 'bob', password: 'bobbobbob1' });
  assert.equal(u.status, 201);
  bobId = db.prepare("SELECT id FROM users WHERE username='bob'").get().id;
  B = await H.login(request, app, 'bob', 'bobbobbob1');
});
after(() => H.cleanup(dir));

async function meeting(agent, title) {
  return (await agent.post('/api/meetings').send({ title, color: '#6366f1' })).body.id;
}

// ---- N1 ---------------------------------------------------------------
test('N1: POST /todos/:id/move privates ToDo ohne confirmPrivate -> 409 PRIVATE_CONFIRM_REQUIRED, nichts veraendert', async () => {
  const m = await meeting(A, 'N1');
  const todo = (await A.post('/api/todos').send({ title: 'geheim', isPrivate: true })).body;
  const r = await A.post(`/api/todos/${todo.id}/move`).send({ targetMeetingId: m });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'PRIVATE_CONFIRM_REQUIRED');
  assert.equal(r.body.error, links.PRIVATE_CONFIRM_REQUIRED_ERROR.message);
  assert.ok(db.prepare('SELECT 1 FROM todos WHERE id=?').get(todo.id), 'ToDo bleibt');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM topics WHERE meeting_id=?').get(m).c, 0);
  // Nicht-strikte Werte zaehlen nicht als Bestaetigung
  for (const bad of ['true', 1, null, 'yes']) {
    const x = await A.post(`/api/todos/${todo.id}/move`).send({ targetMeetingId: m, confirmPrivate: bad });
    assert.equal(x.status, 409, `confirmPrivate=${JSON.stringify(bad)}`);
  }
});

test('N1: mit confirmPrivate === true wird verschoben; nicht-privates ToDo braucht keine Bestaetigung', async () => {
  const m = await meeting(A, 'N1b');
  const priv = (await A.post('/api/todos').send({ title: 'priv', isPrivate: true })).body;
  const ok = await A.post(`/api/todos/${priv.id}/move`).send({ targetMeetingId: m, confirmPrivate: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const plain = (await A.post('/api/todos').send({ title: 'plain' })).body;
  const ok2 = await A.post(`/api/todos/${plain.id}/move`).send({ targetMeetingId: m });
  assert.equal(ok2.status, 200);
});

// ---- N4 ---------------------------------------------------------------
test('N4: GET /attachments liefert bei manipuliertem fremdem item_id keine fremden Anhaenge', async () => {
  const mA = await meeting(A, 'N4a');
  const tA = (await A.post(`/api/meetings/${mA}/topics`).send({ title: 'secretA' })).body;
  const mA2 = await meeting(A, 'N4a2');
  const l = await A.post(`/api/items/topic/${tA.id}/placements`).send({ mode: 'linked', target: { type: 'meeting', meetingId: mA2 } });
  assert.equal(l.status, 201, JSON.stringify(l.body));
  const att = await A.post(`/api/attachments/topic/${tA.id}?filename=a.txt`).set('Content-Type', 'text/plain').send(Buffer.from('hello'));
  assert.equal(att.status, 201, JSON.stringify(att.body));

  const mB = await meeting(B, 'N4b');
  const tB = (await B.post(`/api/meetings/${mB}/topics`).send({ title: 'topicB' })).body;
  const itemA = db.prepare('SELECT item_id FROM topics WHERE id=?').get(tA.id).item_id;
  db.prepare('UPDATE topics SET item_id=? WHERE id=?').run(itemA, tB.id); // Manipulation
  const r = await B.get(`/api/attachments/topic/${tB.id}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, []);
  // Eigentuemer sieht seinen Anhang weiterhin
  const own = await A.get(`/api/attachments/topic/${tA.id}`);
  assert.equal(own.body.length, 1);
});

test('N4: writeShared + canonicalRefs mit userId ignorieren fremde Zeilen', async () => {
  const mA = await meeting(A, 'W-A');
  const mA2 = await meeting(A, 'W-A2');
  const tA = (await A.post(`/api/meetings/${mA}/topics`).send({ title: 'Original' })).body;
  const l = await A.post(`/api/items/topic/${tA.id}/placements`).send({ mode: 'linked', target: { type: 'meeting', meetingId: mA2 } });
  assert.equal(l.status, 201);
  const itemA = db.prepare('SELECT item_id FROM topics WHERE id=?').get(tA.id).item_id;

  const mB = await meeting(B, 'W-B');
  const tB = (await B.post(`/api/meetings/${mB}/topics`).send({ title: 'BobTopic' })).body;
  const todoB = (await B.post('/api/todos').send({ title: 'BobTodo' })).body;
  db.prepare('UPDATE topics SET item_id=? WHERE id=?').run(itemA, tB.id);
  db.prepare('UPDATE todos SET item_id=? WHERE id=?').run(itemA, todoB.id);

  // Ausgangszeile gehoert A: Bobs Zeilen duerfen nicht ueberschrieben werden
  const res = links.writeShared(db, { ref: { refType: 'topic', refId: tA.id }, patch: { title: 'GEAENDERT' }, nowIso: new Date().toISOString() });
  assert.ok(res.refs.length >= 2);
  assert.equal(db.prepare('SELECT title FROM topics WHERE id=?').get(tB.id).title, 'BobTopic');
  assert.equal(db.prepare('SELECT title FROM todos WHERE id=?').get(todoB.id).title, 'BobTodo');
  assert.equal(db.prepare('SELECT title FROM topics WHERE id=?').get(tA.id).title, 'GEAENDERT');
  // umgekehrt: Ausgangszeile gehoert Bob -> As Zeilen bleiben unberuehrt
  links.writeShared(db, { ref: { refType: 'todo', refId: todoB.id }, patch: { title: 'BOB2' }, nowIso: new Date().toISOString() });
  assert.equal(db.prepare('SELECT title FROM topics WHERE id=?').get(tA.id).title, 'GEAENDERT');
  assert.equal(db.prepare('SELECT title FROM todos WHERE id=?').get(todoB.id).title, 'BOB2');

  // canonicalRefs: ohne userId (abwaertskompatibel) loest auf A's Anker auf, mit userId nicht
  const ref = { refType: 'topic', refId: tB.id };
  const unscoped = links.canonicalRefs(db, [ref]).get(`topic:${tB.id}`);
  assert.equal(unscoped.refId, tA.id);
  const scoped = links.canonicalRefs(db, [ref], bobId).get(`topic:${tB.id}`);
  assert.deepEqual(scoped, ref);
  const scopedOwn = links.canonicalRefs(db, [{ refType: 'topic', refId: tA.id }], adminId).get(`topic:${tA.id}`);
  assert.equal(scopedOwn.refId, tA.id);
  assert.deepEqual(links.canonicalRef(db, ref, bobId), ref);
});

// ---- N3 (am Ende: erschoepft das Limit des Nutzers) -------------------
test('N3: share/move/todos-move sind rate-limitiert (429 nach Ausschoepfung)', async () => {
  const m1 = await meeting(A, 'N3a');
  const m2 = await meeting(A, 'N3b');
  const t = (await A.post(`/api/meetings/${m1}/topics`).send({ title: 'x' })).body;
  let last;
  let got429 = false;
  for (let i = 0; i < 130 && !got429; i++) {
    last = await A.post(`/api/meetings/${m1}/topics/${t.id}/share`).send({ targetMeetingId: i === 0 ? m2 : 'nope' });
    got429 = last.status === 429;
  }
  assert.equal(got429, true, 'share liefert 429');
  assert.ok(last.headers['retry-after']);
  // gleicher Limiter-Zaehler (pro Nutzer): move-Routen ebenfalls 429
  const mv = await A.post(`/api/meetings/${m1}/topics/${t.id}/move`).send({ targetMeetingId: m2 });
  assert.equal(mv.status, 429);
  const tm = await A.post('/api/todos/whatever/move').send({ targetMeetingId: m2 });
  assert.equal(tm.status, 429);
});
