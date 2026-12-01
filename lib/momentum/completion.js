'use strict';
// Schreibseite von "Sichtbarer Fortschritt": wird vom Wiring-Paket (M2) aus
// den BESTEHENDEN Routen `PUT /todos/:id` und `PUT /meetings/:mid/topics/:tid`
// aufgerufen, GENAU DANN wenn das jeweilige `done`-Flag sich ändert (der
// Aufrufer prüft das selbst, analog zum bestehenden `descriptionChanged`-
// Muster in server.js).
//
// Verantwortlichkeiten:
// 1) `completed_at` auf dem betroffenen Todo/Thema pflegen (gesetzt beim
//    Abschließen, geleert beim Wiedereröffnen).
// 2) Beim Abschließen (nicht beim Wiedereröffnen) Meilensteine erkennen und
//    in `momentum_milestones` protokollieren, damit die Wochen-Rückblick-
//    Karte sie später (auch nachträglich) auflisten kann.
//
// Greift bewusst per Roh-SQL direkt auf `contact_assignments`/`contacts` zu
// (keine `require('../contacts/...')`-Abhängigkeit) - identisches Muster zu
// anderen lib/-Modulen, die fremde Tabellen lesen, ohne das fremde Modul als
// JS-Abhängigkeit einzubinden (siehe Architektur-Konventionen).
const { genId } = require('./schema');
const { itemOpenSql } = require('../links/sql');

function nowIsoOf(now) {
  return now instanceof Date ? now.toISOString() : now;
}

function recordMilestone(db, userId, kind, refId, name, occurredAt) {
  db.prepare('INSERT INTO momentum_milestones(id,user_id,kind,ref_id,name,occurred_at) VALUES (?,?,?,?,?,?)')
    .run(genId(), userId, kind, refId, name, occurredAt);
}

// Liefert die Kontakte, für die GENAU JETZT (nach dem Setzen von done=1 auf
// refType/refId) keine offenen zugewiesenen Todos/Themen mehr existieren.
// Läuft NACH dem UPDATE, das den aktuellen Aufruf ausgelöst hat - dadurch ist
// kein Vorher/Nachher-Vergleich nötig: "aktuell nichts mehr offen" bedeutet
// automatisch "dieser Aufruf war der letzte, der es geschlossen hat" (siehe
// domain_momentum.md).
function fullyCompletedContactsFor(db, refType, refId, { itemLevel = false } = {}) {
  const assignedContacts = db.prepare(`
    SELECT ca.contact_id AS id, c.name AS name
    FROM contact_assignments ca
    JOIN contacts c ON c.id = ca.contact_id
    WHERE ca.ref_type = ? AND ca.ref_id = ?
  `).all(refType, refId);

  // Verlinkungskonzept: "offen" ist Item-Ebene (itemOpenSql), nicht Ablage-
  // Ebene. Zuweisungen haengen am Anker-Ref, daher zaehlt jedes Item genau
  // einmal. Ohne Opt-in (`itemLevel !== true`): bisheriges `done = 0`.
  const linked = itemLevel === true;
  const todoOpen = linked ? itemOpenSql('t', 'todo') : 't.done = 0';
  const topicOpen = linked ? itemOpenSql('tp', 'topic') : 'tp.done = 0';
  const stillOpen = db.prepare(`
    SELECT 1 FROM contact_assignments ca
    JOIN todos t ON ca.ref_type = 'todo' AND t.id = ca.ref_id
    WHERE ca.contact_id = ? AND ${todoOpen}
    UNION
    SELECT 1 FROM contact_assignments ca
    JOIN topics tp ON ca.ref_type = 'topic' AND tp.id = ca.ref_id
    WHERE ca.contact_id = ? AND ${topicOpen}
    LIMIT 1
  `);

  return assignedContacts.filter((c) => !stillOpen.get(c.id, c.id));
}

// @param {object} args
// @param {string} args.todoId
// @param {string} args.userId
// @param {boolean} args.done - der NEUE Wert (nach der Änderung)
// @param {Date|string} args.now
// @returns {{milestones: Array<{type:'contact', id:string, name:string}>}}
function applyTodoDoneChange(db, { todoId, userId, done, now, itemLevel = false }) {
  const nowIso = nowIsoOf(now);
  db.prepare('UPDATE todos SET completed_at=? WHERE id=? AND user_id=?')
    .run(done ? nowIso : '', todoId, userId);

  if (!done) return { milestones: [] };

  const contacts = fullyCompletedContactsFor(db, 'todo', todoId, { itemLevel });
  const milestones = contacts.map((c) => ({ type: 'contact', id: c.id, name: c.name }));
  for (const m of milestones) recordMilestone(db, userId, 'contact', m.id, m.name, nowIso);
  return { milestones };
}

// @param {object} args
// @param {string} args.topicId
// @param {string} args.userId
// @param {boolean} args.done - der NEUE Wert (nach der Änderung)
// @param {string} args.topicTitle
// @param {Date|string} args.now
// @returns {{milestones: Array<{type:'topic'|'contact', id:string, name:string}>}}
function applyTopicDoneChange(db, { topicId, userId, done, topicTitle, now, itemLevel = false }) {
  const nowIso = nowIsoOf(now);
  db.prepare('UPDATE topics SET completed_at=? WHERE id=?')
    .run(done ? nowIso : '', topicId);

  if (!done) return { milestones: [] };

  const milestones = [{ type: 'topic', id: topicId, name: topicTitle }];
  recordMilestone(db, userId, 'topic', topicId, topicTitle, nowIso);

  const contacts = fullyCompletedContactsFor(db, 'topic', topicId, { itemLevel });
  for (const c of contacts) {
    milestones.push({ type: 'contact', id: c.id, name: c.name });
    recordMilestone(db, userId, 'contact', c.id, c.name, nowIso);
  }
  return { milestones };
}

const REF_TABLE = { topic: 'topics', todo: 'todos' };

function validRef(r) {
  return !!r && Object.prototype.hasOwnProperty.call(REF_TABLE, r.refType) &&
    typeof r.refId === 'string' && r.refId.length > 0 && r.refId.length <= 100;
}

// Verlinkungskonzept: setzt/leert completed_at am ANKER eines Items
// ("Zeitpunkt, an dem das Item insgesamt erledigt wurde"), OHNE Meilenstein.
// `done` ist der Item-Status (allDone). Liefert true, wenn eine Zeile
// betroffen war. Die Tabelle stammt aus einer festen Allowlist.
function syncItemCompletion(db, { anchorRef, done, now }) {
  if (!validRef(anchorRef)) return false;
  if (done && (now === undefined || now === null)) throw new TypeError('syncItemCompletion: now ist bei done=true erforderlich');
  const completedAt = done ? nowIsoOf(now) : '';
  const table = REF_TABLE[anchorRef.refType];
  const res = db.prepare(`UPDATE ${table} SET completed_at=? WHERE id=?`)
    .run(completedAt, anchorRef.refId);
  return res.changes > 0;
}

// Beim Re-Anchoring: der Erledigt-Zeitpunkt wandert vom alten zum neuen
// Anker (Nicht-Anker-Zeilen haben completed_at = '').
function transferCompletion(db, from, to) {
  if (!validRef(from) || !validRef(to)) return { transferred: false };
  if (from.refType === to.refType && from.refId === to.refId) return { transferred: false };
  // Eigene Transaktion (verschachtelbar: better-sqlite3 nutzt Savepoints).
  return db.transaction(() => {
    const src = db.prepare(`SELECT completed_at AS c FROM ${REF_TABLE[from.refType]} WHERE id=?`).get(from.refId);
    const value = src && src.c ? src.c : '';
    if (!value) return { transferred: false };
    db.prepare(`UPDATE ${REF_TABLE[to.refType]} SET completed_at=? WHERE id=?`).run(value, to.refId);
    db.prepare(`UPDATE ${REF_TABLE[from.refType]} SET completed_at='' WHERE id=?`).run(from.refId);
    return { transferred: true };
  })();
}

module.exports = { applyTodoDoneChange, applyTopicDoneChange, syncItemCompletion, transferCompletion };
