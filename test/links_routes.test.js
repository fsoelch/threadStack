'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const clientIdem = require('../lib/client-idempotency');
const { createLinksRouter } = require('../lib/links/routes');
const read = require('../lib/links/read');
const h = require('./links_ops_helpers');
const { T } = h;

function fail(res, status, code, msg) { res.status(status).json({ error: msg, code }); }

// Replay gemaess Vertrag (Verhalten 1:1 wie handleClientTokenReplay in server.js)
function replayFor(db) {
  return (res, userId, token, refType, loadRow, toBody) => {
    if (!token) return false;
    const hit = clientIdem.lookupClientToken(db, userId, token);
    if (!hit) return false;
    if (hit.refType !== refType) { fail(res, 409, 'CLIENT_TOKEN_CONFLICT', 'x'); return true; }
    const row = loadRow(hit.refId);
    if (row) res.status(200).json({ ...toBody(row), idempotent: true });
    else fail(res, 410, 'CLIENT_TOKEN_TARGET_GONE', 'x');
    return true;
  };
}

function mkApp(over = {}) {
  const db = h.mkDb();
  h.meeting(db, 'm1', 'u1', 0); h.meeting(db, 'm2', 'u1', 1); h.meeting(db, 'mx', 'u2', 0);
  const hooks = [];
  const deps = {
    db,
    requireAuth: (req, res, next) => (req.session.uid ? next() : res.status(401).json({ error: 'auth' })),
    createLimiter: (req, res, next) => next(),
    fail,
    ownsRef: (uid, type, id) => !!read.linkInfoFor(db, uid, [{ refType: type, refId: id }]).get(`${type}:${id}`),
    isPlacementArchived: (ref) => ref.refType === 'topic' && !!db.prepare(
      "SELECT 1 FROM topics t JOIN archive_state a ON a.ref_type='meeting' AND a.ref_id=t.meeting_id WHERE t.id=?").get(ref.refId),
    replay: replayFor(db),
    clientIdem,
    childOps: h.mkChildOps(),
    serializeRows: (uid, refs) => {
      const li = read.linkInfoFor(db, uid, refs);
      return new Map(refs.map((r) => [`${r.refType}:${r.refId}`, { id: r.refId, linkInfo: li.get(`${r.refType}:${r.refId}`) }]));
    },
    onItemCompletionChanged: (a) => hooks.push(a),
    now: () => new Date('2026-01-01T10:00:00Z'),
    ...over,
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { uid: req.get('x-user') === 'none' ? undefined : (req.get('x-user') || 'u1') }; next(); });
  app.use('/api', createLinksRouter(deps));
  app.use((e, req, res, _next) => { res.status(500).json({ error: 'Interner Fehler', code: 'INTERNAL' }); });
  return { app, db, hooks };
}
const post = (app, path, body, user) => {
  const r = request(app).post(path).send(body);
  return user ? r.set('x-user', user) : r;
};

test('401 ohne Anmeldung', async () => {
  const { app } = mkApp();
  const r = await post(app, '/api/items/topic/t1/placements', {}, 'none');
  assert.equal(r.status, 401);
});

test('Verlinken: 201, Body-Form, Token gespeichert, Quelle linkInfo aktualisiert', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  const r = await post(app, '/api/items/topic/t1/placements',
    { mode: 'linked', target: { type: 'meeting', meetingId: 'm2' }, clientToken: 'tok1' });
  assert.equal(r.status, 201);
  assert.equal(r.body.mode, 'linked');
  assert.equal(r.body.placement.refType, 'topic');
  assert.equal(r.body.placement.meetingId, 'm2');
  assert.equal(r.body.placement.data.linkInfo.linked, true);
  assert.equal(r.body.source.refId, 't1');
  assert.equal(r.body.source.linkInfo.placements.length, 2);
  assert.equal(h.count(db, "SELECT COUNT(*) c FROM client_create_tokens WHERE client_token='tok1'"), 1);
});

test('Idempotenz: gleicher Token -> 200 idempotent:true, kein Duplikat; anderer Typ -> 409', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  const body = { mode: 'copy', target: { type: 'meeting', meetingId: 'm2' }, clientToken: 'tok1' };
  assert.equal((await post(app, '/api/items/topic/t1/placements', body)).status, 201);
  const again = await post(app, '/api/items/topic/t1/placements', body);
  assert.equal(again.status, 200); assert.equal(again.body.idempotent, true);
  assert.equal(again.body.placement.refType, 'topic');
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM topics'), 2);
  const conflict = await post(app, '/api/items/topic/t1/placements', { ...body, target: { type: 'todos' } });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.code, 'CLIENT_TOKEN_CONFLICT');
});

test('Replay: Ziel inzwischen geloescht -> 410', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  const body = { mode: 'copy', target: { type: 'todos' }, clientToken: 'tk' };
  await post(app, '/api/items/topic/t1/placements', body);
  db.prepare('DELETE FROM todos').run();
  const r = await post(app, '/api/items/topic/t1/placements', body);
  assert.equal(r.status, 410); assert.equal(r.body.code, 'CLIENT_TOKEN_TARGET_GONE');
});

test('Replay vor Quell-Pruefung (Token-Replay auch wenn Quelle weg), Replay fremder Nutzer sieht nichts', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  const body = { mode: 'copy', target: { type: 'todos' }, clientToken: 'tk' };
  await post(app, '/api/items/topic/t1/placements', body);
  db.prepare("DELETE FROM topics WHERE id='t1'").run();
  assert.equal((await post(app, '/api/items/topic/t1/placements', body)).status, 200);
  const other = await post(app, '/api/items/topic/t1/placements', body, 'u2');
  assert.equal(other.status, 404);
});

test('Fehlerreihenfolge: Token(400) vor 404 vor 409 ARCHIVED vor 400 INVALID_INPUT vor TARGET_NOT_FOUND', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1'); h.topic(db, 'tx', 'mx');
  let r = await post(app, '/api/items/topic/nope/placements', { clientToken: 'bad token!' });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'INVALID_CLIENT_TOKEN');
  for (const p of ['/api/items/topic/nope/placements', '/api/items/topic/tx/placements',
    '/api/items/bogus/t1/placements', '/api/items/topic/' + 'x'.repeat(101) + '/placements']) {
    r = await post(app, p, { mode: 'linked', target: { type: 'todos' } });
    assert.equal(r.status, 404, p); assert.equal(r.body.code, 'NOT_FOUND');
  }
  h.archiveMeeting(db, 'm1');
  r = await post(app, '/api/items/topic/t1/placements', { mode: 'bogus' });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'ARCHIVED_READONLY');
  h.meeting(db, 'm3', 'u1', 3); h.topic(db, 't3', 'm3');
  r = await post(app, '/api/items/topic/t3/placements', { mode: 'bogus', target: { type: 'todos' } });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'INVALID_INPUT');
  r = await post(app, '/api/items/topic/t3/placements', { mode: 'copy', target: { type: 'meeting', meetingId: 'mx' } });
  assert.equal(r.status, 404); assert.equal(r.body.code, 'TARGET_NOT_FOUND');
});

test('INVALID_INPUT: Formfehler (kein Body, confirmPrivate String, target ohne meetingId)', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  for (const b of [undefined, {}, { mode: 'copy' }, { mode: 'copy', target: { type: 'meeting' } },
    { mode: 'copy', target: { type: 'todos' }, confirmPrivate: 'yes' },
    { mode: 'copy', target: { type: 'todos' }, confirmPrivate: null }, { mode: ['copy'], target: { type: 'todos' } }]) {
    const r = await request(app).post('/api/items/topic/t1/placements').send(b);
    assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(r.body.code, 'INVALID_INPUT');
  }
});

test('Fachfehler der Ops: SAME_LOCATION, ALREADY_PLACED, PRIVATE_CONFIRM_REQUIRED; nichts geschrieben, Token nicht verbraucht', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1', { priv: true });
  let r = await post(app, '/api/items/topic/t1/placements', { mode: 'copy', target: { type: 'meeting', meetingId: 'm1' }, clientToken: 'k' });
  assert.equal(r.body.code, 'SAME_LOCATION'); assert.equal(r.status, 400);
  r = await post(app, '/api/items/topic/t1/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'm2' }, clientToken: 'k' });
  assert.equal(r.body.code, 'PRIVATE_CONFIRM_REQUIRED'); assert.equal(r.status, 409);
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM client_create_tokens'), 0);
  r = await post(app, '/api/items/topic/t1/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'm2' }, confirmPrivate: true, clientToken: 'k' });
  assert.equal(r.status, 201);
  r = await post(app, '/api/items/topic/t1/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'm2' }, confirmPrivate: true });
  assert.equal(r.body.code, 'ALREADY_PLACED'); assert.equal(r.status, 409);
});

test('Hook onItemCompletionChanged: nur wenn Item durch linked von erledigt auf offen faellt', async () => {
  const { app, db, hooks } = mkApp();
  h.topic(db, 't1', 'm1', { done: true });
  await post(app, '/api/items/topic/t1/placements', { mode: 'copy', target: { type: 'todos' } });
  assert.equal(hooks.length, 0);
  h.topic(db, 't2', 'm1', { done: true });
  await post(app, '/api/items/topic/t2/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'm2' } });
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].done, false);
  assert.deepEqual(hooks[0].anchorRef, T('t2'));
  assert.ok(hooks[0].nowIso);
});

test('Hook-Fehler laesst die Aktion nicht scheitern', async () => {
  const { app, db } = mkApp({ onItemCompletionChanged: () => { throw new Error('x'); } });
  h.topic(db, 't2', 'm1', { done: true });
  const r = await post(app, '/api/items/topic/t2/placements', { mode: 'linked', target: { type: 'todos' } });
  assert.equal(r.status, 201);
});

test('Technischer Fehler -> 500 generisch ohne interne Details', async () => {
  const { app, db } = mkApp({ childOps: { retarget() {}, deleteAll() {}, copyForCopy() { throw new Error('SELECT secret FROM x'); } } });
  h.topic(db, 't1', 'm1');
  const r = await post(app, '/api/items/topic/t1/placements', { mode: 'copy', target: { type: 'todos' } });
  assert.equal(r.status, 500);
  assert.ok(!JSON.stringify(r.body).includes('secret'));
  assert.equal(h.count(db, 'SELECT COUNT(*) c FROM todos'), 0);
});

test('Ownership Ziel: fremdes Meeting wie fehlend (TARGET_NOT_FOUND)', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  const a = await post(app, '/api/items/topic/t1/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'mx' } });
  const b = await post(app, '/api/items/topic/t1/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'nope' } });
  assert.deepEqual(a.body, b.body);
});

// ---- unlink --------------------------------------------------------------

test('unlink: 200, placement + remaining.linkInfo; Wiederholung 409 NOT_LINKED', async () => {
  const { app, db } = mkApp();
  h.topic(db, 't1', 'm1');
  await post(app, '/api/items/topic/t1/placements', { mode: 'linked', target: { type: 'meeting', meetingId: 'm2' } });
  const t2 = db.prepare("SELECT id FROM topics WHERE meeting_id='m2'").get().id;
  const r = await post(app, `/api/items/topic/${t2}/unlink`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.placement.refId, t2); assert.equal(r.body.placement.meetingId, 'm2');
  assert.equal(r.body.placement.data.linkInfo.linked, false);
  assert.equal(r.body.remaining.refId, 't1');
  const again = await post(app, `/api/items/topic/${t2}/unlink`, {});
  assert.equal(again.status, 409); assert.equal(again.body.code, 'NOT_LINKED');
});

test('unlink: 404 fremd/fehlend, 409 ARCHIVED_READONLY, 401, Hook bei allDone-Wechsel', async () => {
  const { app, db, hooks } = mkApp();
  h.topic(db, 'tx', 'mx');
  assert.equal((await post(app, '/api/items/topic/tx/unlink', {})).status, 404);
  assert.equal((await post(app, '/api/items/topic/nope/unlink', {})).status, 404);
  assert.equal((await post(app, '/api/items/topic/tx/unlink', {}, 'none')).status, 401);
  h.item(db, 'i1', 'u1', 'topic', 'a1');
  h.topic(db, 'a1', 'm1', { item: 'i1', done: true }); h.topic(db, 'a2', 'm2', { item: 'i1' });
  h.archiveMeeting(db, 'm2');
  const arch = await post(app, '/api/items/topic/a2/unlink', {});
  assert.equal(arch.status, 409); assert.equal(arch.body.code, 'ARCHIVED_READONLY');
  h.meeting(db, 'm3', 'u1', 3);
  h.item(db, 'i2', 'u1', 'topic', 'b1');
  h.topic(db, 'b1', 'm1', { item: 'i2', done: true }); h.topic(db, 'b2', 'm3', { item: 'i2' });
  const r = await post(app, '/api/items/topic/b2/unlink', {});
  assert.equal(r.status, 200);
  assert.equal(hooks.length, 1); assert.equal(hooks[0].done, true);
});

test('createLinksRouter validiert Abhaengigkeiten', () => {
  assert.throws(() => createLinksRouter({}), TypeError);
});
