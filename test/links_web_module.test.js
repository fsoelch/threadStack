'use strict';
// Tests Paket W1: public/links.js (reine Fachlogik, window.ThreadLinks)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'links.js'), 'utf8');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
dom.window.eval(SRC);
const L = dom.window.ThreadLinks;

function pl(o) {
  return Object.assign({
    refType: 'topic', refId: 'x', location: 'meeting', meetingId: 'm0', meetingTitle: 'M0',
    meetingColor: '#112233', archived: false, done: false, isCurrent: false
  }, o);
}
function info(placements, extra) {
  return Object.assign({ id: 'item1', linked: placements.length >= 2, allDone: false, placements }, extra);
}
const CUR = (o) => pl(Object.assign({ refId: 'cur', meetingId: 'mA', meetingTitle: 'A', isCurrent: true }, o));
const OTH = (o) => pl(Object.assign({ refId: 'oth', meetingId: 'mB', meetingTitle: 'B' }, o));

test('global window.ThreadLinks und CommonJS-Export vorhanden', () => {
  assert.strictEqual(typeof L.availableTargets, 'function');
  assert.strictEqual(typeof require('../public/links.js').notificationKey, 'function');
});

const BAD = [undefined, null, 5, 'x', [], {}, { placements: 'no' }, { linked: true }, { linked: true, placements: [null, 1, {}] },
  { linked: true, placements: [pl({ isCurrent: false }), pl({})] }];

test('fehlendes/ungueltiges linkInfo wirft nie und verhaelt sich eigenstaendig', () => {
  for (const b of BAD) {
    assert.strictEqual(L.needsDoneScopePrompt(b), false);
    assert.strictEqual(L.needsReopenScopePrompt(b), false);
    assert.strictEqual(L.needsDeleteScopePrompt(b), false);
    assert.strictEqual(L.canUnlink(b), false);
    assert.strictEqual(L.onlyHereDone(b), false);
    assert.strictEqual(L.alsoInEntries(b).length, 0);
    assert.strictEqual(L.deleteDialogFacts(b).count, 1);
    assert.strictEqual(L.deleteDialogFacts(b).archivedCount, 0);
    assert.ok(Array.isArray(L.availableTargets(b, [])));
  }
});

test('eigenstaendiges Item: keine Abfragen, kein Loesen', () => {
  const i = { id: null, linked: false, allDone: false, placements: [CUR()] };
  assert.strictEqual(L.needsDoneScopePrompt(i), false);
  assert.strictEqual(L.needsDeleteScopePrompt(i), false);
  assert.strictEqual(L.canUnlink(i), false);
  assert.deepStrictEqual(L.alsoInEntries(i).length, 0);
});

test('Erledigen: Abfrage gdw. andere AKTIVE Ablage offen', () => {
  assert.strictEqual(L.needsDoneScopePrompt(info([CUR(), OTH()])), true);
  assert.strictEqual(L.needsDoneScopePrompt(info([CUR(), OTH({ done: true })])), false);
  // andere offene nur archiviert -> keine Abfrage
  assert.strictEqual(L.needsDoneScopePrompt(info([CUR(), OTH({ archived: true })])), false);
  // eine offen aktiv unter mehreren
  assert.strictEqual(L.needsDoneScopePrompt(info([CUR(), OTH({ done: true }), OTH({ refId: 'o2', meetingId: 'mC' })])), true);
  // eigene Ablage offen zaehlt nicht
  assert.strictEqual(L.needsDoneScopePrompt(info([CUR({ done: false }), OTH({ done: true })])), false);
});

test('Oeffnen: Abfrage gdw. aktuelle erledigt UND andere aktive erledigt', () => {
  assert.strictEqual(L.needsReopenScopePrompt(info([CUR({ done: true }), OTH({ done: true })])), true);
  assert.strictEqual(L.needsReopenScopePrompt(info([CUR({ done: true }), OTH({ done: false })])), false);
  assert.strictEqual(L.needsReopenScopePrompt(info([CUR({ done: false }), OTH({ done: true })])), false);
  assert.strictEqual(L.needsReopenScopePrompt(info([CUR({ done: true }), OTH({ done: true, archived: true })])), false);
});

test('Loeschen: Abfrage gdw. linked, auch bei nur archivierten Geschwistern', () => {
  assert.strictEqual(L.needsDeleteScopePrompt(info([CUR(), OTH({ archived: true })])), true);
  assert.strictEqual(L.needsDeleteScopePrompt({ id: null, linked: false, allDone: false, placements: [CUR()] }), false);
});

test('canUnlink: linked und aktuelle nicht archiviert', () => {
  assert.strictEqual(L.canUnlink(info([CUR(), OTH()])), true);
  assert.strictEqual(L.canUnlink(info([CUR({ archived: true }), OTH()])), false);
});

test('onlyHereDone: aktuelle erledigt, Item nicht insgesamt erledigt', () => {
  assert.strictEqual(L.onlyHereDone(info([CUR({ done: true }), OTH()], { allDone: false })), true);
  assert.strictEqual(L.onlyHereDone(info([CUR({ done: true }), OTH({ done: true })], { allDone: true })), false);
  assert.strictEqual(L.onlyHereDone(info([CUR(), OTH()])), false);
});

test('alsoInEntries: ohne aktuelle, Status als Text, Navigation', () => {
  const li = info([
    CUR(),
    OTH({ refId: 'b1', done: true }),
    pl({ refType: 'todo', refId: 't1', location: 'todos', meetingId: null, meetingTitle: null, meetingColor: null }),
    OTH({ refId: 'c1', meetingId: 'mC', meetingTitle: 'C', archived: true, done: true }),
    OTH({ refId: 'd1', meetingId: 'mD', meetingTitle: 'D', archived: true })
  ]);
  const e = L.alsoInEntries(li);
  assert.strictEqual(e.length, 4);
  assert.strictEqual(e[0].label, 'B');
  assert.strictEqual(e[0].statusText, 'erledigt');
  assert.strictEqual(e[0].nav.kind, 'meeting');
  assert.strictEqual(e[0].nav.meetingId, 'mB');
  assert.strictEqual(e[0].nav.refId, 'b1');
  assert.strictEqual(e[0].color, '#112233');
  assert.strictEqual(e[1].label, 'Meine ToDos');
  assert.strictEqual(e[1].statusText, '');
  assert.strictEqual(e[1].nav.kind, 'todos');
  assert.strictEqual(e[1].nav.refType, 'todo');
  assert.strictEqual(e[2].statusText, 'erledigt · Archiv');
  assert.strictEqual(e[2].archived, true);
  assert.strictEqual(e[2].nav.openArchive, true);
  assert.strictEqual(e[3].statusText, 'Archiv');
  assert.ok(e[0].ariaLabel.indexOf('Auch in B, erledigt') === 0);
});

test('alsoInEntries liefert reine Daten ohne HTML-Interpretation', () => {
  const li = info([CUR(), OTH({ meetingTitle: '<img src=x onerror=alert(1)>' })]);
  const e = L.alsoInEntries(li);
  assert.strictEqual(e[0].label, '<img src=x onerror=alert(1)>'); // unveraendert, W2 nutzt textContent
  for (const v of Object.values(e[0])) assert.notStrictEqual(typeof v, 'function');
});

test('deleteDialogFacts: Anzahl und archivierte', () => {
  const li = info([CUR(), OTH(), OTH({ refId: 'z', meetingId: 'mZ', archived: true })]);
  assert.deepStrictEqual({ ...L.deleteDialogFacts(li) }, { count: 3, archivedCount: 1 });
});

test('availableTargets: belegte, archivierte und fremdformatige Meetings raus', () => {
  const meetings = [
    { id: 'mA', title: 'A', color: '#111111' },
    { id: 'mB', title: 'B', color: '#222222' },
    { id: 'mC', title: 'C', color: '#333333' },
    { id: 'mD', title: 'D', archived: true },
    { id: 5 }, null, {}
  ];
  const li = info([CUR(), OTH()]);
  const t = L.availableTargets(li, meetings);
  assert.deepStrictEqual(Array.from(t.map((x) => x.type + ':' + (x.meetingId || ''))), ['meeting:mC', 'todos:']);
  assert.strictEqual(t[0].label, 'C');
  assert.strictEqual(t[0].color, '#333333');
  assert.strictEqual(t[1].label, 'Meine ToDos');
});

test('availableTargets: Meine ToDos nicht waehlbar wenn schon Ablage; leere Menge', () => {
  const todoPl = pl({ refType: 'todo', refId: 't', location: 'todos', meetingId: null });
  const li = info([CUR(), todoPl]);
  assert.deepStrictEqual(L.availableTargets(li, [{ id: 'mA', title: 'A' }]).length, 0);
  assert.deepStrictEqual(L.availableTargets(li, undefined).length, 0);
});

test('availableTargets: eigenstaendiges Item schliesst eigenes Meeting aus', () => {
  const li = { id: null, linked: false, allDone: false, placements: [CUR()] };
  const t = L.availableTargets(li, [{ id: 'mA', title: 'A' }, { id: 'mB', title: 'B' }]);
  assert.deepStrictEqual(Array.from(t.map((x) => x.type)), ['meeting', 'todos']);
  assert.strictEqual(t[0].meetingId, 'mB');
});

test('notificationKey: Item-ID bei verknuepft, sonst refType:id', () => {
  assert.strictEqual(L.notificationKey({ id: 't1', linkInfo: info([CUR(), OTH()]) }, 'topic'), 'item1');
  assert.strictEqual(L.notificationKey({ id: 't1', linkInfo: { id: null, linked: false, placements: [CUR()] } }, 'todo'), 'todo:t1');
  assert.strictEqual(L.notificationKey({ id: 't1' }, 'topic'), 'topic:t1');
  assert.strictEqual(L.notificationKey(null, 'topic'), 'topic:');
  assert.strictEqual(L.notificationKey({ id: 7, linkInfo: 'kaputt' }, 'todo'), 'todo:7');
  // zwei Ablagen desselben Items -> gleicher Schluessel
  const k1 = L.notificationKey({ id: 'a', linkInfo: info([CUR(), OTH()]) }, 'topic');
  const k2 = L.notificationKey({ id: 'b', linkInfo: info([OTH({ isCurrent: true }), CUR({ isCurrent: false })]) }, 'todo');
  assert.strictEqual(k1, k2);
});

test('Fehlertexte je Code', () => {
  assert.strictEqual(L.errorText('TARGET_NOT_FOUND', { targetName: 'Plan' }),
    'Das Ziel „Plan“ ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.');
  assert.ok(L.errorText('TARGET_NOT_FOUND').indexOf('Das Ziel ist nicht mehr') === 0);
  assert.strictEqual(L.errorText('ALREADY_PLACED'), 'Dieses Item ist dort bereits vorhanden.');
  assert.strictEqual(L.errorText('SAME_LOCATION'), 'Das Element liegt bereits hier.');
  assert.ok(L.errorText('NOT_FOUND').startsWith('Dieses Item existiert nicht mehr'));
  assert.strictEqual(L.errorText('ARCHIVED_READONLY'), 'Im Archiv kann nichts verändert werden.');
  assert.ok(L.errorText('rate_limited').startsWith('Zu viele Aktionen'));
  assert.strictEqual(L.errorInfo('PRIVATE_CONFIRM_REQUIRED').reshowPrivate, true);
  assert.strictEqual(L.errorInfo('NOT_LINKED').reload, true);
  assert.strictEqual(L.errorInfo('NOT_FOUND').reload, true);
  assert.strictEqual(L.errorInfo('SAME_LOCATION').reload, false);
});

test('Fehlertexte: INVALID_*/unbekannt -> allgemeiner Text der Aktion, ohne Codes', () => {
  assert.ok(L.errorText('INVALID_SCOPE', { action: 'complete' }).startsWith('Erledigen war nicht'));
  assert.ok(L.errorText('INVALID_INPUT', { action: 'reopen' }).startsWith('Wieder öffnen'));
  assert.ok(L.errorText('INVALID_INPUT', { action: 'delete' }).startsWith('Löschen war nicht'));
  assert.ok(L.errorText('whatever', { action: 'unlink' }).startsWith('Die Verknüpfung'));
  assert.ok(L.errorText(undefined).startsWith('Verlinken war nicht'));
  assert.ok(L.errorText('X', { action: '__proto__' }).startsWith('Verlinken war nicht'));
  assert.ok(!/INVALID|SQL|undefined/.test(L.errorText('INVALID_SCOPE')));
});

test('notificationKey: ungueltiges linked-linkInfo (leere placements) -> refType:id', () => {
  assert.strictEqual(L.notificationKey({ id: 't', linkInfo: { id: 'X', linked: true, placements: [] } }, 'topic'), 'topic:t');
});

test('alsoInEntries: clickable/openArchive/ariaLabel/color/Fallback-Label', () => {
  const li = info([
    CUR(),
    OTH({ refId: 'a', meetingId: null, meetingTitle: null, archived: true }),
    pl({ refType: 'todo', refId: 't1', location: 'todos', meetingId: null, meetingTitle: null, meetingColor: '#fff000' }),
    OTH({ refId: 'c', meetingId: null, meetingTitle: 'C' }),
    OTH({ refId: 'd', meetingId: 'mD', meetingTitle: 'D' }),
    OTH({ refId: 'e', meetingId: 'mE', meetingTitle: 'E', archived: true })
  ]);
  const e = L.alsoInEntries(li);
  assert.strictEqual(e[0].label, 'Meeting');
  assert.strictEqual(e[0].nav.openArchive, false);
  assert.strictEqual(e[0].nav.clickable, false);
  assert.ok(!e[0].ariaLabel.includes('\u00d6ffnen'));
  assert.strictEqual(e[1].color, null);
  assert.strictEqual(e[1].nav.clickable, true);
  assert.ok(e[1].ariaLabel.endsWith('. \u00d6ffnen'));
  assert.strictEqual(e[2].nav.clickable, false);
  assert.strictEqual(e[3].nav.clickable, true);
  assert.strictEqual(e[3].nav.openArchive, false);
  assert.strictEqual(e[4].nav.openArchive, true);
  assert.strictEqual(e[4].nav.clickable, true);
  // Ablage ohne refId wird verworfen
  const e2 = L.alsoInEntries(info([CUR(), OTH({ refId: '' }), OTH({ refId: 'ok', meetingId: 'mZ' })]));
  assert.strictEqual(e2.length, 1);
});

test('TEXTS-Konstanten (wortgleich zu iOS LinkLogic.swift); ungenutzte Offline-Texte entfernt', () => {
  assert.strictEqual(L.TEXTS.allPlacesTaken, 'Bereits an allen Stellen vorhanden.');
  assert.strictEqual(L.TEXTS.offlineGate, undefined);
  assert.strictEqual(L.TEXTS.notSynced, undefined);
  assert.strictEqual(L.TEXTS.doneChoiceTitle, 'Wo erledigen?');
  assert.strictEqual(L.TEXTS.reopenChoiceTitle, 'Wo wieder öffnen?');
  assert.strictEqual(L.TEXTS.unlinkConfirmTitle, 'Verknüpfung lösen?');
  assert.strictEqual(L.TEXTS.scopeButtonDoneHere, 'Nur hier erledigen');
  assert.strictEqual(L.TEXTS.scopeButtonDoneEverywhere, 'Überall erledigen');
  assert.strictEqual(L.TEXTS.scopeButtonReopenHere, 'Nur hier öffnen');
  assert.strictEqual(L.TEXTS.scopeButtonReopenEverywhere, 'Überall öffnen');
  assert.strictEqual(L.TEXTS.scopeButtonDeleteHere, 'Nur hier entfernen');
  assert.strictEqual(L.TEXTS.scopeButtonDeleteEverywhere, 'Überall löschen');
  assert.strictEqual(L.TEXTS.scopeButtonDeleteEverywhereFinal, 'Endgültig überall löschen');
  assert.strictEqual(L.TEXTS.scopeButtonUnlink, 'Verknüpfung lösen');
  assert.strictEqual(L.TEXTS.cancelButton, 'Abbrechen');
  assert.strictEqual(L.TEXTS.todosLabel, 'Meine ToDos');
  assert.strictEqual(L.TEXTS.currentPlaceSuffix, 'aktuelle Stelle');
  assert.strictEqual(L.TEXTS.takenPlaceSuffix, 'bereits vorhanden');
  assert.strictEqual(L.TEXTS.migrationNotice, 'Geteilte Themen und als ToDo markierte Themen sind jetzt „verknüpfte Items“. Sie erkennen sie an der Zeile „Auch in: ...“. Ihre Daten sind unverändert.');
  assert.strictEqual(L.TEXTS.migrationNoticeDismiss, 'Hinweis schließen');
  assert.strictEqual(L.linkDialogTitle('topic'), 'Thema verlinken');
  assert.strictEqual(L.linkDialogTitle('todo'), 'ToDo verlinken');
});

const TODOS_PL = (o) => pl(Object.assign({ refType: 'todo', refId: 't1', location: 'todos', meetingId: null, meetingTitle: null, meetingColor: null }, o));

test('Dialogtexte: voller Wortlaut (==) identisch zu texte_verlinkung.md / iOS', () => {
  const li = info([CUR(), OTH({ refId: 'o1' }), TODOS_PL({ done: true })]);
  assert.strictEqual(L.doneChoiceMessage('T', li),
    '„T“ ist an 3 Stellen vorhanden (A, B, Meine ToDos). Soll es überall oder nur hier („A“) erledigt werden?');
  const done = info([CUR({ done: true }), OTH({ refId: 'o1', done: true }), TODOS_PL({ done: true }),
    OTH({ refId: 'o2', meetingId: 'mC', meetingTitle: 'C', done: true, archived: true })]);
  assert.strictEqual(L.reopenChoiceMessage('T', done), '„T“ ist an 3 Stellen erledigt (A, B, Meine ToDos).');
  assert.strictEqual(L.deleteChoiceTitle('T'), '„T“ löschen?');
  assert.strictEqual(L.deleteChoiceMessage('topic', li),
    'Dieses Thema ist an 3 Stellen vorhanden: A, B, Meine ToDos. Sie können es nur hier entfernen oder überall löschen.');
  assert.strictEqual(L.deleteChoiceMessage('todo', li),
    'Dieses ToDo ist an 3 Stellen vorhanden: A, B, Meine ToDos. Sie können es nur hier entfernen oder überall löschen.');
  assert.strictEqual(L.deleteEverywhereConfirmMessage('T', li),
    '„T“ wird an allen 3 Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht. Das kann nicht rückgängig gemacht werden.');
  const arch = info([CUR(), OTH({ refId: 'o1', meetingId: 'mX', meetingTitle: 'Altes Meeting', archived: true })]);
  assert.strictEqual(L.deleteEverywhereConfirmMessage('T', arch),
    '„T“ wird an allen 2 Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht. Auch die Ansicht im archivierten Meeting „Altes Meeting“ geht verloren. Das kann nicht rückgängig gemacht werden.');
  assert.strictEqual(L.unlinkConfirmMessage('T', li),
    '„T“ wird in „A“ zu einer eigenen Kopie. Danach wirken Änderungen nicht mehr in den anderen Stellen (B, Meine ToDos). Zwischenstände und Anhänge bleiben am bisherigen gemeinsamen Item; die neue Kopie startet ohne sie. Die Kopie übernimmt Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner. Die Kopie startet offen, ohne Ergebnis.');
});

test('isLinked/currentLabel/placementNames: Hilfsfunktionen und Randfaelle (kaputtes linkInfo)', () => {
  const li = info([CUR(), OTH()]);
  assert.strictEqual(L.isLinked(li), true);
  assert.strictEqual(L.currentLabel(li), 'A');
  assert.strictEqual(L.placementNames(li), 'A, B');
  for (const b of BAD) {
    assert.strictEqual(L.isLinked(b), false);
    assert.strictEqual(L.currentLabel(b), '');
  }
  // Titel mit Sonderzeichen werden unveraendert (als Text) eingesetzt
  assert.ok(L.doneChoiceMessage('<b>x</b>', li).startsWith('„<b>x</b>“ ist an 2 Stellen'));
});
