'use strict';
// Security-Nachbesserung Web: N1 (Verschieben-Dialog Privat-Bestaetigung), N2 (Aufwach-
// Benachrichtigung zeigt nie den Titel privater Items). Harness wie links_web_wiring.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { JSDOM, VirtualConsole } = require('jsdom');
const H = require('./helpers');
const TL = require('../public/links.js');

const ROOT = path.resolve(__dirname, '..');
const INDEX_RAW = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const LINKS_SRC = fs.readFileSync(path.join(ROOT, 'public', 'links.js'), 'utf8');
const INDEX_HTML = INDEX_RAW
  .replace('<script defer src="/assets/links.js"></script>', () => `<script>${LINKS_SRC}</script>`)
  .replace('<script defer src="/assets/app.js"></script>', () => `<script>${APP_SRC}</script>`);

let dir; let app; let db; let agent; let admin;
before(async () => {
  dir = H.setupEnv();
  ({ app, db } = H.loadServer(H.REPO_ROOT));
  admin = H.ensureTestAdmin(db);
  agent = await H.login(request, app, admin.username, admin.password);
});
after(() => H.cleanup(dir));

function makeFetch(ag) {
  return (url, opts = {}) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, '');
    const m = (opts.method || 'GET').toLowerCase();
    let req = ag[m](p);
    if (opts.body && typeof opts.body === 'string') req = req.set('Content-Type', 'application/json').send(opts.body);
    return req.then((res) => ({
      status: res.status, ok: res.status >= 200 && res.status < 300,
      statusText: String(res.status),
      json: async () => res.body, text: async () => res.text,
    }));
  };
}
async function loadApp() {
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', (e) => errors.push(e));
  const dom = new JSDOM(INDEX_HTML, { url: 'http://localhost/', runScripts: 'dangerously', virtualConsole: vc });
  const { window } = dom;
  window.fetch = makeFetch(agent);
  if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
  await window.eval(`(async () => { currentUser = await api('GET', '/me'); await bootstrapAfterLogin(); })()`);
  return { window, document: window.document, errors };
}
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await tick(15); }
  return false;
}
let seq = 0;
async function meeting(title) {
  return (await agent.post('/api/meetings').send({ title: title + (++seq), color: '#6366f1' })).body;
}

test('N2 links.js: wakeNotificationBody zeigt bei privat nie den Titel, Text je Typ', () => {
  assert.equal(TL.wakeNotificationBody({ isPrivate: true, title: 'GEHEIM' }, 'topic', 'Thema'), 'Ein privates Thema ist aufgewacht');
  assert.equal(TL.wakeNotificationBody({ isPrivate: true, title: 'GEHEIM' }, 'todo', 'Todo'), 'Ein privates Todo ist aufgewacht');
  assert.equal(TL.wakeNotificationBody({ isPrivate: false, title: 'Offen' }, 'topic', 'Thema'), 'Thema: Offen');
  assert.equal(TL.wakeNotificationBody({ title: 'Offen' }, 'todo', 'Todo'), 'Todo: Offen');
  assert.equal(TL.wakeNotificationBody(null, 'todo', 'Todo'), 'Todo: ');
  assert.equal(TL.TEXTS.privateWakeTopic, 'Ein privates Thema ist aufgewacht');
});

test('N2 Web: checkSnoozeWakeups feuert fuer privates Thema/Todo ohne Titel', async () => {
  const m = await meeting('N2');
  const past = '2020-01-01T10:00';
  const t = (await agent.post(`/api/meetings/${m.id}/topics`).send({ title: 'TOPIC-GEHEIM', isPrivate: true, snoozedUntil: past })).body;
  const td = (await agent.post('/api/todos').send({ title: 'TODO-GEHEIM', isPrivate: true, snoozedUntil: past })).body;
  const pub = (await agent.post('/api/todos').send({ title: 'TODO-OFFEN', snoozedUntil: past })).body;
  assert.ok(t.id && td.id && pub.id);
  const { window } = await loadApp();
  const bodies = [];
  window.Notification = function Notification(title, opts) { bodies.push(opts.body); };
  window.Notification.permission = 'granted';
  window.eval('checkSnoozeWakeups()');
  const all = bodies.join('|');
  assert.ok(!all.includes('GEHEIM'), `Titel geleakt: ${all}`);
  assert.ok(bodies.includes('Ein privates Thema ist aufgewacht'));
  assert.ok(bodies.includes('Ein privates Todo ist aufgewacht'));
  assert.ok(bodies.includes('Todo: TODO-OFFEN'));
});

test('N1 Web: Verschieben privates ToDo -> Meeting zeigt Hinweis, Button erst nach Bestaetigung, sendet confirmPrivate', async () => {
  const m = await meeting('N1');
  const td = (await agent.post('/api/todos').send({ title: 'Privat-Todo', isPrivate: true })).body;
  const { window, document, errors } = await loadApp();
  window.openMoveModalForTodo(td.id);
  const box = document.getElementById('move-private-box');
  const btn = document.getElementById('move-save-btn');
  assert.ok(box && box.style.display !== 'none', 'Hinweis sichtbar');
  assert.ok(document.getElementById('move-private-text').textContent.includes('ist privat'));
  assert.equal(btn.disabled, true, 'ohne Bestaetigung gesperrt');

  // Ohne Haken: Klick auf Speichern sendet nichts
  const calls = [];
  const origFetch = window.fetch;
  window.fetch = (url, o) => { calls.push([url, o && o.body]); return origFetch(url, o); };
  await window.saveMoveModal();
  assert.equal(calls.filter((c) => /\/move$/.test(c[0])).length, 0, 'kein Request ohne Bestaetigung');

  const cb = document.getElementById('move-private-confirm');
  cb.checked = true; cb.dispatchEvent(new window.Event('change'));
  assert.equal(btn.disabled, false);
  await window.saveMoveModal();
  assert.ok(await waitFor(() => calls.some((c) => /\/move$/.test(c[0]))));
  const mv = calls.find((c) => /\/move$/.test(c[0]));
  assert.equal(JSON.parse(mv[1]).confirmPrivate, true);
  assert.ok(await waitFor(() => db.prepare('SELECT COUNT(*) c FROM topics WHERE meeting_id=? AND title=?').get(m.id, 'Privat-Todo').c === 1 ||
    db.prepare('SELECT COUNT(*) c FROM topics WHERE title=?').get('Privat-Todo').c === 1));
  assert.deepEqual(errors, []);
});

test('N1 Web: nicht-privates ToDo -> kein Hinweis, Button aktiv; Thema-Dialog ohne Hinweis', async () => {
  const m = await meeting('N1b');
  const td = (await agent.post('/api/todos').send({ title: 'Offen-Todo' })).body;
  const t = (await agent.post(`/api/meetings/${m.id}/topics`).send({ title: 'T', isPrivate: true })).body;
  const { window, document } = await loadApp();
  window.openMoveModalForTodo(td.id);
  assert.equal(document.getElementById('move-private-box').style.display, 'none');
  assert.equal(document.getElementById('move-save-btn').disabled, false);
  window.openMoveModalForTopic(m.id, t.id);
  assert.equal(document.getElementById('move-private-box').style.display, 'none');
  assert.equal(document.getElementById('move-save-btn').disabled, false);
});

test('N1 Web: Server-409 PRIVATE_CONFIRM_REQUIRED (veralteter Stand) zeigt Hinweis erneut', async () => {
  await meeting('N1c');
  const td = (await agent.post('/api/todos').send({ title: 'Stale-Todo' })).body;
  const { window, document } = await loadApp();
  window.openMoveModalForTodo(td.id);
  assert.equal(document.getElementById('move-private-box').style.display, 'none');
  // Server-Stand aendert sich nach dem Laden: Todo wird privat
  db.prepare('UPDATE todos SET is_private=1 WHERE id=?').run(td.id);
  await window.saveMoveModal();
  assert.ok(await waitFor(() => document.getElementById('move-private-box').style.display !== 'none'));
  assert.equal(document.getElementById('move-private-confirm').checked, false);
  assert.equal(document.getElementById('move-save-btn').disabled, true);
  assert.ok(document.getElementById('move-error').textContent.includes('privat'));
});
