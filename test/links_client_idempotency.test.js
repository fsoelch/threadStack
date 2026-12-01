'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const Database = require('better-sqlite3');
const idem = require('../lib/client-idempotency');

function mkDb() {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1');");
  idem.runClientIdempotencyMigrations(db);
  return db;
}
function fakeRes() {
  const r = { code: null, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const fail = (res, status, code, msg, extra) => res.status(status).json({ error: msg, code, ...(extra || {}) });

test('createReplayHandler: ohne Token / unbekanntes Token -> false, keine Antwort', () => {
  const db = mkDb();
  const replay = idem.createReplayHandler({ db, fail });
  const res = fakeRes();
  assert.equal(replay(res, 'u1', null, 'topic', () => null, (r) => r), false);
  assert.equal(replay(res, 'u1', 'tok1', 'topic', () => null, (r) => r), false);
  assert.equal(res.code, null);
});

test('createReplayHandler: Treffer -> 200 idempotent:true mit toBody', () => {
  const db = mkDb();
  idem.recordClientToken(db, { userId: 'u1', token: 'tok1', refType: 'topic', refId: 'a', nowIso: 'x' });
  const replay = idem.createReplayHandler({ db, fail });
  const res = fakeRes();
  assert.equal(replay(res, 'u1', 'tok1', 'topic', (id) => ({ id }), (row) => ({ id: row.id })), true);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { id: 'a', idempotent: true });
});

test('createReplayHandler: anderer refType -> 409; Zeile weg -> 410', () => {
  const db = mkDb();
  idem.recordClientToken(db, { userId: 'u1', token: 'tok1', refType: 'topic', refId: 'a', nowIso: 'x' });
  const replay = idem.createReplayHandler({ db, fail });
  let res = fakeRes();
  assert.equal(replay(res, 'u1', 'tok1', 'todo', () => ({}), (r) => r), true);
  assert.equal(res.code, 409);
  assert.equal(res.body.code, 'CLIENT_TOKEN_CONFLICT');
  res = fakeRes();
  assert.equal(replay(res, 'u1', 'tok1', 'topic', () => undefined, (r) => r), true);
  assert.equal(res.code, 410);
  assert.equal(res.body.code, 'CLIENT_TOKEN_TARGET_GONE');
  assert.equal(res.body.refId, 'a');
});

test('createReplayHandler: Token eines anderen Nutzers ist nicht sichtbar', () => {
  const db = mkDb();
  idem.recordClientToken(db, { userId: 'u1', token: 'tok1', refType: 'topic', refId: 'a', nowIso: 'x' });
  const replay = idem.createReplayHandler({ db, fail });
  assert.equal(replay(fakeRes(), 'u2', 'tok1', 'topic', () => ({}), (r) => r), false);
});

test('createReplayHandler: fehlende Abhaengigkeiten werfen', () => {
  assert.throws(() => idem.createReplayHandler({}), TypeError);
  assert.throws(() => idem.createReplayHandler({ db: mkDb() }), TypeError);
});

test('Capabilities enthalten additiv linking und weiterhin die alten Felder', async () => {
  const app = express();
  app.use('/api/sync', idem.createSyncRouter({ requireAuth: (q, s, n) => n() }));
  const res = await request(app).get('/api/sync/capabilities');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.linking, { version: 1, modes: ['copy', 'linked'], scopes: ['here', 'everywhere'] });
  assert.equal(res.body.capturedAt, true);
  assert.deepEqual(res.body.idempotentCreate, { version: 1, refTypes: ['todo', 'topic'] });
});
