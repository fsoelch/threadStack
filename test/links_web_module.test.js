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
  assert.strictEqual(L.TODOS_LABEL, 'Meine ToDos');
  assert.strictEqual(L.TEXTS.todosLabel, undefined, 'Doppel-Export entfernt');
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

const same = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b); // jsdom-Realm
// ---- H1: targetOptions (Spiegel der Swift-Faelle LinkLogicTests) ------------
const MEETINGS = [
  { id: 'm1', title: 'Alpha', color: '#111111' },
  { id: 'm2', title: 'Beta', color: '#222222' },
  { id: 'm3', title: 'Gamma' },
  { id: 'mx', title: 'Archiv', archived: true }
];
const mtg = (id, o) => pl(Object.assign({ refId: 'r' + id, meetingId: id, meetingTitle: id }, o));

test('targetOptions: Meine ToDos zuerst, dann nur nicht archivierte Meetings in Eingabereihenfolge', () => {
  const rows = L.targetOptions(null, MEETINGS);
  same(rows.map(r => r.type + ':' + r.meetingId), ['todos:null', 'meeting:m1', 'meeting:m2', 'meeting:m3']);
  assert.strictEqual(rows[0].label, 'Meine ToDos');
  assert.strictEqual(rows[0].color, null);
  assert.strictEqual(rows[1].color, '#111111');
  assert.strictEqual(rows[3].color, null);
  assert.ok(rows.every(r => r.availability === 'available'));
});

test('targetOptions: current > alreadyPlaced > available, Zeilen bleiben erhalten', () => {
  const i = info([mtg('m1', { isCurrent: true }), mtg('m2')]);
  const rows = L.targetOptions(i, MEETINGS);
  assert.strictEqual(rows.find(r => r.meetingId === 'm1').availability, 'current');
  assert.strictEqual(rows.find(r => r.meetingId === 'm2').availability, 'alreadyPlaced');
  assert.strictEqual(rows.find(r => r.meetingId === 'm3').availability, 'available');
  assert.strictEqual(rows[0].availability, 'available');
});

test('targetOptions: aktuelle Todos-Ablage ist "current"; andere Todos-Ablage "alreadyPlaced"', () => {
  const cur = info([TODOS_PL({ isCurrent: true })]);
  const rows = L.targetOptions(cur, MEETINGS);
  assert.strictEqual(rows[0].availability, 'current');
  assert.strictEqual(rows.length, 4);
  const other = info([CUR({ meetingId: 'm1' }), TODOS_PL()]);
  assert.strictEqual(L.targetOptions(other, MEETINGS)[0].availability, 'alreadyPlaced');
});

test('targetOptions: aktuelle Stelle hat Vorrang vor "bereits vorhanden" im selben Meeting', () => {
  const i = info([mtg('m1', { refId: 'x1' }), mtg('m1', { refId: 'x2', isCurrent: true })]);
  assert.strictEqual(L.targetOptions(i, MEETINGS).find(r => r.meetingId === 'm1').availability, 'current');
  const j = info([mtg('m1', { refId: 'x1', isCurrent: true }), mtg('m1', { refId: 'x2' })]);
  assert.strictEqual(L.targetOptions(j, MEETINGS).find(r => r.meetingId === 'm1').availability, 'current');
});

test('targetOptions/availableTargets: leer wenn alles belegt, ohne linkInfo alle aktiven + ToDos, Label-Fallback', () => {
  const taken = info([mtg('m1', { isCurrent: true }), TODOS_PL()]);
  same(L.availableTargets(taken, [MEETINGS[0]]), []);
  same(L.availableTargets(null, MEETINGS).map(t => t.type + ':' + t.meetingId),
    ['meeting:m1', 'meeting:m2', 'meeting:m3', 'todos:null']);
  assert.strictEqual(L.targetOptions(null, [{ id: 'm1', title: '' }])[1].label, 'Meeting');
  assert.strictEqual(L.targetOptions(null, [{ id: 'm1' }, null, 5, { title: 'ohne id' }]).length, 2);
});

// ---- H2: Texte und Regeln mit strictEqual -----------------------------------
test('H2: Dialog-/Sheet-Texte wortgleich (ERWEITERUNG texte_verlinkung.md)', () => {
  const T = L.TEXTS;
  assert.strictEqual(L.sheetInfo('X'), '„X“ an einer weiteren Stelle anzeigen.');
  assert.strictEqual(T.legendTarget, 'Wohin?');
  assert.strictEqual(T.legendMode, 'Wie soll es dort erscheinen?');
  assert.strictEqual(T.modeCopyTitle, 'Als Kopie anlegen');
  assert.strictEqual(T.modeCopyDescription, 'Eine eigenständige Kopie. Spätere Änderungen wirken nicht auf das Original (und umgekehrt).');
  assert.strictEqual(T.copyDetails, 'Übernommen werden Titel, Beschreibung, Topic-Zuweisungen, Ansprechpartner und Fälligkeit. Zwischenstände, Anhänge, Ergebnis und Schlafen-bis werden nicht kopiert.');
  assert.strictEqual(T.modeLinkedTitle, 'Verknüpft anzeigen');
  assert.strictEqual(T.modeLinkedDescription, 'Ein einziges Item an mehreren Stellen. Änderungen sind überall sichtbar. Erledigen und Löschen können Sie später pro Stelle oder überall.');
  assert.strictEqual(L.privateNotice('todo', 'M'), 'Dieses ToDo ist privat. Im Meeting „M“ ist es dann ebenfalls sichtbar (z. B. im Export). Möchten Sie es trotzdem dort anzeigen?');
  assert.strictEqual(L.privateNotice('topic', 'M'), 'Dieses Thema ist privat. Im Meeting „M“ ist es dann ebenfalls sichtbar (z. B. im Export). Möchten Sie es trotzdem dort anzeigen?');
  assert.strictEqual(T.privateConfirmCheckbox, 'Ja, trotzdem dort anzeigen');
  assert.strictEqual(T.linkSubmit, 'Verlinken');
  assert.strictEqual(T.scopeEverywhereHint, 'Dieses Ergebnis wird an allen Stellen eingetragen.');
  assert.strictEqual(T.alsoInLabel, 'Auch in:');
  assert.strictEqual(L.moreChips(2), '+2 weitere');
  assert.strictEqual(L.moreChipsAria(2), '2 weitere Stellen anzeigen');
  assert.strictEqual(T.onlyHereDoneBadge, 'Nur hier erledigt');
  assert.strictEqual(L.deleteFinalTitle('T'), L.deleteChoiceTitle('T'));
  assert.strictEqual(L.deleteFinalTitle('T'), '„T“ löschen?');
});

test('H2: scopeContextLine zaehlt nur aktive Stellen; readOnlyNote; navigationAnnouncement', () => {
  const li = info([CUR(), OTH(), TODOS_PL(), OTH({ refId: 'a', meetingId: 'mA2', meetingTitle: 'Alt', archived: true })]);
  assert.strictEqual(L.scopeContextLine('everywhere', li), 'Gilt für: überall (3 Stellen)');
  assert.strictEqual(L.scopeContextLine('here', li), 'Gilt für: nur „A“');
  assert.strictEqual(L.readOnlyNote(li), 'Stand von heute (verknüpft mit B, Meine ToDos, Alt). Hier nicht bearbeitbar.');
  assert.strictEqual(L.navigationAnnouncement('topic', 'Meeting B'), 'Thema geöffnet in „Meeting B“');
  assert.strictEqual(L.navigationAnnouncement('todo', 'Meine ToDos'), 'ToDo geöffnet in „Meine ToDos“');
});

test('H2: Toast-Wortlaute', () => {
  const li = info([CUR(), OTH(), TODOS_PL({ done: true }), OTH({ refId: 'q', meetingId: 'mQ', meetingTitle: 'Q', archived: true })]);
  assert.strictEqual(L.toastLinked('topic', 'X'), 'Thema verlinkt: erscheint jetzt auch in „X“.');
  assert.strictEqual(L.toastLinked('todo', 'X'), 'ToDo verlinkt: erscheint jetzt auch in „X“.');
  assert.strictEqual(L.toastCopied('X'), 'Kopie in „X“ angelegt.');
  assert.strictEqual(L.TEXTS.toastDoneEverywhere, 'Überall erledigt.');
  assert.strictEqual(L.doneToastText('everywhere', li), 'Überall erledigt.');
  assert.strictEqual(L.doneToastText('here', li), 'In „A“ erledigt. Weiterhin offen in: B.');
  assert.strictEqual(L.TEXTS.toastDoneHereLast, 'Erledigt. Damit ist das Item an allen Stellen erledigt.');
  assert.strictEqual(L.doneToastText('here', info([CUR(), TODOS_PL({ done: true })])), 'Erledigt. Damit ist das Item an allen Stellen erledigt.');
  assert.strictEqual(L.deleteToastText('here', 'T', li), 'Aus „A“ entfernt. Weiterhin vorhanden in: B, Meine ToDos, Q.');
  assert.strictEqual(L.deleteToastText('everywhere', 'T', li), '„T“ wurde an allen Stellen gelöscht.');
  assert.strictEqual(L.toastDeleteEverywhere('T'), '„T“ wurde an allen Stellen gelöscht.');
  assert.strictEqual(L.toastUnlinked('T'), 'Verknüpfung gelöst. „T“ ist hier jetzt eine eigene Kopie.');
});

test('M1: alsoInEntries readOnly -> nicht klickbar, Label ohne ". Öffnen", kein openArchive', () => {
  const li = info([CUR(), OTH(), OTH({ refId: 'z', meetingId: 'mZ', meetingTitle: 'Z', archived: true })]);
  const ro = L.alsoInEntries(li, { readOnly: true });
  assert.strictEqual(ro.length, 2);
  ro.forEach(e => { assert.strictEqual(e.nav.clickable, false); assert.strictEqual(e.nav.openArchive, false); assert.ok(!e.ariaLabel.includes('Öffnen')); });
  assert.strictEqual(ro[0].ariaLabel, 'Auch in B');
  assert.strictEqual(ro[1].ariaLabel, 'Auch in Z, Archiv');
  assert.strictEqual(L.alsoInEntries(li)[0].ariaLabel, 'Auch in B. Öffnen');
});

test('M2: Migrationshinweis-Regel und Key je Benutzer', () => {
  assert.strictEqual(L.migrationNoticeKey('anna'), 'linkMigrationNoticeDismissed.anna');
  assert.strictEqual(L.migrationNoticeKey(''), null);
  assert.strictEqual(L.migrationNoticeKey(undefined), null);
  const ok = { supportsLinking: true, loggedIn: true, dismissed: false, hasLinkedItem: true };
  assert.strictEqual(L.shouldShowMigrationNotice(ok), true);
  for (const k of Object.keys(ok)) {
    const bad = Object.assign({}, ok, { [k]: k === 'dismissed' ? true : false });
    assert.strictEqual(L.shouldShowMigrationNotice(bad), false, k);
  }
  assert.strictEqual(L.shouldShowMigrationNotice(null), false);
  assert.strictEqual(L.shouldShowMigrationNotice({}), false);
});

test('Themen-Detail: uniqueLinkedEntries zaehlt verknuepfte Items einmal (Repraesentant = erste nicht archivierte Ablage)', () => {
  const mk = (id, linkId, archived, extra) => ({ id, item: { id, linkInfo: linkId
    ? { id: linkId, linked: true, allDone: false, placements: [pl({ refId: id, isCurrent: true, archived: !!archived }), pl({ refId: id + 'o', meetingId: 'mO' })] }
    : { id: null, linked: false, allDone: false, placements: [pl({ refId: id, isCurrent: true })] } } });
  const e = [mk('a1', 'L1', true), mk('a2', 'L1', false), mk('s', null), mk('b1', 'L2', false), mk('b2', 'L2', false)];
  same(L.uniqueLinkedEntries(e).map(x => x.id), ['a2', 's', 'b1']);
  same(L.uniqueLinkedEntries(null), []);
  same(L.uniqueLinkedEntries([null, 5, {}]).length, 3);
});
