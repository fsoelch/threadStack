'use strict';
// Verlinkungskonzept, Paket B4 (KI): Item-Inhalte gehen je Anfrage nur einmal
// an den Provider (canonical-Filter), Briefing nutzt item_id (eine Batch-
// Query), applyCapture haengt theme_links an den Anker.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setupEnv, loadServer, cleanup, bootstrapStackFixture, REPO_ROOT } = require('./helpers');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const archiveLib = require('../lib/archive');

const OLD = '2020-01-01T00:00:00.000Z';

async function boot(t) {
  const dir = setupEnv();
  const { app, db } = loadServer(REPO_ROOT);
  t.after(() => cleanup(dir));
  runLinksSchemaMigrations(db);
  const fx = await bootstrapStackFixture(request, app, db);
  await fx.agent.put('/api/ai/settings').send({
    provider: 'mock', model: 'mock-1', api_key: 'mock-XXXX',
    features_enabled: { brief: true, cross_meeting: true, capture: true },
    confirm_threshold_cents: 10_000,
  });
  const mockProvider = require('../ai/providers/mock');
  const ai = require('../ai');
  const call = (fn, extra) => ai[fn]({
    db, userId: fx.admin.id, settings: ai.loadSettings(db, fx.admin.id), encryptionKey: null, itemLevel: true, ...extra,
  });
  return { app, db, mockProvider, call, ...fx };
}

function addMeeting(db, userId, id, title) {
  db.prepare('INSERT INTO meetings(id,user_id,title,created_at) VALUES (?,?,?,?)').run(id, userId, title, OLD);
}
function addTopic(db, { id, meetingId, title, itemId = null, done = 0, created = OLD }) {
  db.prepare('INSERT INTO topics(id,meeting_id,title,done,created_at,item_id) VALUES (?,?,?,?,?,?)')
    .run(id, meetingId, title, done, created, itemId);
}
function addItem(db, userId, id, anchorType, anchorId) {
  db.prepare('INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run(id, userId, anchorType, anchorId, OLD, OLD);
}
function count(haystack, needle) { return haystack.split(needle).length - 1; }

test('Briefing: verknuepfte Ablagen in anderen aktiven Meetings erscheinen, archivierte nicht', async (t) => {
  const { db, admin, call, meetingId, mockProvider } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Meeting-Zwei');
  addMeeting(db, admin.id, 'm3', 'Meeting-Drei');
  addItem(db, admin.id, 'i1', 'topic', 'ta');
  addTopic(db, { id: 'ta', meetingId, title: 'Verlinktes Thema', itemId: 'i1' });
  addTopic(db, { id: 'tb', meetingId: 'm2', title: 'Verlinktes Thema', itemId: 'i1' });
  addTopic(db, { id: 'tc', meetingId: 'm3', title: 'Verlinktes Thema', itemId: 'i1' });
  archiveLib.archive(db, admin.id, 'meeting', 'm3', new Date().toISOString());

  await call('briefMeeting', { meetingId });
  const prompt = mockProvider.getLastCall().user;
  assert.match(prompt, /Meeting-Zwei: Verlinktes Thema/);
  assert.doesNotMatch(prompt, /Meeting-Drei/);
});

test('Briefing: fremdes Nutzer-Meeting mit gleicher item_id leakt nicht', async (t) => {
  const { db, admin, call, meetingId, mockProvider } = await boot(t);
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES ('u-x','x','h','user',?)").run(OLD);
  addMeeting(db, 'u-x', 'mx', 'Fremd-Meeting');
  addItem(db, admin.id, 'i1', 'topic', 'ta');
  addTopic(db, { id: 'ta', meetingId, title: 'Thema', itemId: 'i1' });
  addTopic(db, { id: 'tx', meetingId: 'mx', title: 'Geheim', itemId: 'i1' });
  await call('briefMeeting', { meetingId });
  assert.doesNotMatch(mockProvider.getLastCall().user, /Fremd-Meeting|Geheim/);
});

test('Cross-Meeting: Item in drei Meetings geht nur einmal an den Provider, nicht gegen sich selbst', async (t) => {
  const { db, admin, call, meetingId, mockProvider } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addMeeting(db, admin.id, 'm3', 'Drei');
  // Item X in M1 (diese) + M2 + M3; Item Y nur in M2 + M3 (Anker M3); Z einzeln in M2
  addItem(db, admin.id, 'ix', 'topic', 'x1');
  addTopic(db, { id: 'x1', meetingId, title: 'ITEM-X-TITEL', itemId: 'ix' });
  addTopic(db, { id: 'x2', meetingId: 'm2', title: 'ITEM-X-TITEL', itemId: 'ix' });
  addTopic(db, { id: 'x3', meetingId: 'm3', title: 'ITEM-X-TITEL', itemId: 'ix' });
  addItem(db, admin.id, 'iy', 'topic', 'y3');
  addTopic(db, { id: 'y2', meetingId: 'm2', title: 'ITEM-Y-TITEL', itemId: 'iy' });
  addTopic(db, { id: 'y3', meetingId: 'm3', title: 'ITEM-Y-TITEL', itemId: 'iy' });
  addTopic(db, { id: 'z2', meetingId: 'm2', title: 'ITEM-Z-TITEL' });

  await call('crossMeetingInsight', { meetingId });
  const prompt = mockProvider.getLastCall().user;
  // X: einmal als "diese" Liste, nie als "andere"
  assert.equal(count(prompt, 'ITEM-X-TITEL'), 1);
  assert.equal(count(prompt, 'ITEM-Y-TITEL'), 1);
  assert.equal(count(prompt, 'ITEM-Z-TITEL'), 1);
});

test('Cross-Meeting: Item gilt als offen, solange irgendeine aktive Ablage offen ist', async (t) => {
  const { db, admin, call, meetingId, mockProvider } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addMeeting(db, admin.id, 'm3', 'Drei');
  addItem(db, admin.id, 'iy', 'topic', 'y2');
  addTopic(db, { id: 'y2', meetingId: 'm2', title: 'OFFEN-VIA-ANDERE', itemId: 'iy', done: 1 });
  addTopic(db, { id: 'y3', meetingId: 'm3', title: 'OFFEN-VIA-ANDERE', itemId: 'iy', done: 0 });
  addItem(db, admin.id, 'iz', 'topic', 'z2');
  addTopic(db, { id: 'z2', meetingId: 'm2', title: 'ALLES-ERLEDIGT', itemId: 'iz', done: 1 });
  addTopic(db, { id: 'z3', meetingId: 'm3', title: 'ALLES-ERLEDIGT', itemId: 'iz', done: 1 });
  await call('crossMeetingInsight', { meetingId });
  const prompt = mockProvider.getLastCall().user;
  assert.equal(count(prompt, 'OFFEN-VIA-ANDERE'), 1);
  assert.equal(count(prompt, 'ALLES-ERLEDIGT'), 0);
});

test('Drift: verknuepftes Item wird genau einmal gemeldet (kanonische Ablage)', async (t) => {
  const { db, admin } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addItem(db, admin.id, 'i1', 'topic', 'd1');
  addTopic(db, { id: 'd1', meetingId: 'm2', title: 'Alt', itemId: 'i1' });
  addMeeting(db, admin.id, 'm3', 'Drei');
  addTopic(db, { id: 'd2', meetingId: 'm3', title: 'Alt', itemId: 'i1' });
  const ai = require('../ai');
  const drifted = ai.driftDetection(db, admin.id, 21, { itemLevel: true }).filter(d => d.title === 'Alt');
  assert.equal(drifted.length, 1);
  assert.equal(drifted[0].topic_id, 'd1');
});

test('Drift: Item mit erledigter Anker-Ablage aber offener anderer Ablage bleibt sichtbar', async (t) => {
  const { db, admin } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addMeeting(db, admin.id, 'm3', 'Drei');
  addItem(db, admin.id, 'i1', 'topic', 'd1');
  addTopic(db, { id: 'd1', meetingId: 'm2', title: 'Alt2', itemId: 'i1', done: 1 });
  addTopic(db, { id: 'd2', meetingId: 'm3', title: 'Alt2', itemId: 'i1', done: 0 });
  const ai = require('../ai');
  assert.equal(ai.driftDetection(db, admin.id, 21, { itemLevel: true }).filter(d => d.title === 'Alt2').length, 1);
});

test('Wochen-Digest-Statistik: neu angelegtes verknuepftes Item zaehlt einmal', async (t) => {
  const { db, admin, agent, call, mockProvider } = await boot(t);
  await agent.put('/api/ai/settings').send({
    provider: 'mock', model: 'mock-1', api_key: 'mock-XXXX',
    features_enabled: { digest: true }, confirm_threshold_cents: 10_000,
  });
  const fresh = new Date().toISOString();
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addMeeting(db, admin.id, 'm3', 'Drei');
  addItem(db, admin.id, 'i1', 'topic', 'w1');
  addTopic(db, { id: 'w1', meetingId: 'm2', title: 'DIGEST-ITEM', itemId: 'i1', created: fresh });
  addTopic(db, { id: 'w2', meetingId: 'm3', title: 'DIGEST-ITEM', itemId: 'i1', created: fresh });
  await call('weeklyDigest', { force: true });
  assert.equal(count(mockProvider.getLastCall().user || '', 'DIGEST-ITEM'), 1);
});

test('applyCapture: theme_link auf eine Nicht-Anker-Ablage landet am Anker', async (t) => {
  const { db, admin, meetingId } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addItem(db, admin.id, 'i1', 'topic', 'a1');
  addTopic(db, { id: 'a1', meetingId: 'm2', title: 'Item', itemId: 'i1' });
  addTopic(db, { id: 'a2', meetingId, title: 'Item', itemId: 'i1' });
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th1',?,?,?)").run(admin.id, 'T', OLD);
  const ai = require('../ai');
  const created = ai.applyCapture(db, admin.id, meetingId, {
    theme_links: [{ theme_id: 'th1', ref_type: 'topic', ref_id: 'a2' }],
  }, { itemLevel: true });
  assert.equal(created.theme_links.length, 1);
  const rows = db.prepare('SELECT ref_type, ref_id FROM theme_links').all();
  assert.deepEqual(rows.map(r => `${r.ref_type}:${r.ref_id}`), ['topic:a1']);
});

test('applyCapture: eigenstaendiges Thema und fremdes Ziel (IDOR) unveraendert', async (t) => {
  const { db, admin, meetingId, topicId } = await boot(t);
  db.prepare("INSERT INTO users(id,username,password_hash,role,created_at) VALUES ('u-x','x','h','user',?)").run(OLD);
  addMeeting(db, 'u-x', 'mx', 'Fremd');
  addTopic(db, { id: 'tx', meetingId: 'mx', title: 'Fremd' });
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th1',?,?,?)").run(admin.id, 'T', OLD);
  const ai = require('../ai');
  const created = ai.applyCapture(db, admin.id, meetingId, {
    theme_links: [
      { theme_id: 'th1', ref_type: 'topic', ref_id: topicId },
      { theme_id: 'th1', ref_type: 'topic', ref_id: 'tx' },
    ],
  });
  assert.equal(created.theme_links.length, 1);
  assert.equal(db.prepare('SELECT ref_id FROM theme_links').get().ref_id, topicId);
});

test('itemLevel=false (Default): Altverhalten - group_id-Briefing, keine Anker-Umleitung, keine Dedupe', async (t) => {
  const { db, admin, call, meetingId, mockProvider } = await boot(t);
  addMeeting(db, admin.id, 'm2', 'Zwei');
  addItem(db, admin.id, 'i1', 'topic', 'a1');
  addTopic(db, { id: 'a1', meetingId: 'm2', title: 'Item', itemId: 'i1' });
  addTopic(db, { id: 'a2', meetingId, title: 'Item', itemId: 'i1' });
  await call('briefMeeting', { meetingId, itemLevel: false });
  assert.doesNotMatch(mockProvider.getLastCall().user, /Zwei: Item/); // item_id wird ohne itemLevel nicht gelesen
  db.prepare("INSERT INTO themes(id,user_id,title,created_at) VALUES ('th1',?,?,?)").run(admin.id, 'T', OLD);
  const ai = require('../ai');
  ai.applyCapture(db, admin.id, meetingId, { theme_links: [{ theme_id: 'th1', ref_type: 'topic', ref_id: 'a2' }] });
  assert.equal(db.prepare('SELECT ref_id FROM theme_links').get().ref_id, 'a2');
  assert.equal(ai.driftDetection(db, admin.id, 21).filter(d => d.title === 'Item').length, 2);
});
