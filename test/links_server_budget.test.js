'use strict';
// Paket B5: Query-Budget des Momentum-Syncs beim Wiederherstellen eines Meetings.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const H = require('./helpers');

let dir; let app; let db;

before(() => {
  dir = H.setupEnv();
  ({ app, db } = H.loadServer(H.REPO_ROOT));
  H.ensureTestAdmin(db);
});
after(() => H.cleanup(dir));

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

async function seed(name, n) {
  const bcrypt = require('bcryptjs');
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES (?,?,?, 'user', 't')")
    .run(`u-${name}`, name, bcrypt.hashSync('abcdefgh1', 4));
  const ag = await H.login(request, app, name, 'abcdefgh1');
  const m = (await ag.post('/api/meetings').send({ title: 'RM', color: '#6366f1' })).body.id;
  for (let i = 0; i < n; i++) {
    const t = (await ag.post(`/api/meetings/${m}/topics`).send({ title: `Rest ${i}` })).body;
    await ag.post(`/api/items/topic/${t.id}/placements`).send({ mode: 'linked', target: { type: 'todos' } });
  }
  const arch = await ag.post(`/api/archive/meeting/${m}`).send({ acknowledgeStackConflict: true });
  assert.equal(arch.status, 200);
  return { ag, m };
}

test('Wiederherstellen: Momentum-Sync-Anteil konstant (N=2 vs N=40 verknuepfte Items)', async () => {
  const small = await seed('rbs', 2);
  const big = await seed('rbb', 40);
  // Wiederherstellen hat kein Re-Anchoring; ohne allDone-Aenderung entstehen keine Schreibzugriffe,
  // gemessen wird also der Lese-/Abgleichanteil des Syncs.
  const cs = await countQueries(() => small.ag.delete(`/api/archive/meeting/${small.m}`));
  const cb = await countQueries(() => big.ag.delete(`/api/archive/meeting/${big.m}`));
  assert.equal(cs.r.status, 200);
  assert.equal(cb.r.status, 200);
  assert.equal(cb.n, cs.n, `Queries N=40: ${cb.n}, N=2: ${cs.n}`);
});
