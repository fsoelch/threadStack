'use strict';
// Lese-Helfer (Schnittstelle 8): synchron, batchfaehig. IN-Listen nutzen die
// Projekt-Loesung `placeholders(n)` (lib/http.js) -> je Aufruf eine Query pro
// Tabelle, unabhaengig von der Anzahl der Refs. Ausschliesslich
// parametrisierte Queries.
const { placeholders } = require('../http');

const { refKey, validRef } = require('./refs');

/** Dedupliziert + validiert; liefert { topics:[ids], todos:[ids], valid:[refs] }. */
function splitRefs(refs) {
  const seen = new Set();
  const out = { topics: [], todos: [], valid: [] };
  for (const r of Array.isArray(refs) ? refs : []) {
    if (!validRef(r)) continue;
    const k = refKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.valid.push({ refType: r.refType, refId: r.refId });
    (r.refType === 'topic' ? out.topics : out.todos).push(r.refId);
  }
  return out;
}

/** allDone-Regel: aktive Ablagen entscheiden; sind alle archiviert, alle. */
function itemDoneOf(placements) {
  const list = Array.isArray(placements) ? placements : [];
  if (list.length === 0) return false;
  const active = list.filter((p) => !p.archived);
  const relevant = active.length > 0 ? active : list;
  return relevant.every((p) => !!p.done);
}

/**
 * Anker-Refs fuer viele Refs (max. 3 Queries). Ungueltige Refs fehlen in der Map.
 * Optionaler `userId` (Defense in Depth): beschraenkt Zeilen und Items auf diesen
 * Besitzer; fremde/manipulierte item_id fuehren dann zu "Ref unveraendert".
 */
function canonicalRefs(db, refs, userId) {
  const scoped = typeof userId === 'string' && userId.length > 0;
  const { topics, todos, valid } = splitRefs(refs);
  const itemOf = new Map(); // key -> item_id
  if (topics.length) {
    for (const r of db.prepare(
      scoped
        ? `SELECT t.id AS id, t.item_id AS item_id FROM topics t JOIN meetings m ON m.id = t.meeting_id
            WHERE t.item_id IS NOT NULL AND m.user_id = ? AND t.id IN (${placeholders(topics.length)})`
        : `SELECT id, item_id FROM topics WHERE item_id IS NOT NULL AND id IN (${placeholders(topics.length)})`
    ).all(...(scoped ? [userId, ...topics] : topics))) itemOf.set(`topic:${r.id}`, r.item_id);
  }
  if (todos.length) {
    for (const r of db.prepare(
      `SELECT id, item_id FROM todos WHERE item_id IS NOT NULL AND id IN (${placeholders(todos.length)})${scoped ? ' AND user_id = ?' : ''}`
    ).all(...(scoped ? [...todos, userId] : todos))) itemOf.set(`todo:${r.id}`, r.item_id);
  }
  const anchors = new Map(); // item_id -> Ref
  if (itemOf.size) {
    const ids = [...new Set(itemOf.values())];
    for (const r of db.prepare(
      `SELECT id, anchor_ref_type, anchor_ref_id FROM items WHERE id IN (${placeholders(ids.length)})${scoped ? ' AND user_id = ?' : ''}`
    ).all(...(scoped ? [...ids, userId] : ids))) anchors.set(r.id, { refType: r.anchor_ref_type, refId: r.anchor_ref_id });
  }
  const result = new Map();
  for (const r of valid) {
    const itemId = itemOf.get(refKey(r));
    const anchor = itemId ? anchors.get(itemId) : null; // dangling item_id -> Ref unveraendert
    result.set(refKey(r), anchor ? { ...anchor } : r);
  }
  return result;
}

function canonicalRef(db, ref, userId) {
  if (!validRef(ref)) return ref;
  return canonicalRefs(db, [ref], userId).get(refKey(ref));
}

const TOPIC_SELECT = `
  SELECT t.id AS id, t.item_id AS item_id, t.done AS done, t.meeting_id AS meeting_id,
         m.title AS meeting_title, m.color AS meeting_color,
         m.sort_order AS m_sort, m.created_at AS m_created,
         (a.ref_id IS NOT NULL) AS archived
    FROM topics t
    JOIN meetings m ON m.id = t.meeting_id
    LEFT JOIN archive_state a ON a.ref_type = 'meeting' AND a.ref_id = m.id`;

// Interne Eintraege: { p: Placement, k: [sort_order, created_at] } - der
// Sortierschluessel wird getrennt vom Placement gehalten.
function topicEntry(r) {
  return {
    p: {
      refType: 'topic', refId: r.id, location: 'meeting',
      meetingId: r.meeting_id, meetingTitle: r.meeting_title, meetingColor: r.meeting_color,
      archived: !!r.archived, done: !!r.done,
    },
    k: [r.m_sort || 0, r.m_created || ''],
  };
}

function todoEntry(r) {
  return {
    p: {
      refType: 'todo', refId: r.id, location: 'todos',
      meetingId: null, meetingTitle: null, meetingColor: null,
      archived: false, done: !!r.done,
    },
    k: [0, ''],
  };
}

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** Ordnung ohne isCurrent: todos, aktive Meetings, archivierte Meetings. */
function cmpEntries(x, y) {
  const rank = (p) => (p.location === 'todos' ? 0 : p.archived ? 2 : 1);
  return (rank(x.p) - rank(y.p)) ||
    (x.k[0] - y.k[0]) ||
    cmpStr(x.k[1], y.k[1]) ||
    cmpStr(x.p.refId, y.p.refId);
}

/** Alle Ablagen mehrerer Items (2 Queries), nutzergebunden: Map item_id -> Eintraege. */
function loadItemEntries(db, userId, itemIds) {
  const byItem = new Map();
  if (!itemIds.length) return byItem;
  const ph = placeholders(itemIds.length);
  const push = (id, e) => {
    if (!byItem.has(id)) byItem.set(id, []);
    byItem.get(id).push(e);
  };
  for (const r of db.prepare(
    `${TOPIC_SELECT} WHERE m.user_id = ? AND t.item_id IN (${ph})`
  ).all(userId, ...itemIds)) push(r.item_id, topicEntry(r));
  for (const r of db.prepare(
    `SELECT id, item_id, done FROM todos WHERE user_id = ? AND item_id IN (${ph})`
  ).all(userId, ...itemIds)) push(r.item_id, todoEntry(r));
  return byItem;
}

function placementsOf(db, userId, itemId) {
  if (typeof itemId !== 'string' || !itemId) return [];
  const list = loadItemEntries(db, userId, [itemId]).get(itemId) || [];
  return list.sort(cmpEntries).map((e) => e.p);
}

/**
 * Batch-Variante von placementsOf (2 Queries, unabhaengig von der Anzahl):
 * Map item_id -> Placement[] (gleiche Ordnung/Form wie placementsOf, ohne
 * isCurrent). Unbekannte/fremde Items fehlen in der Map.
 */
function placementsOfMany(db, userId, itemIds) {
  const ids = [...new Set((Array.isArray(itemIds) ? itemIds : []).filter((x) => typeof x === 'string' && x))];
  const result = new Map();
  for (const [id, list] of loadItemEntries(db, userId, ids)) {
    result.set(id, list.slice().sort(cmpEntries).map((e) => e.p));
  }
  return result;
}

/** LinkInfo fuer viele Refs (max. 4 Queries). Fremde/unbekannte Refs fehlen. */
function linkInfoFor(db, userId, refs) {
  const { topics, todos } = splitRefs(refs);
  const own = new Map(); // key -> { itemId, p }
  if (topics.length) {
    for (const r of db.prepare(
      `${TOPIC_SELECT} WHERE m.user_id = ? AND t.id IN (${placeholders(topics.length)})`
    ).all(userId, ...topics)) own.set(`topic:${r.id}`, { itemId: r.item_id, p: topicEntry(r).p });
  }
  if (todos.length) {
    for (const r of db.prepare(
      `SELECT id, item_id, done FROM todos WHERE user_id = ? AND id IN (${placeholders(todos.length)})`
    ).all(userId, ...todos)) own.set(`todo:${r.id}`, { itemId: r.item_id, p: todoEntry(r).p });
  }
  const itemIds = [...new Set([...own.values()].map((o) => o.itemId).filter(Boolean))];
  const byItem = loadItemEntries(db, userId, itemIds);

  const result = new Map();
  for (const [key, o] of own) {
    if (!o.itemId) {
      result.set(key, {
        id: null, linked: false, allDone: o.p.done,
        placements: [{ ...o.p, isCurrent: true }],
      });
      continue;
    }
    const all = (byItem.get(o.itemId) || []).slice().sort(cmpEntries).map((e) => e.p);
    const current = all.filter((p) => refKey(p) === key);
    const rest = all.filter((p) => refKey(p) !== key);
    const placements = [...current, ...rest].map((p) => ({ ...p, isCurrent: refKey(p) === key }));
    result.set(key, {
      id: o.itemId,
      linked: placements.length >= 2,
      allDone: itemDoneOf(all),
      placements,
    });
  }
  return result;
}

module.exports = { canonicalRef, canonicalRefs, linkInfoFor, itemDoneOf, placementsOf, placementsOfMany };
