'use strict';
// Paket W2: Web-Integration des Verlinkungskonzepts (index.html + public/app.js
// + public/links.js). index.html laeuft in jsdom, fetch() geht per supertest
// GEGEN DEN ECHTEN server.js (echte DB, Session, Verlinkungs-Routen) - keine
// erfundenen Mocks fuer den API-Vertrag.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { JSDOM, VirtualConsole } = require('jsdom');
const H = require('./helpers');

const ROOT = path.resolve(__dirname, '..');
const INDEX_RAW = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const ADDIN_RAW = fs.readFileSync(path.join(ROOT, 'addin.html'), 'utf8');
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

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await tick(15); }
  return false;
}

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
  // Der automatische Bootstrap laeuft beim Parsen, bevor fetch gemockt ist -> hier wiederholen.
  await window.eval(`(async () => { currentUser = await api('GET', '/me'); await bootstrapAfterLogin(); })()`);
  return { window, document: window.document, errors };
}

let seq = 0;
async function meeting(title) {
  return (await agent.post('/api/meetings').send({ title: title + (++seq), color: '#6366f1' })).body;
}
async function topic(mid, title, extra = {}) {
  return (await agent.post(`/api/meetings/${mid}/topics`).send({ title, ...extra })).body;
}
async function linkTopic(src, target, mode = 'linked') {
  const r = await agent.post(`/api/items/topic/${src}/placements`).send({ mode, target });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
async function topicsOf(mid) { return (await agent.get('/api/meetings')).body.find((m) => m.id === mid).topics; }
const confirmBtns = (doc) => Array.from(doc.querySelectorAll('#confirm-dialog .confirm-actions button')).filter((b) => b.style.display !== 'none');
const clickBtn = (doc, label) => {
  const b = confirmBtns(doc).find((x) => x.textContent === label);
  assert.ok(b, `Button "${label}" fehlt, vorhanden: ${confirmBtns(doc).map((x) => x.textContent)}`);
  b.click();
};

test('Statische Checks: Skripteinbindung, entfernte Altbegriffe, addin ohne isTodo', () => {
  assert.ok(INDEX_RAW.includes('<script defer src="/assets/links.js"></script>'));
  assert.ok(INDEX_RAW.indexOf('/assets/links.js') < INDEX_RAW.indexOf('/assets/app.js'));
  assert.ok(!/Als Todo markieren|Aus Todos entfernen|In weiterem Meeting teilen|Thema teilen/.test(INDEX_RAW + APP_SRC));
  assert.ok(!/isTodo|groupId/.test(ADDIN_RAW));
  assert.ok(!/\bt\.isTodo\b|\.groupId\b|buildGroupMap|renderMeetingTopicTodo|toggleTopicTodo/.test(APP_SRC));
  assert.ok(!/Persönliche Todos/.test(APP_SRC));
  assert.ok(/Items verlinken/.test(INDEX_RAW));
  // H2: keine Wortlaute im #share-modal-Markup (kommen aus links.js TEXTS)
  const modal = INDEX_RAW.slice(INDEX_RAW.indexOf('id="share-modal"'), INDEX_RAW.indexOf('<!-- ── Move Modal'));
  assert.ok(!/Als Kopie anlegen|Verknüpft anzeigen|Wohin\?|trotzdem dort anzeigen/.test(modal));
  assert.ok(!/ShareModal|LinkModal\('/.test(INDEX_RAW.replace(/rt-link-modal|closeLinkModal|openLinkModal\(this\)/g, '')));
  assert.ok(!/LINK_STUB|makeProgressClientToken|newLinkClientToken/.test(APP_SRC));
  // kein innerHTML mit Link-Daten im neuen Block
  const block = APP_SRC.slice(APP_SRC.indexOf('function renderLinkedPlacesInto'), APP_SRC.indexOf('function hydrateLinkedPlaces'));
  assert.ok(!/innerHTML/.test(block));
});

test('"Auch in"-Zeile: Chips als <button>, Status als Text, Navigation + Highlight + aria-live', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Verlinktes Thema');
  const linked = await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  // in B als erledigt markieren -> Chip-Status "erledigt"
  await agent.put(`/api/meetings/${b.id}/topics/${linked.placement.refId}`).send({ done: true, scope: 'here' });
  const { window, document, errors } = await loadApp();
  window.selectMeeting(a.id);
  const chip = document.querySelector('.linked-places button.topic-group-chip');
  assert.ok(chip, 'Chip fehlt');
  assert.equal(chip.tagName, 'BUTTON');
  assert.equal(chip.getAttribute('aria-label'), `Auch in ${b.title}, erledigt. Öffnen`);
  assert.ok(chip.textContent.includes('erledigt'));
  assert.ok(document.querySelector('.only-here-done-badge') === null, 'aktuelle Karte ist offen');
  chip.click();
  assert.equal(window.eval('selectedId'), b.id);
  assert.equal(document.getElementById('link-live').textContent, `Thema geöffnet in „${b.title}“`);
  const card = document.querySelector(`.topic-card[data-tid="${linked.placement.refId}"]`);
  assert.ok(card.classList.contains('link-highlight'));
  assert.ok(card.querySelector('.only-here-done-badge'), 'Nur-hier-erledigt-Badge in B');
  assert.deepEqual(errors, []);
});

test('Viele Stellen: nur 3 Chips + "+N weitere" (aria-expanded)', async () => {
  const src = await meeting('Quelle');
  const t = await topic(src.id, 'Mehrfach');
  for (let i = 0; i < 4; i++) {
    const m = await meeting('Z');
    await linkTopic(t.id, { type: 'meeting', meetingId: m.id });
  }
  const { window, document } = await loadApp();
  window.selectMeeting(src.id);
  const host = document.querySelector('.linked-places');
  assert.equal(host.querySelectorAll('button.topic-group-chip:not(.linked-places-more)').length, 3);
  const more = host.querySelector('.linked-places-more');
  assert.equal(more.textContent, '+1 weitere');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  more.click();
  const host2 = document.querySelector('.linked-places');
  assert.equal(host2.querySelectorAll('button.topic-group-chip:not(.linked-places-more)').length, 4);
  assert.equal(host2.querySelector('.linked-places-more').getAttribute('aria-expanded'), 'true');
});

test('Chip-Namen mit HTML werden nur als Text gerendert (kein Markup)', async () => {
  const a = await meeting('A'); const evil = await meeting('<img src=x onerror=alert(1)>');
  const t = await topic(a.id, 'Xss');
  await linkTopic(t.id, { type: 'meeting', meetingId: evil.id });
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  const chip = document.querySelector('.linked-places button.topic-group-chip');
  assert.ok(chip.textContent.includes('<img'));
  assert.equal(chip.querySelector('img'), null);
});

test('Archiv-Chip oeffnet die Archivansicht (K7), keine Aktionen im Archiv-Menue', async () => {
  const a = await meeting('A'); const arch = await meeting('Arch');
  const t = await topic(a.id, 'MitArchiv');
  await linkTopic(t.id, { type: 'meeting', meetingId: arch.id });
  assert.equal((await agent.post(`/api/archive/meeting/${arch.id}`).send({})).status < 300, true);
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  const chip = document.querySelector('.linked-places button.topic-group-chip');
  assert.ok(/Archiv/.test(chip.textContent));
  assert.equal(chip.getAttribute('aria-label'), `Auch in ${arch.title}, Archiv. Öffnen`);
  chip.click();
  assert.equal(window.eval('selectedId'), '__archive_detail__');
});

test('Verlinken-Dialog: Zielliste mit deaktivierten Zeilen + Text, Button erst nach Ziel+Art, Anlage per API', async () => {
  const a = await meeting('A'); const b = await meeting('B'); const c = await meeting('C');
  const t = await topic(a.id, 'Zu verlinken');
  await linkTopic(t.id, { type: 'meeting', meetingId: c.id });
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  window.openItemLinkModal('topic', t.id);
  assert.equal(document.getElementById('share-modal-title').textContent, 'Thema verlinken');
  assert.equal(document.getElementById('share-modal').style.display, 'flex');
  const rows = Array.from(document.querySelectorAll('#link-target-list label'));
  const byText = (s) => rows.find((r) => r.textContent.includes(s));
  assert.ok(byText('Meine ToDos'));
  assert.ok(byText(a.title).textContent.includes('aktuelle Stelle'));
  assert.ok(byText(c.title).textContent.includes('bereits vorhanden'));
  assert.ok(byText(a.title).querySelector('input').disabled);
  assert.equal(byText(b.title).querySelector('input').disabled, false);
  const modeFieldset = document.getElementById('link-mode-fieldset');
  const targetFieldset = document.getElementById('link-target-fieldset');
  assert.ok(modeFieldset.compareDocumentPosition(targetFieldset) & window.Node.DOCUMENT_POSITION_FOLLOWING);
  const copy = document.querySelector('#share-modal input[name="link-mode"][value="copy"]');
  await tick();
  assert.equal(document.activeElement, copy);
  const save = document.getElementById('share-save-btn');
  assert.equal(save.disabled, true);
  copy.click();
  assert.equal(save.disabled, true, 'ohne Ziel bleibt der Button deaktiviert');
  byText(b.title).querySelector('input').click();
  assert.equal(save.disabled, false);
  await window.saveItemLinkModal();
  assert.equal(document.getElementById('share-modal').style.display, 'none');
  const inB = await topicsOf(b.id);
  assert.equal(inB.length, 1);
  assert.equal(inB[0].title, 'Zu verlinken');
  assert.equal(inB[0].linkInfo.linked, false, 'Kopie ist eigenstaendig');
});

test('Verlinken: ToDo -> Meeting und Topic -> Meine ToDos (verknuepft)', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Nach ToDos');
  const { window, document } = await loadApp();
  window.openItemLinkModal('topic', t.id);
  document.querySelector('#link-target-list input[value="__todos__"]').click();
  document.querySelector('#share-modal input[name="link-mode"][value="linked"]').click();
  await window.saveItemLinkModal();
  const todos = (await agent.get('/api/todos')).body;
  const td = todos.find((x) => x.title === 'Nach ToDos');
  assert.ok(td && td.linkInfo.linked);
  // jetzt Quelle ToDo -> Meeting B
  window.openItemLinkModal('todo', td.id);
  assert.equal(document.getElementById('share-modal-title').textContent, 'ToDo verlinken');
  const todosRow = document.querySelector('#link-target-list input[value="__todos__"]');
  assert.equal(todosRow.disabled, true);
  document.querySelector(`#link-target-list input[value="${b.id}"]`).click();
  document.querySelector('#share-modal input[name="link-mode"][value="linked"]').click();
  await window.saveItemLinkModal();
  assert.equal((await topicsOf(b.id)).length, 1);
});

test('Verlinken: Alle Orte belegt -> Leerzustand, Button deaktiviert', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Ueberall');
  await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  await linkTopic(t.id, { type: 'todos' });
  const { window, document } = await loadApp();
  // alle anderen aktiven Meetings aus frueheren Tests belegen ist unpraktisch: Zielmenge direkt pruefen
  window.eval(`meetings = meetings.filter(m => m.id === ${JSON.stringify(a.id)} || m.id === ${JSON.stringify(b.id)})`);
  window.openItemLinkModal('topic', t.id);
  assert.equal(document.getElementById('link-empty').textContent, 'Bereits an allen Stellen vorhanden.');
  assert.equal(document.getElementById('share-save-btn').disabled, true);
  assert.equal(document.getElementById('link-target-fieldset').style.display, 'none');
});

test('Verlinken: privates Item -> Pflicht-Checkbox vor Meeting-Ziel; Server-Fehlertext inline', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Geheim', { isPrivate: true });
  const { window, document } = await loadApp();
  window.openItemLinkModal('topic', t.id);
  document.querySelector(`#link-target-list input[value="${b.id}"]`).click();
  document.querySelector('#share-modal input[name="link-mode"][value="linked"]').click();
  assert.equal(document.getElementById('link-private-box').style.display, '');
  assert.equal(document.getElementById('share-save-btn').disabled, true);
  document.getElementById('link-private-confirm').click();
  assert.equal(document.getElementById('share-save-btn').disabled, false);
  // Ziel inzwischen archiviert -> TARGET_NOT_FOUND-Text mit Namen, Dialog bleibt offen
  await agent.post(`/api/archive/meeting/${b.id}`).send({});
  await window.saveItemLinkModal();
  const err = document.getElementById('share-error');
  assert.equal(err.textContent, `Das Ziel „${b.title}“ ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.`);
  assert.equal(document.getElementById('share-modal').style.display, 'flex');
});

test('genericChoice: Fokus, Escape = null, Button-Cleanup', async () => {
  const { window, document } = await loadApp();
  let p = window.genericChoice('T', 'M', [{ label: 'Nur hier erledigen', value: 'here' }, { label: 'Überall erledigen', value: 'everywhere' }], { focus: 'first' });
  assert.equal(document.activeElement.textContent, 'Nur hier erledigen');
  assert.equal(confirmBtns(document).length, 3);
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(await p, null);
  assert.equal(document.getElementById('confirm-dialog').style.display, 'none');
  p = window.genericChoice('T', 'M', [{ label: 'A', value: 'a' }, { label: 'B', value: 'b', kind: 'danger' }], { focus: 'cancel' });
  assert.equal(document.activeElement.textContent, 'Abbrechen');
  assert.equal(confirmBtns(document)[2].className, 'btn btn-danger');
  clickBtn(document, 'B');
  assert.equal(await p, 'b');
  // Standard-Confirm danach unveraendert (kein dritter Button)
  assert.equal(confirmBtns(document).length, 2);
  const alt = document.getElementById('confirm-alt-btn');
  assert.equal(alt.style.display, 'none');
});

test('Erledigen: Scope-Abfrage (Wortlaut), Fokus "Nur hier", Kontextzeile, nur hier -> andere bleibt offen', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Erledige mich');
  const l = await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  const p = window.openCompleteModal(a.id, t.id);
  assert.equal(document.getElementById('confirm-title').textContent, 'Wo erledigen?');
  assert.equal(document.getElementById('confirm-message').textContent,
    `„Erledige mich“ ist an 2 Stellen vorhanden (${a.title}, ${b.title}). Soll es überall oder nur hier („${a.title}“) erledigt werden?`);
  assert.equal(document.activeElement.textContent, 'Nur hier erledigen');
  assert.equal(document.getElementById('confirm-message').closest('#confirm-dialog').getAttribute('role'), 'alertdialog');
  clickBtn(document, 'Nur hier erledigen');
  await p;
  assert.equal(document.getElementById('complete-modal').style.display, 'flex');
  assert.equal(document.getElementById('c-scope-line').textContent, `Gilt für: nur „${a.title}“`);
  await window.saveCompleteModal();
  const inA = (await topicsOf(a.id)).find((x) => x.id === t.id);
  const inB = (await topicsOf(b.id)).find((x) => x.id === l.placement.refId);
  assert.equal(inA.done, true);
  assert.equal(inB.done, false);
  // Karte zeigt "Nur hier erledigt"
  assert.ok(document.querySelector('.only-here-done-badge'));
});

test('Erledigen "Ueberall": beide erledigt; Abbrechen aendert nichts; ohne offene andere Stelle keine Abfrage', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Alle');
  const l = await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  let p = window.openCompleteModal(a.id, t.id);
  clickBtn(document, 'Abbrechen');
  await p;
  assert.equal(document.getElementById('complete-modal').style.display, 'none');
  assert.equal((await topicsOf(a.id)).find((x) => x.id === t.id).done, false);
  p = window.openCompleteModal(a.id, t.id);
  clickBtn(document, 'Überall erledigen');
  await p;
  assert.match(document.getElementById('c-scope-line').textContent, /^Gilt für: überall \(2 Stellen\)$/);
  assert.equal(document.getElementById('c-scope-hint').style.display, '');
  await window.saveCompleteModal();
  assert.equal((await topicsOf(b.id)).find((x) => x.id === l.placement.refId).done, true);
  // Wieder oeffnen: beide erledigt -> Abfrage "Wo wieder öffnen?"
  window.selectMeeting(a.id);
  const rp = window.reopenTopic(a.id, t.id);
  assert.equal(document.getElementById('confirm-title').textContent, 'Wo wieder öffnen?');
  clickBtn(document, 'Nur hier öffnen');
  await rp;
  assert.equal((await topicsOf(a.id)).find((x) => x.id === t.id).done, false);
  assert.equal((await topicsOf(b.id)).find((x) => x.id === l.placement.refId).done, true);
  // Jetzt nur in B erledigt: Oeffnen in B ohne Abfrage (andere Stelle offen)
  const rp2 = window.reopenTopic(b.id, l.placement.refId);
  assert.equal(document.getElementById('confirm-dialog').style.display, 'none');
  await rp2;
  assert.equal((await topicsOf(b.id)).find((x) => x.id === l.placement.refId).done, false);
});

test('Loeschen verknuepft: Stufe 1 Fokus Abbrechen, Nur hier entfernen; Ueberall mit Zweitbestaetigung (Wortlaut)', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Loesch mich');
  const l = await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  let p = window.confirmDelete('topic', a.id, t.id);
  assert.equal(document.getElementById('confirm-title').textContent, '„Loesch mich“ löschen?');
  assert.equal(document.getElementById('confirm-message').textContent,
    `Dieses Thema ist an 2 Stellen vorhanden: ${a.title}, ${b.title}. Sie können es nur hier entfernen oder überall löschen.`);
  assert.equal(document.activeElement.textContent, 'Abbrechen');
  clickBtn(document, 'Abbrechen');
  await tick();
  assert.equal((await topicsOf(a.id)).length, 1);
  // Ueberall: Stufe 2, dann Abbrechen -> nichts passiert
  window.confirmDelete('topic', a.id, t.id);
  clickBtn(document, 'Überall löschen');
  await tick();
  assert.equal(document.getElementById('confirm-message').textContent,
    '„Loesch mich“ wird an allen 2 Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht. Das kann nicht rückgängig gemacht werden.');
  assert.equal(document.activeElement.textContent, 'Abbrechen');
  assert.equal(confirmBtns(document)[1].textContent, 'Endgültig überall löschen');
  clickBtn(document, 'Abbrechen');
  await tick();
  assert.equal((await topicsOf(b.id)).length, 1);
  // Nur hier entfernen
  window.confirmDelete('topic', a.id, t.id);
  clickBtn(document, 'Nur hier entfernen');
  await tick(150);
  assert.equal((await topicsOf(a.id)).length, 0);
  const rest = (await topicsOf(b.id))[0];
  assert.equal(rest.id, l.placement.refId);
  assert.equal(rest.linkInfo.linked, false);
  // Unverknuepft: einfacher Dialog wie bisher
  window.selectMeeting(b.id);
  window.confirmDelete('topic', b.id, rest.id);
  assert.equal(document.getElementById('confirm-title').textContent, 'Thema löschen?');
  assert.equal(confirmBtns(document).length, 2);
});

test('Loeschen "Ueberall" entfernt alle Ablagen', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Weg');
  await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  window.confirmDelete('topic', a.id, t.id);
  clickBtn(document, 'Überall löschen');
  await tick();
  clickBtn(document, 'Endgültig überall löschen');
  await tick(150);
  assert.equal((await topicsOf(a.id)).length, 0);
  assert.equal((await topicsOf(b.id)).length, 0);
});

test('Verknuepfung loesen: Menueeintrag nur bei verknuepft, Wortlaut, Fokus Abbrechen, Ergebnis eigene Kopie', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const solo = await topic(a.id, 'Solo');
  const t = await topic(a.id, 'Loesen');
  const l = await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  const menus = Array.from(document.querySelectorAll(`.topic-card .topic-overflow-menu`));
  const soloMenu = document.querySelector(`.topic-card[data-tid="${solo.id}"] .topic-overflow-menu`);
  const linkedMenu = document.querySelector(`.topic-card[data-tid="${t.id}"] .topic-overflow-menu`);
  assert.ok(menus.length >= 2);
  assert.ok(!soloMenu.textContent.includes('Verknüpfung lösen'));
  assert.ok(linkedMenu.textContent.includes('Verknüpfung lösen'));
  assert.ok(linkedMenu.textContent.includes('Verlinken …'));
  assert.ok(linkedMenu.textContent.includes('Löschen …'));
  const p = window.confirmUnlinkItem('topic', t.id);
  assert.equal(document.getElementById('confirm-title').textContent, 'Verknüpfung lösen?');
  assert.equal(document.getElementById('confirm-message').textContent,
    `„Loesen“ wird in „${a.title}“ zu einer eigenen Kopie. Danach wirken Änderungen nicht mehr in den anderen Stellen (${b.title}). Zwischenstände und Anhänge bleiben am bisherigen gemeinsamen Item; die neue Kopie startet ohne sie. Die Kopie übernimmt Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner. Die Kopie startet offen, ohne Ergebnis.`);
  assert.equal(document.activeElement.textContent, 'Abbrechen');
  clickBtn(document, 'Verknüpfung lösen');
  await p;
  const after = (await topicsOf(a.id)).find((x) => x.id === t.id);
  assert.equal(after.linkInfo.linked, false);
  assert.equal((await topicsOf(b.id)).find((x) => x.id === l.placement.refId).linkInfo.linked, false);
  assert.equal(document.querySelector('.linked-places'), null, 'Hinweiszeile verschwindet');
});

test('Meine ToDos: keine isTodo-Gruppe "Aus Meetings", verlinktes Thema als normaler Eintrag mit "Auch in"; Nav-Zaehler', async () => {
  const a = await meeting('A');
  const t = await topic(a.id, 'Als ToDo sichtbar');
  await linkTopic(t.id, { type: 'todos' });
  await agent.post('/api/meetings/' + a.id + '/topics/' + t.id + '/share').send({ targetMeetingId: 'x' }); // Legacy-Alias darf Ansicht nicht stoeren
  const { window, document } = await loadApp();
  window.selectView('__todos__');
  const main = document.getElementById('main-content');
  assert.ok(!/Aus Meetings|Schlafend \(Meetings\)/.test(main.textContent));
  assert.ok(main.textContent.includes('Meine ToDos'));
  const card = Array.from(main.querySelectorAll('.topic-card')).find((c) => c.textContent.includes('Als ToDo sichtbar'));
  assert.ok(card, 'Karte in Meine ToDos');
  assert.ok(card.querySelector('.linked-places'), 'Auch-in-Zeile am ToDo');
  const nav = document.getElementById('todos-nav').textContent;
  assert.ok(nav.includes('Meine ToDos'));
  const openCount = window.eval('todos.filter(t => !t.done && !isSnoozed(t)).length');
  assert.ok(document.querySelector('#todos-nav .pill-open').textContent.trim() === String(openCount));
});

test('Todo erledigen verknuepft + Abbruch; Fehlertexte: rate_limited/NOT_FOUND ueber ThreadLinks', async () => {
  const a = await meeting('A');
  const t = await topic(a.id, 'Todo-Scope');
  await linkTopic(t.id, { type: 'todos' });
  const { window, document } = await loadApp();
  window.selectView('__todos__');
  const td = window.eval(`todos.find(x => x.title === 'Todo-Scope')`);
  const p = window.openCompleteTodoModal(td.id);
  assert.equal(document.getElementById('confirm-title').textContent, 'Wo erledigen?');
  clickBtn(document, 'Überall erledigen');
  await p;
  await window.saveCompleteModal();
  assert.equal((await topicsOf(a.id)).find((x) => x.id === t.id).done, true);
  // Fehlerabbildung
  const info = window.linkErrorInfo({ status: 404, code: 'NOT_FOUND' }, 'delete');
  assert.equal(info.text, 'Dieses Item existiert nicht mehr. Die Ansicht wird aktualisiert.');
  assert.equal(info.reload, true);
  assert.equal(window.linkErrorInfo({ status: 429, code: 'rate_limited' }, 'complete').text, 'Zu viele Aktionen in kurzer Zeit. Bitte warten Sie einen Moment.');
  assert.equal(window.linkErrorInfo({ status: 500, code: 'X' }, 'delete').text, 'Löschen war nicht möglich. Es wurde nichts verändert.');
  assert.equal(window.linkErrorInfo(new TypeError('Failed to fetch'), 'link').text, 'Keine Verbindung. Bitte versuchen Sie es erneut, sobald Sie online sind.');
});

test('Topic-Formular: Faelligkeit/Privat an Themen (K8) werden gespeichert und angezeigt', async () => {
  const a = await meeting('A');
  const t = await topic(a.id, 'Mit Frist');
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  window.openTopicModal(a.id, t.id);
  document.getElementById('t-due').value = '2031-05-04';
  document.getElementById('t-private').checked = true;
  await window.saveTopicModal();
  const saved = (await topicsOf(a.id)).find((x) => x.id === t.id);
  assert.equal(String(saved.dueDate).slice(0, 10), '2031-05-04');
  assert.equal(saved.isPrivate, true);
  window.selectMeeting(a.id);
  const card = document.querySelector(`.topic-card[data-tid="${t.id}"]`);
  assert.ok(card.querySelector('.due-badge'));
  assert.ok(card.querySelector('.private-badge'));
});

test('Verschieben-Dialog: "Meine ToDos" statt "Persönliche Todos", belegte Ziele nicht angeboten', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Move');
  await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  window.openMoveModalForTopic(a.id, t.id);
  const opts = Array.from(document.querySelectorAll('#move-target-select option')).map((o) => o.textContent);
  assert.ok(opts.some((o) => o.includes('Meine ToDos')));
  assert.ok(!opts.some((o) => o.includes('Persönliche')));
  assert.ok(!opts.some((o) => o.includes(b.title)), 'Ziel mit vorhandener Ablage fehlt');
});

test('Migrations-Einmalhinweis: erscheint einmal, schliessbar, localStorage-Flag', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Hinweis');
  await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  const banner = document.getElementById('links-migration-banner');
  assert.ok(banner, 'Banner fehlt');
  assert.match(banner.firstChild.textContent, /^Geteilte Themen und als ToDo markierte Themen sind jetzt „verknüpfte Items“\. Sie erkennen sie an der Zeile „Auch in: \.\.\.“\. Ihre Daten sind unverändert\. Mehr in der Hilfe$/);
  assert.equal(banner.querySelector('button').textContent, 'Hinweis schließen');
  banner.querySelector('button').click();
  assert.equal(document.getElementById('links-migration-banner'), null);
  assert.equal(window.localStorage.getItem('linkMigrationNoticeDismissed.admin'), '1');
  window.maybeShowLinksMigrationNotice();
  assert.equal(document.getElementById('links-migration-banner'), null);
});

test('Suche zeigt "Stellen:" fuer verknuepfte Treffer', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Suchbegriffxyz');
  await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window } = await loadApp();
  const item = window.eval(`getTopic(${JSON.stringify(a.id)}, ${JSON.stringify(t.id)})`);
  assert.equal(window.ThreadLinks.placementNames(item.linkInfo), `${a.title}, ${b.title}`);
});

test('M1: Archiv-/readOnly-Ansicht: Chips nicht interaktiv (aria-disabled, Label ohne ". Öffnen", kein Wechsel)', async () => {
  const a = await meeting('A'); const arch = await meeting('Arch');
  const t = await topic(arch.id, 'ImArchiv');
  await linkTopic(t.id, { type: 'meeting', meetingId: a.id });
  assert.ok((await agent.post(`/api/archive/meeting/${arch.id}`).send({})).status < 300);
  const { window, document } = await loadApp();
  const data = (await agent.get(`/api/archive/meetings/${arch.id}`)).body;
  window.selectView('__todos__');
  document.getElementById('main-content').innerHTML = window.renderMeetingDetailHtml(data, { readOnly: true });
  window.hydrateLinkedPlaces();
  const chip = document.querySelector('.linked-places button.topic-group-chip');
  assert.ok(chip, 'Chip fehlt');
  assert.equal(chip.getAttribute('aria-disabled'), 'true');
  assert.equal(chip.getAttribute('aria-label'), `Auch in ${a.title}`);
  chip.click();
  assert.equal(window.eval('selectedId'), '__todos__');
  assert.match(document.querySelector('.archive-linked-note').textContent, /^Stand von heute \(verknüpft mit .+\)\. Hier nicht bearbeitbar\.$/);
});

test('M2: Migrationshinweis nicht, wenn fuer diesen Benutzer bereits geschlossen', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Dismissed');
  await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const { window, document } = await loadApp();
  document.getElementById('links-migration-banner')?.remove();
  window.localStorage.setItem('linkMigrationNoticeDismissed.admin', '1');
  window.maybeShowLinksMigrationNotice();
  assert.equal(document.getElementById('links-migration-banner'), null);
  window.localStorage.removeItem('linkMigrationNoticeDismissed.admin');
  window.maybeShowLinksMigrationNotice();
  assert.ok(document.getElementById('links-migration-banner'));
});

test('M6: Rich-Text-Link-Dialog (openLinkModal(triggerEl)) bleibt unveraendert, Item-Dialog heisst ...ItemLinkModal', async () => {
  const { window } = await loadApp();
  assert.equal(window.openLinkModal.length, 1);
  assert.equal(typeof window.openItemLinkModal, 'function');
  assert.equal(typeof window.closeItemLinkModal, 'function');
  assert.equal(typeof window.saveItemLinkModal, 'function');
  assert.equal(window.openShareModal, undefined);
});

test('M7: Fokus nach erfolgreichem Verlinken auf dem ⋯-Button der neu gerenderten Quellkarte', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Fokus');
  const { window, document } = await loadApp();
  window.selectMeeting(a.id);
  window.openItemLinkModal('topic', t.id);
  document.querySelector(`#link-target-list input[value="${b.id}"]`).click();
  document.querySelector('#share-modal input[name="link-mode"][value="linked"]').click();
  await window.saveItemLinkModal();
  const card = document.querySelector(`.topic-card[data-tid="${t.id}"]`);
  const summary = card.querySelector('.topic-overflow > summary');
  assert.ok(summary, '⋯-Button fehlt');
  assert.equal(document.activeElement, summary);
  assert.equal(document.querySelector('.toast').textContent, `Thema verlinkt: erscheint jetzt auch in „${b.title}“.`);
});

test('M5: genericConfirm ist Huelle ueber genericChoice (true/false, danger, Fokus, Default-Labels)', async () => {
  const { window, document } = await loadApp();
  let p = window.genericConfirm('T', 'M', 'OK', 'Nein');
  assert.equal(document.activeElement.textContent, 'OK');
  assert.equal(confirmBtns(document).length, 2);
  clickBtn(document, 'OK');
  assert.equal(await p, true);
  p = window.genericConfirm('T', 'M', 'Löschen', 'Abbrechen', { danger: true, focus: 'cancel' });
  assert.equal(document.activeElement.textContent, 'Abbrechen');
  assert.equal(confirmBtns(document)[1].className, 'btn btn-danger');
  clickBtn(document, 'Abbrechen');
  assert.equal(await p, false);
  p = window.genericConfirm('T', 'M');
  assert.equal(confirmBtns(document)[1].textContent, 'Bestätigen');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(await p, false);
});

test('Themen-Detail: verknuepftes Item (mehrere theme.links) wird nur einmal angezeigt und gezaehlt', async () => {
  const a = await meeting('A'); const b = await meeting('B');
  const t = await topic(a.id, 'Thema im Topic');
  const l = await linkTopic(t.id, { type: 'meeting', meetingId: b.id });
  const th = (await agent.post('/api/themes').send({ title: 'Topic ' + (++seq) })).body;
  await agent.post(`/api/themes/${th.id}/links`).send({ refType: 'topic', refId: t.id });
  const { window } = await loadApp();
  await window.eval('loadThemes()');
  window.eval(`selectedThemeId = ${JSON.stringify(th.id)}`);
  // Simulierte Server-Expansion auf alle Ablagen des verknuepften Items
  window.eval(`themes.find(x => x.id === ${JSON.stringify(th.id)}).links = [{refType:'topic', refId:${JSON.stringify(t.id)}}, {refType:'topic', refId:${JSON.stringify(l.placement.refId)}}]`);
  const html = window.renderThemeDetailPanel();
  assert.ok(html.includes('Verknüpfte Meeting-Themen (1)'), 'Anzahl 1');
  window.eval(`themes.find(x => x.id === ${JSON.stringify(th.id)}).links = [{refType:'topic', refId:${JSON.stringify(t.id)}}]`);
  const single = window.renderThemeDetailPanel();
  assert.equal((html.match(/Thema im Topic/g) || []).length, (single.match(/Thema im Topic/g) || []).length, 'gleiche Darstellung wie bei einer Ablage');
});
