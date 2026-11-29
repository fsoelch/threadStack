'use strict';
// Schreib-Operationen des Verlinkungskonzepts (Schnittstelle 9).
//
// Jede Operation laeuft in einer eigenen `db.transaction` (verschachtelbar ->
// Savepoint, wenn ein Aufrufer bereits in einer Transaktion ist). Fachliche
// Fehler werden als `{ ok:false, status, code, message }` ZURUECKGEGEBEN,
// technische Fehler werfen. Ownership-/Archiv-Pruefung der adressierten Ablage
// macht der Aufrufer (Route); ops pruefen sie zusaetzlich defensiv (404).
// Ausschliesslich parametrisierte Queries; IN-Listen ueber `placeholders(n)`.
const crypto = require('crypto');
const { placeholders } = require('../http');
const read = require('./read');

const REF_TYPES = new Set(['topic', 'todo']);
const MODES = new Set(['copy', 'linked']);
const SCOPES = new Set(['here', 'everywhere']);
const MAX_ID_LEN = 100;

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

// Gleiches Format wie uid() in server.js.
function newId() {
  return Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

const key = (r) => `${r.refType}:${r.refId}`;
const same = (a, b) => a.refType === b.refType && a.refId === b.refId;

function validRef(r) {
  return !!r && REF_TYPES.has(r.refType) && typeof r.refId === 'string' &&
    r.refId.length > 0 && r.refId.length <= MAX_ID_LEN;
}
function assertRef(r) {
  if (!validRef(r)) throw new TypeError('links.ops: ungueltiger Ref');
  return { refType: r.refType, refId: r.refId };
}

// ---- Zeilen laden -----------------------------------------------------

/** Zeile der Ablage inkl. Besitzer (nutzergebunden). undefined bei fremd/fehlend. */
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

function itemDoneNow(db, userId, row, ref) {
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
  const table = ref.refType === 'topic' ? 'topics' : 'todos';
  db.prepare(`UPDATE ${table} SET item_id = ? WHERE id = ?`).run(itemId, ref.refId);
}

/** I1: Item mit <= 1 Ablage wird aufgeloest (item_id := NULL, items-Zeile weg). */
function dissolveItem(db, itemId, remaining) {
  for (const p of remaining) setItemId(db, p, null);
  db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
}

/** Erster Kandidat (Ordnung: todos, aktive, archivierte) ausserhalb von `exclude`. */
function pickAnchor(pl, excludeKeys) {
  return pl.find((p) => !excludeKeys.has(key(p))) || null;
}

function toRef(p) { return { refType: p.refType, refId: p.refId }; }

// ---- writeShared ------------------------------------------------------

const SHARED_COLUMNS = {
  title: 'title',
  description: 'description',
  snoozedUntil: 'snoozed_until',
  dueDate: 'due_date',
  isPrivate: 'is_private',
};

function sharedValue(field, v) {
  if (field === 'isPrivate') return v ? 1 : 0;
  if (field === 'snoozedUntil' || field === 'dueDate') return v || '';
  return v;
}

/**
 * Einziger Schreibpfad fuer gemeinsame Skalarfelder (I7): schreibt den Patch
 * identisch an ALLE Ablagen des Items (auch archivierte) und setzt `updated_at`.
 * Werte muessen vom Aufrufer bereits validiert/bereinigt sein.
 */
function writeShared(db, { ref, patch, nowIso }) {
  const r = assertRef(ref);
  return db.transaction(() => {
    const table = r.refType === 'topic' ? 'topics' : 'todos';
    const row = db.prepare(`SELECT id, item_id FROM ${table} WHERE id = ?`).get(r.refId);
    if (!row) return { refs: [] };
    const targets = row.item_id
      ? [
        ...db.prepare('SELECT id FROM topics WHERE item_id = ?').all(row.item_id).map((x) => ({ refType: 'topic', refId: x.id })),
        ...db.prepare('SELECT id FROM todos WHERE item_id = ?').all(row.item_id).map((x) => ({ refType: 'todo', refId: x.id })),
      ]
      : [r];
    const sets = [];
    const vals = [];
    for (const field of Object.keys(SHARED_COLUMNS)) {
      const v = patch ? patch[field] : undefined;
      // null loescht nur die Datumsfelder (wie bisher `snoozedUntil || ''`)
      const clearable = field === 'snoozedUntil' || field === 'dueDate';
      if (v !== undefined && (v !== null || clearable)) {
        sets.push(`${SHARED_COLUMNS[field]} = ?`);
        vals.push(sharedValue(field, v));
      }
    }
    sets.push('updated_at = ?');
    vals.push(nowIso);
    for (const t of targets) {
      const tbl = t.refType === 'topic' ? 'topics' : 'todos';
      db.prepare(`UPDATE ${tbl} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, t.refId);
    }
    if (row.item_id) touchItem(db, row.item_id, nowIso);
    return { refs: targets };
  })();
}

// ---- createPlacement --------------------------------------------------

function validTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.type === 'todos') return true;
  return target.type === 'meeting' && typeof target.meetingId === 'string' &&
    target.meetingId.length > 0 && target.meetingId.length <= MAX_ID_LEN;
}

function insertPlacementRow(db, { userId, target, src, nowIso, linked, itemId }) {
  const done = 0;
  const snoozed = linked ? (src.snoozed_until || '') : '';
  const id = newId();
  if (target.type === 'meeting') {
    const sort = db.prepare('SELECT COALESCE(MAX(sort_order),-1) AS m FROM topics WHERE meeting_id = ?')
      .get(target.meetingId).m + 1;
    db.prepare(
      `INSERT INTO topics(id, meeting_id, title, description, done, result, result_date, snoozed_until,
                          due_date, is_private, sort_order, created_at, updated_at, completed_at, item_id)
       VALUES (?,?,?,?,?,'','',?,?,?,?,?,?,'',?)`
    ).run(id, target.meetingId, src.title, src.description, done, snoozed,
      src.due_date || '', src.is_private ? 1 : 0, sort, nowIso, nowIso, itemId);
    return { refType: 'topic', refId: id };
  }
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order),-1) AS m FROM todos WHERE user_id = ?')
    .get(userId).m + 1;
  db.prepare(
    `INSERT INTO todos(id, user_id, title, description, done, result, result_date, snoozed_until,
                       due_date, is_private, sort_order, created_at, updated_at, completed_at, item_id)
     VALUES (?,?,?,?,?,'','',?,?,?,?,?,?,'',?)`
  ).run(id, userId, src.title, src.description, done, snoozed,
    src.due_date || '', src.is_private ? 1 : 0, sort, nowIso, nowIso, itemId);
  return { refType: 'todo', refId: id };
}

function createPlacement(db, { userId, source, mode, target, confirmPrivate, nowIso, childOps }) {
  return db.transaction(() => {
    const src = loadRow(db, userId, source);
    if (!src) return err('NOT_FOUND');
    const sourceRef = assertRef(source);

    if (!MODES.has(mode) || !validTarget(target) ||
        (confirmPrivate !== undefined && confirmPrivate !== null && typeof confirmPrivate !== 'boolean')) {
      return err('INVALID_INPUT');
    }
    if (target.type === 'meeting') {
      const m = db.prepare('SELECT id FROM meetings WHERE id = ? AND user_id = ?').get(target.meetingId, userId);
      if (!m || isMeetingArchived(db, target.meetingId)) return err('TARGET_NOT_FOUND');
    }
    // Ziel = Ort der Quell-Ablage
    if ((target.type === 'todos' && sourceRef.refType === 'todo') ||
        (target.type === 'meeting' && sourceRef.refType === 'topic' && src.meeting_id === target.meetingId)) {
      return err('SAME_LOCATION');
    }
    // Item hat am Ziel bereits eine Ablage (beide Modi)
    if (src.item_id) {
      const hit = placements(db, userId, src.item_id).some((p) =>
        target.type === 'todos' ? p.refType === 'todo' : (p.refType === 'topic' && p.meetingId === target.meetingId));
      if (hit) return err('ALREADY_PLACED');
    }
    if (src.is_private && target.type === 'meeting' && confirmPrivate !== true) {
      return err('PRIVATE_CONFIRM_REQUIRED');
    }

    const itemDoneBefore = itemDoneNow(db, userId, src, sourceRef);

    if (mode === 'copy') {
      const newRef = insertPlacementRow(db, { userId, target, src, nowIso, linked: false, itemId: null });
      childOps.copyForCopy(db, userId, read.canonicalRef(db, sourceRef), newRef, nowIso);
      return {
        ok: true, newRef, sourceRef, anchorRef: read.canonicalRef(db, sourceRef),
        itemDoneBefore, itemDoneAfter: itemDoneBefore,
      };
    }

    // linked
    let itemId = src.item_id;
    if (!itemId) {
      itemId = newId();
      db.prepare('INSERT INTO items(id, user_id, anchor_ref_type, anchor_ref_id, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(itemId, userId, sourceRef.refType, sourceRef.refId, nowIso, nowIso);
      setItemId(db, sourceRef, itemId);
    } else {
      touchItem(db, itemId, nowIso);
    }
    const newRef = insertPlacementRow(db, { userId, target, src, nowIso, linked: true, itemId });
    const itemDoneAfter = read.itemDoneOf(placements(db, userId, itemId));
    return {
      ok: true, newRef, sourceRef, anchorRef: anchorOf(db, itemId),
      itemDoneBefore, itemDoneAfter,
    };
  })();
}

// ---- applyUpdate ------------------------------------------------------

function applyUpdate(db, { userId, ref, shared, state, scope, legacyIsTodo, nowIso, childOps }) {
  return db.transaction(() => {
    const row = loadRow(db, userId, ref);
    if (!row) return err('NOT_FOUND');
    const r = assertRef(ref);
    const effScope = scope === undefined || scope === null ? 'here' : scope;
    if (!SCOPES.has(effScope)) return err('INVALID_SCOPE');

    const itemDoneBefore = itemDoneNow(db, userId, row, r);
    const sh = shared || {};
    const st = state || {};
    const changed = new Map();
    const mark = (x) => changed.set(key(x), toRef(x));

    // 1) gemeinsame Felder an alle Ablagen
    const descriptionChanged = sh.description !== undefined && sh.description !== null &&
      sh.description !== row.description;
    const w = writeShared(db, { ref: r, patch: sh, nowIso });
    w.refs.forEach(mark);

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
        const tbl = t.refType === 'topic' ? 'topics' : 'todos';
        db.prepare(`UPDATE ${tbl} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, t.refId);
        mark(t);
      }
    }

    // 3) Legacy isTodo:true -> verlinken nach "Meine ToDos" (idempotent)
    if (legacyIsTodo === true && r.refType === 'topic') {
      const already = row.item_id &&
        placements(db, userId, row.item_id).some((p) => p.refType === 'todo');
      if (!already) {
        const res = createPlacement(db, {
          userId, source: r, mode: 'linked', target: { type: 'todos' },
          confirmPrivate: false, nowIso, childOps,
        });
        if (res.ok) mark(res.newRef);
        else if (res.code !== 'ALREADY_PLACED') return res;
      }
    }

    const after = loadRow(db, userId, r);
    const anchorRef = read.canonicalRef(db, r);
    const anchorRow = loadRow(db, userId, anchorRef) || after;
    return {
      ok: true,
      changedRefs: [...changed.values()],
      descriptionChanged,
      anchorRef,
      anchorTitle: anchorRow ? anchorRow.title : '',
      itemDoneBefore,
      itemDoneAfter: itemDoneNow(db, userId, after, r),
    };
  })();
}

// ---- Re-Anchoring (gemeinsamer Kern) ----------------------------------

/**
 * Haengt die Kind-Daten des Ankers auf eine andere Ablage um und setzt den
 * neuen Anker. `newAnchor` muss eine verbleibende Ablage des Items sein.
 */
function reanchor(db, userId, itemId, oldAnchor, newAnchor, nowIso, childOps) {
  childOps.retarget(db, userId, oldAnchor, newAnchor);
  db.prepare('UPDATE items SET anchor_ref_type = ?, anchor_ref_id = ?, updated_at = ? WHERE id = ?')
    .run(newAnchor.refType, newAnchor.refId, nowIso, itemId);
}

// ---- removePlacement --------------------------------------------------

function deleteRow(db, ref) {
  const table = ref.refType === 'topic' ? 'topics' : 'todos';
  db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(ref.refId);
}

function removePlacement(db, { userId, ref, scope, nowIso, childOps }) {
  return db.transaction(() => {
    const effScope = scope === undefined || scope === null ? 'here' : scope;
    if (!SCOPES.has(effScope)) return err('INVALID_SCOPE');
    const row = loadRow(db, userId, ref);
    if (!row) return err('NOT_FOUND');
    const r = assertRef(ref);
    const now = nowIso || new Date().toISOString();

    const itemId = row.item_id;
    const pl = itemId ? placements(db, userId, itemId) : [];
    const itemDoneBefore = itemDoneNow(db, userId, row, r);

    // eigenstaendig ODER "ueberall": komplettes Loeschen inkl. Kind-Daten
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
    const anchor = anchorOf(db, itemId) || toRef(pl[0]);
    const remaining = pl.filter((p) => !same(p, r));
    let newAnchor = anchor;
    if (same(anchor, r)) {
      newAnchor = toRef(pickAnchor(remaining, new Set([key(r)])));
      reanchor(db, userId, itemId, anchor, newAnchor, now, childOps);
    } else {
      // Self-Healing (I6): verirrte Kind-Daten an der Nicht-Anker-Ablage zusammenfuehren
      childOps.retarget(db, userId, r, anchor);
    }
    deleteRow(db, r);
    if (remaining.length <= 1) dissolveItem(db, itemId, remaining.map(toRef));
    else touchItem(db, itemId, now);
    return {
      ok: true, itemDeleted: false, removedRefs: [r], remainingRef: toRef(remaining[0]),
      storedFiles: [], anchorRef: newAnchor,
      itemDoneBefore, itemDoneAfter: read.itemDoneOf(remaining),
    };
  })();
}

// ---- unlinkPlacement --------------------------------------------------

function unlinkPlacement(db, { userId, ref, nowIso, childOps }) {
  return db.transaction(() => {
    const row = loadRow(db, userId, ref);
    if (!row) return err('NOT_FOUND');
    const r = assertRef(ref);
    if (!row.item_id) return err('NOT_LINKED');
    const itemId = row.item_id;
    const pl = placements(db, userId, itemId);
    if (pl.length < 2) return err('NOT_LINKED');
    const itemDoneBefore = read.itemDoneOf(pl);

    const anchor = anchorOf(db, itemId) || toRef(pl[0]);
    const remaining = pl.filter((p) => !same(p, r));
    let newAnchor = anchor;
    if (same(anchor, r)) {
      newAnchor = toRef(pickAnchor(remaining, new Set([key(r)])));
      reanchor(db, userId, itemId, anchor, newAnchor, nowIso, childOps);
    }
    // Kopierumfang wie "Kopieren": Topic-Zuweisungen + Ansprechpartner vom Item
    childOps.copyForCopy(db, userId, newAnchor, r, nowIso);

    const table = r.refType === 'topic' ? 'topics' : 'todos';
    db.prepare(
      `UPDATE ${table} SET item_id = NULL, done = 0, result = '', result_date = '',
              snoozed_until = '', completed_at = '', updated_at = ? WHERE id = ?`
    ).run(nowIso, r.refId);

    if (remaining.length <= 1) dissolveItem(db, itemId, remaining.map(toRef));
    else touchItem(db, itemId, nowIso);

    return {
      ok: true, ref: r, remainingRef: toRef(remaining[0]), anchorRef: newAnchor,
      itemDoneBefore, itemDoneAfter: read.itemDoneOf(remaining),
    };
  })();
}

// ---- detach / classify ------------------------------------------------

/**
 * Gruppiert Refs nach Item. Liefert { standalone:[Ref], groups:[{itemId, userId,
 * anchor, all:[Placement], removed:[Ref], remaining:[Placement]}] }.
 */
function planRemoval(db, refs) {
  const list = [];
  const seen = new Set();
  for (const x of Array.isArray(refs) ? refs : []) {
    if (!validRef(x) || seen.has(key(x))) continue;
    seen.add(key(x));
    list.push({ refType: x.refType, refId: x.refId });
  }
  const itemOf = new Map();
  for (const type of ['topic', 'todo']) {
    const ids = list.filter((x) => x.refType === type).map((x) => x.refId);
    if (!ids.length) continue;
    const table = type === 'topic' ? 'topics' : 'todos';
    for (const row of db.prepare(
      `SELECT id, item_id FROM ${table} WHERE id IN (${placeholders(ids.length)})`
    ).all(...ids)) itemOf.set(`${type}:${row.id}`, row.item_id);
  }
  const standalone = [];
  const byItem = new Map();
  for (const x of list) {
    const itemId = itemOf.get(key(x));
    if (!itemId) { standalone.push(x); continue; }
    if (!byItem.has(itemId)) byItem.set(itemId, []);
    byItem.get(itemId).push(x);
  }
  const groups = [];
  for (const [itemId, removed] of byItem) {
    const it = itemRow(db, itemId);
    if (!it) { standalone.push(...removed); continue; } // dangling item_id
    const all = placements(db, it.user_id, itemId);
    const rk = new Set(removed.map(key));
    groups.push({
      itemId, userId: it.user_id,
      anchor: { refType: it.anchor_ref_type, refId: it.anchor_ref_id },
      all, removed, remaining: all.filter((p) => !rk.has(key(p))),
    });
  }
  return { standalone, groups };
}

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

function detachPlacements(db, refs, { childOps, nowIso } = {}) {
  return db.transaction(() => {
    const now = nowIso || new Date().toISOString();
    const { standalone, groups } = planRemoval(db, refs);
    const orphanRefs = [...standalone];
    for (const g of groups) {
      if (g.remaining.length === 0) {
        // Item verschwindet komplett: Aufrufer loescht Kind-Daten aller Zeilen
        orphanRefs.push(...g.removed);
        db.prepare('DELETE FROM items WHERE id = ?').run(g.itemId);
        continue;
      }
      const removedKeys = new Set(g.removed.map(key));
      let anchor = g.anchor;
      if (removedKeys.has(key(anchor))) {
        const next = toRef(pickAnchor(g.remaining, new Set()));
        reanchor(db, g.userId, g.itemId, anchor, next, now, childOps);
        anchor = next;
      }
      // Self-Healing: Kind-Daten entfernter Nicht-Anker-Zeilen zusammenfuehren
      for (const x of g.removed) {
        if (!same(x, g.anchor)) childOps.retarget(db, g.userId, x, anchor);
      }
      if (g.remaining.length <= 1) dissolveItem(db, g.itemId, g.remaining.map(toRef));
      else touchItem(db, g.itemId, now);
    }
    return { orphanRefs };
  })();
}

/** I5: Anker aus einem (zu archivierenden) Meeting auf eine aktive Ablage umhaengen. */
function reanchorAwayFromMeeting(db, meetingId, { childOps, nowIso } = {}) {
  return db.transaction(() => {
    if (typeof meetingId !== 'string' || !meetingId) return { reanchored: 0 };
    const now = nowIso || new Date().toISOString();
    const items = db.prepare(
      `SELECT i.* FROM items i
        WHERE i.anchor_ref_type = 'topic'
          AND i.anchor_ref_id IN (SELECT id FROM topics WHERE meeting_id = ?)`
    ).all(meetingId);
    let reanchored = 0;
    for (const it of items) {
      const pl = placements(db, it.user_id, it.id);
      const next = pl.find((p) => !p.archived && !(p.refType === 'topic' && p.meetingId === meetingId));
      if (!next) continue; // alle Ablagen archiviert -> Anker bleibt (I5 greift nicht)
      reanchor(db, it.user_id, it.id,
        { refType: it.anchor_ref_type, refId: it.anchor_ref_id }, toRef(next), now, childOps);
      reanchored++;
    }
    return { reanchored };
  })();
}

/**
 * Verschieben-Umwandlung: `newRef` (bereits eingefuegt) uebernimmt die
 * Item-Zugehoerigkeit von `oldRef` (die der Aufrufer gleich loescht). Gemeinsame
 * Kind-Daten werden vorher auf eine andere Ablage (bzw. den Anker) gesichert.
 */
function replacePlacementRow(db, { oldRef, newRef, childOps, nowIso }) {
  db.transaction(() => {
    const o = assertRef(oldRef);
    const n = assertRef(newRef);
    const table = o.refType === 'topic' ? 'topics' : 'todos';
    const old = db.prepare(`SELECT item_id FROM ${table} WHERE id = ?`).get(o.refId);
    if (!old || !old.item_id) return; // eigenstaendig: nichts zu sichern
    const itemId = old.item_id;
    const it = itemRow(db, itemId);
    if (!it) return;
    const now = nowIso || new Date().toISOString();
    const anchor = { refType: it.anchor_ref_type, refId: it.anchor_ref_id };
    const pl = placements(db, it.user_id, itemId);
    if (same(anchor, o)) {
      const other = pickAnchor(pl, new Set([key(o), key(n)]));
      if (!other) throw new Error('links.ops: Item ohne weitere Ablage');
      reanchor(db, it.user_id, itemId, anchor, toRef(other), now, childOps);
    } else {
      childOps.retarget(db, it.user_id, o, anchor);
    }
    setItemId(db, n, itemId);
    // Reihenfolge: alte Zeile verlaesst das Item, damit I2/I3 nicht kollidieren
    setItemId(db, o, null);
    touchItem(db, itemId, now);
  })();
}

module.exports = {
  createPlacement, applyUpdate, removePlacement, unlinkPlacement, writeShared,
  detachPlacements, reanchorAwayFromMeeting, replacePlacementRow, classifyForRemoval,
};
