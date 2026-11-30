'use strict';
// Schreib-Operationen des Verlinkungskonzepts (Schnittstelle 9).
//
// Regeln (gelten fuer ALLE Exporte):
// - Jede Operation laeuft in einer eigenen `db.transaction` (verschachtelbar ->
//   Savepoint, wenn ein Aufrufer bereits in einer Transaktion ist).
// - Fachfehler werden als `{ ok:false, status, code, message }` ZURUECKGEGEBEN,
//   technische Fehler werfen. Fachfehler nur VOR dem ersten Schreibvorgang
//   zurueckgeben; entstehen sie danach, wird in der Transaktion eine DomainError
//   geworfen (Rollback!) und ausserhalb in das Fehlerobjekt zurueckuebersetzt
//   (siehe runDomain).
// - Ungueltige Refs: Operationen, die eine adressierte Ablage laden, liefern
//   `NOT_FOUND`; `writeShared`/`replacePlacementRow` (interne Bausteine) werfen
//   TypeError; Listen-Operationen (`detachPlacements`, `classifyForRemoval`)
//   ignorieren ungueltige Refs.
// - `nowIso`: optional; fehlt es (oder ist leer), gilt `new Date().toISOString()`
//   (resolveNow). Ops reichen den aufgeloesten Wert intern weiter.
// - Ownership-/Archiv-Pruefung der adressierten Ablage macht der Aufrufer
//   (Route); ops pruefen sie zusaetzlich defensiv (404).
// - Ausschliesslich parametrisierte Queries; IN-Listen ueber `placeholders(n)`;
//   Tabellennamen nur ueber die Allowlist `tableOf`.
const { placeholders } = require('../http');
const read = require('./read');
const { refKey, validRef, tableOf, newId, MAX_ID_LEN } = require('./refs');

const MODES = new Set(['copy', 'linked']);
const SCOPES = new Set(['here', 'everywhere']);

const MSG = {
  NOT_FOUND: { status: 404, code: 'NOT_FOUND', message: 'Nicht gefunden' },
  TARGET_NOT_FOUND: { status: 404, code: 'TARGET_NOT_FOUND', message: 'Das Ziel existiert nicht mehr oder wurde archiviert.' },
  INVALID_INPUT: { status: 400, code: 'INVALID_INPUT', message: 'Ungültige Eingabe.' },
  INVALID_SCOPE: { status: 400, code: 'INVALID_SCOPE', message: 'Ungültiger Geltungsbereich.' },
  SAME_LOCATION: { status: 400, code: 'SAME_LOCATION', message: 'Das Element liegt bereits hier.' },
  ALREADY_PLACED: { status: 409, code: 'ALREADY_PLACED', message: 'Das Element ist dort bereits vorhanden.' },
  PRIVATE_CONFIRM_REQUIRED: {
    status: 409, code: 'PRIVATE_CONFIRM_REQUIRED',
    message: 'Dieses Element ist privat. Bitte bestätigen, dass es im Meeting sichtbar sein soll.',
  },
  NOT_LINKED: { status: 409, code: 'NOT_LINKED', message: 'Dieses Element ist nicht verknüpft.' },
};
function err(key) { return { ok: false, ...MSG[key] }; }

/** Fachfehler NACH einem Schreibvorgang: bricht die Transaktion ab (Rollback). */
class DomainError extends Error {
  constructor(result) { super(result.code); this.result = result; }
}

/** Fuehrt fn in einer Transaktion aus; DomainError -> zurueckgegebenes Fehlerobjekt. */
function runDomain(db, fn) {
  try {
    return db.transaction(fn)();
  } catch (e) {
    if (e instanceof DomainError) return e.result;
    throw e;
  }
}

/** Einheitlicher Zeit-Default aller Ops. */
function resolveNow(nowIso) {
  return typeof nowIso === 'string' && nowIso ? nowIso : new Date().toISOString();
}

const same = (a, b) => a.refType === b.refType && a.refId === b.refId;

function assertRef(r) {
  if (!validRef(r)) throw new TypeError('links.ops: ungueltiger Ref');
  return { refType: r.refType, refId: r.refId };
}

// ---- Zeilen laden -----------------------------------------------------

/**
 * Zeile der Ablage inkl. Besitzer (nutzergebunden).
 * undefined bei fremd/fehlend/ungueltigem Ref oder fehlender userId.
 */
function loadRow(db, userId, ref) {
  if (!validRef(ref) || typeof userId !== 'string' || !userId) return undefined;
  if (ref.refType === 'topic') {
    return db.prepare(
      `SELECT t.*, m.user_id AS owner_id FROM topics t
         JOIN meetings m ON m.id = t.meeting_id
        WHERE t.id = ? AND m.user_id = ?`
    ).get(ref.refId, userId);
  }
  return db.prepare('SELECT t.*, t.user_id AS owner_id FROM todos t WHERE t.id = ? AND t.user_id = ?')
    .get(ref.refId, userId);
}

function isMeetingArchived(db, meetingId) {
  return !!db.prepare("SELECT 1 FROM archive_state WHERE ref_type = 'meeting' AND ref_id = ?").get(meetingId);
}

function itemRow(db, itemId) {
  return db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
}

/** Ablagen eines Items (geordnet: todos, aktive Meetings, archivierte; Nutzer-gebunden). */
function placements(db, userId, itemId) {
  return read.placementsOf(db, userId, itemId);
}

function itemDoneNow(db, userId, row) {
  if (!row.item_id) return !!row.done;
  const pl = placements(db, userId, row.item_id);
  return pl.length ? read.itemDoneOf(pl) : !!row.done;
}

function anchorOf(db, itemId) {
  const it = itemRow(db, itemId);
  return it ? { refType: it.anchor_ref_type, refId: it.anchor_ref_id } : null;
}

function touchItem(db, itemId, nowIso) {
  db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(nowIso, itemId);
}

function setItemId(db, ref, itemId) {
  db.prepare(`UPDATE ${tableOf(ref)} SET item_id = ? WHERE id = ?`).run(itemId, ref.refId);
}

function toRef(p) { return { refType: p.refType, refId: p.refId }; }

/** Neuer Anker = erste verbleibende Ablage (Ordnung: todos, aktive, archivierte; I5). */
function pickAnchor(candidates) { return candidates[0] || null; }

function deleteRow(db, ref) {
  db.prepare(`DELETE FROM ${tableOf(ref)} WHERE id = ?`).run(ref.refId);
}

// ---- writeShared ------------------------------------------------------

// field -> { col, clearable (null loescht), toDb }
const SHARED_COLUMNS = {
  title: { col: 'title', clearable: false, toDb: (v) => v },
  description: { col: 'description', clearable: false, toDb: (v) => v },
  snoozedUntil: { col: 'snoozed_until', clearable: true, toDb: (v) => v || '' },
  dueDate: { col: 'due_date', clearable: true, toDb: (v) => v || '' },
  isPrivate: { col: 'is_private', clearable: false, toDb: (v) => (v ? 1 : 0) },
};

/**
 * Einziger Schreibpfad fuer gemeinsame Skalarfelder (I7): schreibt den Patch
 * identisch an ALLE Ablagen des Items (auch archivierte) und setzt `updated_at`.
 * Werte muessen vom Aufrufer bereits validiert/bereinigt sein. null loescht nur
 * die Datumsfelder. Ungueltiger Ref -> TypeError.
 */
function writeShared(db, { ref, patch, nowIso }) {
  const r = assertRef(ref);
  const now = resolveNow(nowIso);
  return db.transaction(() => {
    // Besitzer der Ausgangszeile (topics ueber meetings.user_id, todos direkt).
    // Defense in Depth: Ziel-Zeilen werden auf DIESEN Besitzer begrenzt, so dass
    // ein manipuliertes (nutzeruebergreifend geteiltes) item_id nie fremde Zeilen beschreibt.
    const row = r.refType === 'topic'
      ? db.prepare('SELECT t.id AS id, t.item_id AS item_id, m.user_id AS owner FROM topics t JOIN meetings m ON m.id = t.meeting_id WHERE t.id = ?').get(r.refId)
      : db.prepare('SELECT id, item_id, user_id AS owner FROM todos WHERE id = ?').get(r.refId);
    if (!row) return { refs: [] };
    const targets = row.item_id
      ? [
        ...db.prepare('SELECT t.id AS id FROM topics t JOIN meetings m ON m.id = t.meeting_id WHERE t.item_id = ? AND m.user_id = ?').all(row.item_id, row.owner).map((x) => ({ refType: 'topic', refId: x.id })),
        ...db.prepare('SELECT id FROM todos WHERE item_id = ? AND user_id = ?').all(row.item_id, row.owner).map((x) => ({ refType: 'todo', refId: x.id })),
      ]
      : [r];
    const sets = [];
    const vals = [];
    for (const [field, def] of Object.entries(SHARED_COLUMNS)) {
      const v = patch ? patch[field] : undefined;
      if (v !== undefined && (v !== null || def.clearable)) {
        sets.push(`${def.col} = ?`);
        vals.push(def.toDb(v));
      }
    }
    sets.push('updated_at = ?');
    vals.push(now);
    for (const t of targets) {
      db.prepare(`UPDATE ${tableOf(t)} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, t.refId);
    }
    if (row.item_id) touchItem(db, row.item_id, now);
    return { refs: targets };
  })();
}

// ---- Eingabe-Validierung (von createPlacement UND Route genutzt) --------

/**
 * Formale Pruefung von mode/target/confirmPrivate (Schnittstelle 2, Schritt 6).
 * confirmPrivate: nur boolean oder fehlend (undefined); null ist ungueltig.
 * Liefert { ok:true, mode, target (bereinigt), confirmPrivate:boolean } oder
 * { ok:false } (-> INVALID_INPUT).
 */
function parseCreateInput({ mode, target, confirmPrivate } = {}) {
  if (!MODES.has(mode)) return { ok: false };
  if (confirmPrivate !== undefined && typeof confirmPrivate !== 'boolean') return { ok: false };
  if (!target || typeof target !== 'object') return { ok: false };
  let clean;
  if (target.type === 'todos') clean = { type: 'todos' };
  else if (target.type === 'meeting' && typeof target.meetingId === 'string' &&
    target.meetingId.length > 0 && target.meetingId.length <= MAX_ID_LEN) {
    clean = { type: 'meeting', meetingId: target.meetingId };
  } else return { ok: false };
  return { ok: true, mode, target: clean, confirmPrivate: confirmPrivate === true };
}

// ---- createPlacement --------------------------------------------------

function insertPlacementRow(db, { userId, target, src, nowIso, linked, itemId }) {
  const snoozed = linked ? (src.snoozed_until || '') : '';
  const id = newId();
  if (target.type === 'meeting') {
    const sort = db.prepare('SELECT COALESCE(MAX(sort_order),-1) AS m FROM topics WHERE meeting_id = ?')
      .get(target.meetingId).m + 1;
    db.prepare(
      `INSERT INTO topics(id, meeting_id, title, description, done, result, result_date, snoozed_until,
                          due_date, is_private, sort_order, created_at, updated_at, completed_at, item_id)
       VALUES (?,?,?,?,0,'','',?,?,?,?,?,?,'',?)`
    ).run(id, target.meetingId, src.title, src.description, snoozed,
      src.due_date || '', src.is_private ? 1 : 0, sort, nowIso, nowIso, itemId);
    return { refType: 'topic', refId: id };
  }
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order),-1) AS m FROM todos WHERE user_id = ?')
    .get(userId).m + 1;
  db.prepare(
    `INSERT INTO todos(id, user_id, title, description, done, result, result_date, snoozed_until,
                       due_date, is_private, sort_order, created_at, updated_at, completed_at, item_id)
     VALUES (?,?,?,?,0,'','',?,?,?,?,?,?,'',?)`
  ).run(id, userId, src.title, src.description, snoozed,
    src.due_date || '', src.is_private ? 1 : 0, sort, nowIso, nowIso, itemId);
  return { refType: 'todo', refId: id };
}

/**
 * Verlinken/Kopieren (Schnittstelle 2). Ungueltige/fremde Quelle -> NOT_FOUND.
 * Fachfehler erst nach allen Pruefungen und VOR dem ersten Schreibvorgang.
 */
function createPlacement(db, { userId, source, mode, target, confirmPrivate, nowIso, childOps }) {
  const now = resolveNow(nowIso);
  return db.transaction(() => {
    const src = loadRow(db, userId, source);
    if (!src) return err('NOT_FOUND');
    const sourceRef = assertRef(source);

    const input = parseCreateInput({ mode, target, confirmPrivate });
    if (!input.ok) return err('INVALID_INPUT');
    const tgt = input.target;
    if (tgt.type === 'meeting') {
      const m = db.prepare('SELECT id FROM meetings WHERE id = ? AND user_id = ?').get(tgt.meetingId, userId);
      if (!m || isMeetingArchived(db, tgt.meetingId)) return err('TARGET_NOT_FOUND');
    }
    // Ziel = Ort der Quell-Ablage
    if ((tgt.type === 'todos' && sourceRef.refType === 'todo') ||
        (tgt.type === 'meeting' && sourceRef.refType === 'topic' && src.meeting_id === tgt.meetingId)) {
      return err('SAME_LOCATION');
    }
    // Item hat am Ziel bereits eine Ablage (beide Modi)
    if (src.item_id) {
      const hit = placements(db, userId, src.item_id).some((p) =>
        tgt.type === 'todos' ? p.refType === 'todo' : (p.refType === 'topic' && p.meetingId === tgt.meetingId));
      if (hit) return err('ALREADY_PLACED');
    }
    if (src.is_private && tgt.type === 'meeting' && !input.confirmPrivate) {
      return err('PRIVATE_CONFIRM_REQUIRED');
    }

    const itemDoneBefore = itemDoneNow(db, userId, src);

    if (input.mode === 'copy') {
      const newRef = insertPlacementRow(db, { userId, target: tgt, src, nowIso: now, linked: false, itemId: null });
      const anchorRef = read.canonicalRef(db, sourceRef, userId);
      childOps.copyForCopy(db, userId, anchorRef, newRef, now);
      return { ok: true, newRef, sourceRef, anchorRef, itemDoneBefore, itemDoneAfter: itemDoneBefore };
    }

    // linked
    let itemId = src.item_id;
    if (!itemId) {
      itemId = newId();
      db.prepare('INSERT INTO items(id, user_id, anchor_ref_type, anchor_ref_id, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(itemId, userId, sourceRef.refType, sourceRef.refId, now, now);
      setItemId(db, sourceRef, itemId);
    } else {
      touchItem(db, itemId, now);
    }
    const newRef = insertPlacementRow(db, { userId, target: tgt, src, nowIso: now, linked: true, itemId });
    return {
      ok: true, newRef, sourceRef, anchorRef: anchorOf(db, itemId),
      itemDoneBefore, itemDoneAfter: read.itemDoneOf(placements(db, userId, itemId)),
    };
  })();
}

// Intern austauschbar fuer Tests (Fachfehler NACH Schreibvorgang in applyUpdate).
const impl = { createPlacement };

// ---- applyUpdate ------------------------------------------------------

/**
 * Bearbeiten/Erledigen (Schnittstelle 3). Ungueltiger/fremder Ref -> NOT_FOUND,
 * ungueltiger scope -> INVALID_SCOPE (beides vor dem ersten Schreibvorgang).
 * Ein Fachfehler des Legacy-isTodo-Pfads NACH den Schreibvorgaengen rollt alles
 * zurueck und wird als Fehlerobjekt zurueckgegeben.
 */
function applyUpdate(db, { userId, ref, shared, state, scope, legacyIsTodo, nowIso, childOps }) {
  const now = resolveNow(nowIso);
  return runDomain(db, () => {
    const row = loadRow(db, userId, ref);
    if (!row) return err('NOT_FOUND');
    const r = assertRef(ref);
    const effScope = scope === undefined || scope === null ? 'here' : scope;
    if (!SCOPES.has(effScope)) return err('INVALID_SCOPE');

    const itemDoneBefore = itemDoneNow(db, userId, row);
    const sh = shared || {};
    const st = state || {};
    const changed = new Map();
    const mark = (x) => changed.set(refKey(x), toRef(x));

    // 1) gemeinsame Felder an alle Ablagen
    const descriptionChanged = sh.description !== undefined && sh.description !== null &&
      sh.description !== row.description;
    writeShared(db, { ref: r, patch: sh, nowIso: now }).refs.forEach(mark);

    // 2) Status je Ablage bzw. an allen nicht archivierten Ablagen
    const hasState = [st.done, st.result, st.resultDate].some((v) => v !== undefined && v !== null);
    if (hasState) {
      let targets = [r];
      if (row.item_id && effScope === 'everywhere') {
        targets = placements(db, userId, row.item_id).filter((p) => !p.archived).map(toRef);
        if (!targets.some((t) => same(t, r))) targets.push(r);
      }
      const sets = [];
      const vals = [];
      if (st.done !== undefined && st.done !== null) { sets.push('done = ?'); vals.push(st.done ? 1 : 0); }
      if (st.result !== undefined && st.result !== null) { sets.push('result = ?'); vals.push(String(st.result)); }
      if (st.resultDate !== undefined && st.resultDate !== null) { sets.push('result_date = ?'); vals.push(String(st.resultDate)); }
      for (const t of targets) {
        db.prepare(`UPDATE ${tableOf(t)} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, t.refId);
        mark(t);
      }
    }

    // 3) Legacy isTodo:true -> verlinken nach Meine ToDos (idempotent)
    if (legacyIsTodo === true && r.refType === 'topic') {
      const already = row.item_id &&
        placements(db, userId, row.item_id).some((p) => p.refType === 'todo');
      if (!already) {
        const res = impl.createPlacement(db, {
          userId, source: r, mode: 'linked', target: { type: 'todos' },
          confirmPrivate: false, nowIso: now, childOps,
        });
        if (res.ok) mark(res.newRef);
        else if (res.code !== 'ALREADY_PLACED') throw new DomainError(res); // Rollback
      }
    }

    const after = loadRow(db, userId, r);
    const anchorRef = read.canonicalRef(db, r, userId);
    const anchorRow = loadRow(db, userId, anchorRef) || after;
    return {
      ok: true,
      changedRefs: [...changed.values()],
      descriptionChanged,
      anchorRef,
      anchorTitle: anchorRow ? anchorRow.title : '',
      itemDoneBefore,
      itemDoneAfter: itemDoneNow(db, userId, after),
    };
  });
}

/**
 * Re-Anchoring (einzige Stelle): haengt die Kind-Daten von `from` auf `to` um
 * und setzt den Anker des Items (`to` muss eine Ablage des Items bleiben).
 */
function setAnchor(db, userId, itemId, from, to, now, childOps) {
  childOps.retarget(db, userId, from, to);
  db.prepare('UPDATE items SET anchor_ref_type = ?, anchor_ref_id = ?, updated_at = ? WHERE id = ?')
    .run(to.refType, to.refId, now, itemId);
}

// ---- Ablage(n) verlassen: gemeinsamer Kern ------------------------------

/**
 * Gemeinsamer Kern von removePlacement/unlinkPlacement/detachPlacements: die
 * Ablagen `leaving` verlassen ein Item, von dem mindestens eine Ablage
 * (`remaining` = placements ohne leaving, nicht leer) bleibt.
 *  - War der Anker unter `leaving`: Kind-Daten wandern auf die erste verbleibende
 *    Ablage (Re-Anchoring, I5/I6), der Anker wird neu gesetzt.
 *  - healStray: Kind-Daten, die an einer verlassenden NICHT-Anker-Ablage haengen
 *    (verirrt, I6), werden zum (neuen) Anker zusammengefuehrt statt verloren.
 *    Alle Aufrufer uebergeben true; false ist fuer Aufrufer gedacht, die die
 *    Daten der verlassenden Zeile bewusst behalten (derzeit keiner). Beim
 *    Loesen (unlink) entsteht dadurch kein Verlust der Kopie: die Kopie holt
 *    sich danach nur Zuweisungen + Topic-Zuordnungen vom Anker (Story 2).
 *  - Danach: <= 1 verbleibende Ablage -> Item aufloesen (item_id NULL, items-Zeile
 *    weg), sonst items.updated_at.
 * Die Zeilen von `leaving` loescht/aendert der Aufrufer selbst.
 * @returns {{ newAnchor: Ref, dissolved: boolean }}
 */
function leaveItem(db, { userId, itemId, placements: all, leaving, now, childOps, healStray }) {
  const leaveKeys = new Set(leaving.map(refKey));
  const remaining = all.filter((p) => !leaveKeys.has(refKey(p)));
  if (!remaining.length) throw new Error('links.ops: leaveItem ohne verbleibende Ablage');
  const oldAnchor = anchorOf(db, itemId) || toRef(all[0]);
  let newAnchor = oldAnchor;
  if (leaveKeys.has(refKey(oldAnchor))) {
    newAnchor = toRef(pickAnchor(remaining));
    setAnchor(db, userId, itemId, oldAnchor, newAnchor, now, childOps);
  }
  if (healStray) {
    for (const x of leaving) {
      if (!same(x, oldAnchor)) childOps.retarget(db, userId, x, newAnchor);
    }
  }
  const dissolved = remaining.length <= 1;
  if (dissolved) {
    for (const p of remaining) setItemId(db, p, null);
    db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
  } else {
    touchItem(db, itemId, now);
  }
  return { newAnchor, dissolved };
}

// ---- removePlacement --------------------------------------------------

/**
 * Loeschen/Nur hier entfernen (Schnittstelle 4). Ungueltiger/fremder Ref ->
 * NOT_FOUND; ungueltiger scope -> INVALID_SCOPE. Beim vollstaendigen Loeschen
 * (eigenstaendig / everywhere) ist `anchorRef` null und
 * `itemDoneAfter = itemDoneBefore` (Item existiert nicht mehr).
 */
function removePlacement(db, { userId, ref, scope, nowIso, childOps }) {
  const now = resolveNow(nowIso);
  return db.transaction(() => {
    const effScope = scope === undefined || scope === null ? 'here' : scope;
    if (!SCOPES.has(effScope)) return err('INVALID_SCOPE');
    const row = loadRow(db, userId, ref);
    if (!row) return err('NOT_FOUND');
    const r = assertRef(ref);

    const itemId = row.item_id;
    const pl = itemId ? placements(db, userId, itemId) : [];
    const itemDoneBefore = itemDoneNow(db, userId, row);

    // eigenstaendig (oder defektes Item) ODER "ueberall": komplettes Loeschen inkl. Kind-Daten
    if (!itemId || pl.length < 2 || effScope === 'everywhere') {
      const all = pl.length ? pl.map(toRef) : [r];
      if (!all.some((x) => same(x, r))) all.push(r);
      const { storedFiles } = childOps.deleteAll(db, userId, all);
      all.forEach((x) => deleteRow(db, x));
      if (itemId) db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
      return {
        ok: true, itemDeleted: true, removedRefs: all, remainingRef: null,
        storedFiles: storedFiles || [], anchorRef: null, itemDoneBefore, itemDoneAfter: itemDoneBefore,
      };
    }

    // verknuepft + "nur hier"
    const { newAnchor } = leaveItem(db, {
      userId, itemId, placements: pl, leaving: [r], now, childOps, healStray: true,
    });
    deleteRow(db, r);
    const remaining = pl.filter((p) => !same(p, r));
    return {
      ok: true, itemDeleted: false, removedRefs: [r], remainingRef: toRef(remaining[0]),
      storedFiles: [], anchorRef: newAnchor,
      itemDoneBefore, itemDoneAfter: read.itemDoneOf(remaining),
    };
  })();
}

// ---- unlinkPlacement --------------------------------------------------

/**
 * Verknuepfung loesen (Schnittstelle 5). Ungueltiger/fremder Ref -> NOT_FOUND,
 * nicht verknuepft -> NOT_LINKED.
 */
function unlinkPlacement(db, { userId, ref, nowIso, childOps }) {
  const now = resolveNow(nowIso);
  return db.transaction(() => {
    const row = loadRow(db, userId, ref);
    if (!row) return err('NOT_FOUND');
    const r = assertRef(ref);
    if (!row.item_id) return err('NOT_LINKED');
    const itemId = row.item_id;
    const pl = placements(db, userId, itemId);
    if (pl.length < 2) return err('NOT_LINKED');
    const itemDoneBefore = read.itemDoneOf(pl);

    const { newAnchor } = leaveItem(db, {
      userId, itemId, placements: pl, leaving: [r], now, childOps, healStray: true,
    });
    // Kopierumfang wie "Kopieren": Topic-Zuweisungen + Ansprechpartner vom Item
    childOps.copyForCopy(db, userId, newAnchor, r, now);
    db.prepare(
      `UPDATE ${tableOf(r)} SET item_id = NULL, done = 0, result = '', result_date = '',
              snoozed_until = '', completed_at = '', updated_at = ? WHERE id = ?`
    ).run(now, r.refId);

    const remaining = pl.filter((p) => !same(p, r));
    return {
      ok: true, ref: r, remainingRef: toRef(remaining[0]), anchorRef: newAnchor,
      itemDoneBefore, itemDoneAfter: read.itemDoneOf(remaining),
    };
  })();
}

// ---- detach / classify ------------------------------------------------

/**
 * Gruppiert Refs nach Item (ungueltige/doppelte Refs werden ignoriert).
 * Liefert { standalone:[Ref], groups:[{itemId, userId, all:[Placement],
 * removed:[Ref], remaining:[Placement]}] }.
 */
function planRemoval(db, refs) {
  const list = [];
  const seen = new Set();
  for (const x of Array.isArray(refs) ? refs : []) {
    if (!validRef(x) || seen.has(refKey(x))) continue;
    seen.add(refKey(x));
    list.push({ refType: x.refType, refId: x.refId });
  }
  const itemOf = new Map();
  for (const type of ['topic', 'todo']) {
    const ids = list.filter((x) => x.refType === type).map((x) => x.refId);
    if (!ids.length) continue;
    for (const row of db.prepare(
      `SELECT id, item_id FROM ${tableOf({ refType: type })} WHERE id IN (${placeholders(ids.length)})`
    ).all(...ids)) itemOf.set(`${type}:${row.id}`, row.item_id);
  }
  const standalone = [];
  const byItem = new Map();
  for (const x of list) {
    const itemId = itemOf.get(refKey(x));
    if (!itemId) { standalone.push(x); continue; }
    if (!byItem.has(itemId)) byItem.set(itemId, []);
    byItem.get(itemId).push(x);
  }
  const groups = [];
  for (const [itemId, removed] of byItem) {
    const it = itemRow(db, itemId);
    if (!it) { standalone.push(...removed); continue; } // dangling item_id
    const all = placements(db, it.user_id, itemId);
    const rk = new Set(removed.map(refKey));
    groups.push({
      itemId, userId: it.user_id, all, removed,
      remaining: all.filter((p) => !rk.has(refKey(p))),
    });
  }
  return { standalone, groups };
}

/** Read-only. Ungueltige Refs werden ignoriert. */
function classifyForRemoval(db, refs) {
  const { standalone, groups } = planRemoval(db, refs);
  const orphanRefs = [...standalone];
  const linkedRefs = [];
  for (const g of groups) {
    if (g.remaining.length === 0) orphanRefs.push(...g.removed);
    else linkedRefs.push(...g.removed);
  }
  return { orphanRefs, linkedRefs };
}

/** Ungueltige Refs werden ignoriert. Die Zeilen loescht der Aufrufer danach. */
function detachPlacements(db, refs, { childOps, nowIso } = {}) {
  const now = resolveNow(nowIso);
  return db.transaction(() => {
    const { standalone, groups } = planRemoval(db, refs);
    const orphanRefs = [...standalone];
    // Items, deren "insgesamt erledigt" sich durch das Entfernen aendert: der
    // Aufrufer synchronisiert completed_at (momentum.syncItemCompletion).
    const completionChanges = [];
    for (const g of groups) {
      if (g.remaining.length === 0) {
        // Item verschwindet komplett: Aufrufer loescht Kind-Daten aller Zeilen
        orphanRefs.push(...g.removed);
        db.prepare('DELETE FROM items WHERE id = ?').run(g.itemId);
        continue;
      }
      const doneBefore = read.itemDoneOf(g.all);
      const doneAfter = read.itemDoneOf(g.remaining);
      const { newAnchor } = leaveItem(db, {
        userId: g.userId, itemId: g.itemId, placements: g.all, leaving: g.removed,
        now, childOps, healStray: true,
      });
      if (doneBefore !== doneAfter) completionChanges.push({ anchorRef: newAnchor, done: doneAfter });
    }
    return { orphanRefs, completionChanges };
  })();
}

/**
 * I5: Anker aus einem (zu archivierenden) Meeting auf eine aktive Ablage
 * umhaengen. Leere/ungueltige meetingId -> { reanchored: 0 }.
 */
function reanchorAwayFromMeeting(db, meetingId, { childOps, nowIso } = {}) {
  const now = resolveNow(nowIso);
  return db.transaction(() => {
    if (typeof meetingId !== 'string' || !meetingId) return { reanchored: 0 };
    const items = db.prepare(
      `SELECT i.* FROM items i
        WHERE i.anchor_ref_type = 'topic'
          AND i.anchor_ref_id IN (SELECT id FROM topics WHERE meeting_id = ?)`
    ).all(meetingId);
    let reanchored = 0;
    for (const it of items) {
      const pl = placements(db, it.user_id, it.id);
      // Das Meeting gilt als archiviert, auch wenn archive_state noch fehlt.
      const next = pl.find((p) => !p.archived && !(p.refType === 'topic' && p.meetingId === meetingId));
      if (!next) continue; // alle Ablagen archiviert -> Anker bleibt (I5 greift nicht)
      const oldAnchor = { refType: it.anchor_ref_type, refId: it.anchor_ref_id };
      setAnchor(db, it.user_id, it.id, oldAnchor, toRef(next), now, childOps);
      reanchored++;
    }
    return { reanchored };
  })();
}

/**
 * Verschieben-Umwandlung: `newRef` (bereits eingefuegt, noch ohne item_id)
 * uebernimmt die Item-Zugehoerigkeit von `oldRef` (die der Aufrufer gleich
 * loescht). Gemeinsame Kind-Daten werden VORHER auf eine andere Ablage (bzw. den
 * Anker) gesichert, damit das Loeschen der alten Zeile sie nie trifft.
 * Ungueltige Refs -> TypeError.
 */
function replacePlacementRow(db, { oldRef, newRef, childOps, nowIso }) {
  const now = resolveNow(nowIso);
  db.transaction(() => {
    const o = assertRef(oldRef);
    const n = assertRef(newRef);
    const old = db.prepare(`SELECT item_id FROM ${tableOf(o)} WHERE id = ?`).get(o.refId);
    if (!old || !old.item_id) return; // eigenstaendig: nichts zu sichern
    const itemId = old.item_id;
    const it = itemRow(db, itemId);
    if (!it) return;
    const anchor = { refType: it.anchor_ref_type, refId: it.anchor_ref_id };
    const pl = placements(db, it.user_id, itemId); // enthaelt n noch nicht
    if (same(anchor, o)) {
      const other = pickAnchor(pl.filter((p) => !same(p, o)));
      if (!other) throw new Error('links.ops: Item ohne weitere Ablage');
      setAnchor(db, it.user_id, itemId, o, toRef(other), now, childOps);
    } else {
      childOps.retarget(db, it.user_id, o, anchor); // verirrte Daten zum Anker
    }
    // Erst verlaesst die alte Zeile das Item, dann tritt die neue ein; so belegen
    // nie zwei Zeilen gleichzeitig denselben Ort (I2/I3).
    setItemId(db, o, null);
    setItemId(db, n, itemId);
    touchItem(db, itemId, now);
  })();
}

module.exports = {
  createPlacement, applyUpdate, removePlacement, unlinkPlacement, writeShared,
  detachPlacements, reanchorAwayFromMeeting, replacePlacementRow, classifyForRemoval,
  // Wiederverwendung durch routes.js
  loadRow, parseCreateInput,
  // Einheitlicher Fehlertext fuer privat -> Meeting (auch POST /todos/:id/move).
  PRIVATE_CONFIRM_REQUIRED_ERROR: MSG.PRIVATE_CONFIRM_REQUIRED,
};

// Nur fuer Tests (bewusst nicht Teil des exportierten Namensraums in index.js).
module.exports._impl = impl;
