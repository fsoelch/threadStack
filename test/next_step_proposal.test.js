'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const express = require('express');
const { setupEnv, loadServer, login, ensureTestAdmin, cleanup, REPO_ROOT } = require('./helpers');
const { createSummaryScheduler } = require('../lib/summaries/scheduler');
const { createSummaryRouter } = require('../lib/summaries/routes');
const queries = require('../lib/summaries/queries');
const service = require('../lib/summaries/service');

async function fixture(t) {
  const dir = setupEnv();
  const { app, db } = loadServer(REPO_ROOT);
  t.after(() => cleanup(dir));
  const admin = ensureTestAdmin(db);
  const agent = await login(request, app, admin.username, admin.password);
  const todo = await agent.post('/api/todos').send({ title: 'Testvorhaben' });
  const id = todo.body.id;
  await agent.post(`/api/progress/todo/${id}/entries`).send({ body: 'Vorbereitung abgeschlossen', source: 'manual' });
  const settings = { provider: 'mock', model: 'mock', api_key_encrypted: 'mock', globally_disabled: false,
    features_enabled: { next_step_proposal: true }, max_monthly_cost_cents: 0, confirm_threshold_cents: 0 };
  return { db, agent, userId: admin.id, id, settings };
}

function makeScheduler(db, settings, proposeNextStep) {
  const ai = { loadSettings: () => settings, assertActive: (s, feature) => {
    if (!s.features_enabled[feature]) { const error = new Error('disabled'); error.httpStatus = 409; throw error; }
  }, proposeNextStep };
  return createSummaryScheduler({ db, ai, encryptionKey: Buffer.alloc(32) });
}

function makeApp(db, userId, settings, scheduler) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { uid: userId }; next(); });
  app.use('/api', createSummaryRouter({ db, requireAuth: (req, res, next) => next(),
    ownsRef: (uid, type, id) => !!db.prepare('SELECT 1 FROM todos WHERE id=? AND user_id=?').get(id, uid),
    isRefReadOnly: () => false, scheduler, aiSettingsLoader: () => settings }));
  return app;
}

test('Ein Zwischenstand genügt; Vorschlag bleibt getrennt vom nächsten Schritt und kann übernommen werden', async t => {
  const { db, agent, userId, id, settings } = await fixture(t);
  await agent.put(`/api/progress/todo/${id}/next-step`).send({ nextStep: 'Alter Schritt' });
  const scheduler = makeScheduler(db, settings, async () => ({ proposal: 'Ergebnisse prüfen' }));
  t.after(() => scheduler.stop());
  assert.equal(scheduler.enqueue({ userId, kind: 'next_step', refType: 'todo', refId: id, reason: 'created' }), true);
  await scheduler.drain();
  const app = makeApp(db, userId, settings, scheduler);
  const summary = await request(app).get(`/api/summaries?refs=todo:${id}`);
  const proposal = summary.body.summaries[`todo:${id}`].next_step;
  assert.equal(proposal.status, 'ready');
  assert.equal(proposal.text, 'Ergebnisse prüfen');
  const before = await agent.get(`/api/progress/todo/${id}`);
  assert.equal(before.body.nextStep, 'Alter Schritt');
  const changed = await request(app).post(`/api/summaries/next_step/todo/${id}/accept`).send({ sourceVersion: proposal.sourceVersion, proposalId: proposal.proposalId, expectedNextStep: 'Veraltet' });
  assert.equal(changed.status, 409);
  const accept = await request(app).post(`/api/summaries/next_step/todo/${id}/accept`).send({ sourceVersion: proposal.sourceVersion, proposalId: proposal.proposalId, expectedNextStep: 'Alter Schritt' });
  assert.equal(accept.status, 200);
  assert.equal((await agent.get(`/api/progress/todo/${id}`)).body.nextStep, 'Ergebnisse prüfen');
});

test('Veraltetes Modellresultat wird nicht gespeichert', async t => {
  const { db, userId, id, settings } = await fixture(t);
  const scheduler = makeScheduler(db, settings, async () => {
    db.prepare('UPDATE progress_entries SET body_text=? WHERE user_id=? AND ref_id=?').run('Änderung während Anfrage', userId, id);
    return { proposal: 'Veralteter Vorschlag' };
  });
  t.after(() => scheduler.stop());
  scheduler.enqueue({ userId, kind: 'next_step', refType: 'todo', refId: id, reason: 'created' });
  await scheduler.drain();
  assert.equal(queries.loadArtifacts(db, userId, [{ refType: 'todo', refId: id }]).has(`next_step:todo:${id}`), false);
});

test('Überholte Speicherung ersetzt keinen zwischenzeitlich erzeugten Vorschlag', async t => {
  const { db, userId, id } = await fixture(t);
  const snapshot = queries.proposalSnapshot(db, userId, 'todo', id);
  const expectedId = queries.proposalRevision(db, userId, 'todo', id);
  queries.saveProposal(db, userId, 'todo', id, 'Neuer Vorschlag', snapshot.version, 'mock');
  assert.equal(queries.saveProposal(db, userId, 'todo', id, 'Veralteter Vorschlag', snapshot.version, 'mock', expectedId), false);
  assert.equal(queries.loadArtifacts(db, userId, [{ refType: 'todo', refId: id }]).get(`next_step:todo:${id}`).summary, 'Neuer Vorschlag');
});

test('Veraltete Aktionen können eine neue Generation mit gleicher Quellversion nicht ändern', async t => {
  const { db, userId, id, settings } = await fixture(t);
  const snapshot = queries.proposalSnapshot(db, userId, 'todo', id);
  queries.saveProposal(db, userId, 'todo', id, 'Vorschlag A', snapshot.version, 'mock');
  const proposalId = queries.loadArtifacts(db, userId, [{ refType: 'todo', refId: id }]).get(`next_step:todo:${id}`).id;
  queries.saveProposal(db, userId, 'todo', id, 'Vorschlag B', snapshot.version, 'mock');
  const scheduler = makeScheduler(db, settings, async () => ({ proposal: 'unused' }));
  t.after(() => scheduler.stop());
  const app = makeApp(db, userId, settings, scheduler);
  for (const action of ['accept', 'dismiss']) {
    const response = await request(app).post(`/api/summaries/next_step/todo/${id}/${action}`)
      .send({ sourceVersion: snapshot.version, proposalId, expectedNextStep: '' });
    assert.equal(response.status, 409);
  }
  assert.equal(queries.loadArtifacts(db, userId, [{ refType: 'todo', refId: id }]).get(`next_step:todo:${id}`).summary, 'Vorschlag B');
});

test('Verwerfen entfernt nur den Vorschlag, nicht den nächsten Schritt', async t => {
  const { db, agent, userId, id, settings } = await fixture(t);
  await agent.put(`/api/progress/todo/${id}/next-step`).send({ nextStep: 'Bestehender Schritt' });
  const snapshot = queries.proposalSnapshot(db, userId, 'todo', id);
  queries.saveProposal(db, userId, 'todo', id, 'Vorschlag', snapshot.version, 'mock');
  const scheduler = makeScheduler(db, settings, async () => ({ proposal: 'Vorschlag' }));
  t.after(() => scheduler.stop());
  const app = makeApp(db, userId, settings, scheduler);
  const proposalId = queries.loadArtifacts(db, userId, [{ refType: 'todo', refId: id }]).get(`next_step:todo:${id}`).id;
  const result = await request(app).post(`/api/summaries/next_step/todo/${id}/dismiss`).send({ sourceVersion: snapshot.version, proposalId });
  assert.equal(result.status, 200);
  assert.equal((await agent.get(`/api/progress/todo/${id}`)).body.nextStep, 'Bestehender Schritt');
  assert.equal(queries.loadArtifacts(db, userId, [{ refType: 'todo', refId: id }]).size, 0);
});

test('KI-Funktion berücksichtigt Feature-Schalter und bereinigt die Ausgabe', async t => {
  const { db, userId, settings } = await fixture(t);
  const ai = require('../ai');
  const mock = require('../ai/providers/mock');
  mock.setMockResponse('next_step_proposal', '<b>Ergebnisse</b> prüfen');
  const input = { db, userId, settings, encryptionKey: 'unused', title: 'Planung', description: '', entries: [{ text: 'Vorbereitet' }], confirmed: false };
  const result = await ai.proposeNextStep(input);
  assert.equal(result.proposal, 'Ergebnisse prüfen');
  assert.equal(mock.getLastCall().feature, 'next_step_proposal');
  assert.equal(mock.getLastCall().maxTokens, 150);
  await assert.rejects(() => ai.proposeNextStep({ ...input, settings: { ...settings, features_enabled: {} } }), error => error.httpStatus === 409);
});

test('Nur neu angelegte Zwischenstände starten die Vorschlagserzeugung', () => {
  const calls = [];
  service.configure({ scheduler: { enqueue: (input) => { calls.push(input.kind); return true; } } });
  try {
    service.onProgressEntriesChanged({ userId: 'u', refType: 'todo', refId: 't', reason: 'created' });
    service.onProgressEntriesChanged({ userId: 'u', refType: 'todo', refId: 't', reason: 'updated' });
    assert.deepEqual(calls, ['progress', 'next_step', 'progress']);
  } finally { service._resetSchedulerForTests(); }
});
