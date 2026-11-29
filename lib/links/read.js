'use strict';
// Lese-Helfer (Schnittstelle 8): synchron, batchfaehig. Alle Listen werden als
// EIN JSON-Parameter per json_each(?) uebergeben -> Query-Anzahl ist
// unabhaengig von der Anzahl der Refs (und kein SQLite-Variablenlimit).
// Ausschliesslich parametrisierte Queries.

const REF_TYPES = new Set(['topic', 'todo']);
const MAX_ID_LEN = 100;

function refKey(r) { return `${r.refType}:${r.refId}`; }

function validRef(r) {
  return !!r && REF_TYPES.has(r.refType) && typeof r.refId === 'string' &&
    r.refId.length > 0 && r.refId.length <= MAX_ID_LEN;
}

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

/** Anker-Refs fuer viele Refs (max. 3 Queries). Ungueltige Refs fehlen in der Map. */
function canonicalRefs(db, refs) {
  const { topics, todos, valid } = splitRefs(refs);
  const itemOf = new Map(); // key -> item_id
  if (topics.length) {
    for (const r of db.prepare(
      'SELECT id, item_id FROM topics WHERE item_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))'
    ).all(JSON.stringify(topics))) itemOf.set(`topic:${r.id}`, r.item_id);
  }
  if (todos.length) {
    for (const r of db.prepare(
      'SELECT id, item_id FROM todos WHERE item_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))'
    ).all(JSON.stringify(todos))) itemOf.set(`todo:${r.id}`, r.item_id);
  }
  const anchors = new Map(); // item_id -> Ref
  if (itemOf.size) {
    const ids = [...new Set(itemOf.values())];
    for (const r of db.prepare(
      'SELECT id, anchor_ref_type, anchor_ref_id FROM items WHERE id IN (SELECT value FROM json_each(?))'
    ).all(JSON.stringify(ids))) anchors.set(r.id, { refType: r.anchor_ref_type, refId: r.anchor_ref_id });
  }
  const result = new Map();
  for (const r of valid) {
    const itemId = itemOf.get(refKey(r));
    const anchor = itemId ? anchors.get(itemId) : null;
    result.set(refKey(r), anchor ? { ...anchor } : r);
  }
  return result;
}

function canonicalRef(db, ref) {
  if (!validRef(ref)) return ref;
  return canonicalRefs(db, [ref]).get(refKey(ref));
}

const TOPIC_SELECT = `
  SELECT t.id AS id, t.item_id AS item_id, t.done AS done, t.meeting_id AS meeting_id,
         m.title AS meeting_title, m.color AS meeting_color,
         m.sort_order AS m_sort, m.created_at AS m_created,
         (a.ref_id IS NOT NULL) AS archived
    FROM topics t
    JOIN meetings m ON m.id = t.meeting_id
    LEFT JOIN archive_state a ON a.ref_type = 'meeting' AND a.ref_id = m.id`;

function topicPlacement(r) {
  return {
    refType: 'topic', refId: r.id, location: 'meeting',
    meetingId: r.meeting_id, meetingTitle: r.meeting_title, meetingColor: r.meeting_color,
    archived: !!r.archived, done: !!r.done,
    _m: [r.m_sort, r.m_created || ''],
  };
}

function todoPlacement(r) {
  return {
    refType: 'todo', refId: r.id, location: 'todos',
    meetingId: null, meetingTitle: null, meetingColor: null,
    archived: false, done: !!r.done, _m: [0, ''],
  };
}

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** Ordnung ohne isCurrent: todos, aktive Meetings, archivierte Meetings. */
function cmpPlacements(a, b) {
  const rank = (p) => (p.location === 'todos' ? 0 : p.archived ? 2 : 1);
  return (rank(a) - rank(b)) ||
    ((a._m[0] || 0) - (b._m[0] || 0)) ||
    cmpStr(a._m[1], b._m[1]) ||
    cmpStr(a.refId, b.refId);
}

function strip(p) { const { _m, ...rest } = p; return rest; }

/** Alle Ablagen mehrerer Items (2 Queries), nutzergebunden: Map item_id -> intern[]. */
function loadItemPlacements(db, userId, itemIds) {
  const byItem = new Map();
  if (!itemIds.length) return byItem;
  const json = JSON.stringify(itemIds);
  for (const r of db.prepare(
    `${TOPIC_SELECT} WHERE m.user_id = ? AND t.item_id IN (SELECT value FROM json_each(?))`
  ).all(userId, json)) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, []);
    byItem.get(r.item_id).push(topicPlacement(r));
  }
  for (const r of db.prepare(
    'SELECT id, item_id, done FROM todos WHERE user_id = ? AND item_id IN (SELECT value FROM json_each(?))'
  ).all(userId, json)) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, []);
    byItem.get(r.item_id).push(todoPlacement(r));
  }
  return byItem;
}

function placementsOf(db, userId, itemId) {
  if (typeof itemId !== 'string' || !itemId) return [];
  const list = loadItemPlacements(db, userId, [itemId]).get(itemId) || [];
  return list.sort(cmpPlacements).map(strip);
}

/** LinkInfo fuer viele Refs (max. 4 Queries). Fremde/unbekannte Refs fehlen. */
function linkInfoFor(db, userId, refs) {
  const { topics, todos } = splitRefs(refs);
  const own = new Map(); // key -> { itemId, placement }
  if (topics.length) {
    for (const r of db.prepare(
      `${TOPIC_SELECT} WHERE m.user_id = ? AND t.id IN (SELECT value FROM json_each(?))`
    ).all(userId, JSON.stringify(topics))) {
      own.set(`topic:${r.id}`, { itemId: r.item_id, placement: topicPlacement(r) });
    }
  }
  if (todos.length) {
    for (const r of db.prepare(
      'SELECT id, item_id, done FROM todos WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))'
    ).all(userId, JSON.stringify(todos))) {
      own.set(`todo:${r.id}`, { itemId: r.item_id, placement: todoPlacement(r) });
    }
  }
  const itemIds = [...new Set([...own.values()].map((o) => o.itemId).filter(Boolean))];
  const byItem = loadItemPlacements(db, userId, itemIds);

  const result = new Map();
  for (const [key, o] of own) {
    if (!o.itemId) {
      result.set(key, {
        id: null, linked: false, allDone: o.placement.done,
        placements: [{ ...strip(o.placement), isCurrent: true }],
      });
      continue;
    }
    const all = (byItem.get(o.itemId) || []).slice().sort(cmpPlacements);
    const current = all.filter((p) => refKey(p) === key);
    const rest = all.filter((p) => refKey(p) !== key);
    const placements = [...current, ...rest].map((p) => ({ ...strip(p), isCurrent: refKey(p) === key }));
    result.set(key, {
      id: o.itemId,
      linked: placements.length >= 2,
      allDone: itemDoneOf(all),
      placements,
    });
  }
  return result;
}

module.exports = { canonicalRef, canonicalRefs, linkInfoFor, itemDoneOf, placementsOf };
