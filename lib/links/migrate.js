'use strict';
// Migration & Reparatur (Schnittstelle 12, Paket B2).
//
//  - runLinksMigrations:  Schema (B0) + migrateLegacyLinks in EINER Transaktion
//  - migrateLegacyLinks:  group_id-Gruppen / is_todo-Themen -> verknuepfte Items (F3)
//  - purgeLinksOrphans:   Reparatur der Items-Invarianten (Boot / nach Restore)
//  - repairAfterRestore:  migrateLegacyLinks + purgeLinksOrphans
//
// Alle Datenzugriffe sind parametrisiert (IN-Listen ueber placeholders()).
// Logs/Rueckgaben enthalten nur Zaehler, nie Inhalte.
const crypto = require('crypto');
const { runLinksSchemaMigrations } = require('./schema');
const { itemDoneOf } = require('./read');

const MIGRATION_VERSION = 1;

function toIso(now) {
  const v = typeof now === 'function' ? now() : now;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  if (typeof v === 'string' && v) return v;
  return new Date().toISOString();
}

function requireChildOps(childOps) {
  if (!childOps || typeof childOps.retarget !== 'function' || typeof childOps.deleteAll !== 'function') {
    throw new TypeError('links.migrate: childOps (retarget/deleteAll) erforderlich');
  }
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Mitglieder-Reihenfolge: created_at, dann id.
const cmpMember = (a, b) => cmpStr(a.created_at || '', b.created_at || '') || cmpStr(a.id, b.id);
const maxStr = (list) => list.reduce((m, v) => ((v || '') > m ? (v || '') : m), '');

/** Anker-Regel: nicht archivierte zuerst, dann created_at, dann id. */
function pickAnchor(members) {
  return members.slice().sort((a, b) =>
    ((a.archived ? 1 : 0) - (b.archived ? 1 : 0)) || cmpMember(a, b))[0];
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

function migrateLegacyLinks(db, { childOps, now } = {}) {
  requireChildOps(childOps);
  const nowIso = toIso(now);
  const stats = { groupsMerged: 0, todoPlacementsCreated: 0, demotedDuplicates: 0 };

  const rows = db.prepare(`
    SELECT t.id, t.meeting_id, t.title, t.description, t.done, t.result, t.result_date,
           t.created_at, t.updated_at, t.snoozed_until, t.due_date, t.is_private,
           t.completed_at, t.sort_order, t.group_id, t.is_todo, t.item_id,
           m.user_id AS user_id, m.sort_order AS m_sort,
           (a.ref_id IS NOT NULL) AS archived
      FROM topics t
      JOIN meetings m ON m.id = t.meeting_id
      LEFT JOIN archive_state a ON a.ref_type = 'meeting' AND a.ref_id = m.id
     WHERE (t.group_id IS NOT NULL AND t.group_id != '') OR t.is_todo = 1
  `).all();
  if (rows.length === 0) return stats;

  const clearFlags = db.prepare('UPDATE topics SET group_id = NULL, is_todo = 0 WHERE id = ?');
  const units = []; // { userId, members:[rows], itemId|null, grouped:boolean }
  const groups = new Map();

  for (const r of rows) {
    if (r.item_id) { clearFlags.run(r.id); continue; } // bereits verknuepft: nur Altlast-Flags raeumen
    if (r.group_id) {
      const k = `${r.user_id}\u0000${r.group_id}`;
      if (!groups.has(k)) groups.set(k, { userId: r.user_id, groupId: r.group_id, members: [] });
      groups.get(k).members.push(r);
    } else {
      units.push({ userId: r.user_id, members: [r], groupId: null });
    }
  }

  // Gruppen deterministisch (Nutzer, group_id) verarbeiten; Mehrfach-Mitglieder je Meeting demoten.
  const usedItemIds = new Set();
  const itemExists = db.prepare('SELECT 1 FROM items WHERE id = ?');
  const freeItemId = (preferred) => {
    if (preferred && !usedItemIds.has(preferred) && !itemExists.get(preferred)) {
      usedItemIds.add(preferred);
      return preferred;
    }
    const id = crypto.randomUUID();
    usedItemIds.add(id);
    return id;
  };

  const sortedGroups = [...groups.values()].sort((a, b) =>
    cmpStr(a.groupId, b.groupId) || cmpStr(a.userId, b.userId));
  for (const g of sortedGroups) {
    const members = g.members.slice().sort(cmpMember);
    const seenMeetings = new Set();
    const kept = [];
    for (const m of members) {
      if (seenMeetings.has(m.meeting_id)) {
        stats.demotedDuplicates++;
        units.push({ userId: g.userId, members: [m], groupId: null }); // eigenstaendig, keine Daten verloren
      } else {
        seenMeetings.add(m.meeting_id);
        kept.push(m);
      }
    }
    units.push({ userId: g.userId, members: kept, groupId: g.groupId });
  }

  // Einheiten mit Todo-Ablage in Reihenfolge meetings.sort_order, topics.sort_order anhaengen.
  const todoKey = (u) => u.members.slice().sort(cmpMember).find((m) => m.is_todo === 1) || null;
  units.sort((a, b) => {
    const ta = todoKey(a); const tb = todoKey(b);
    if (!ta || !tb) return (ta ? 0 : 1) - (tb ? 0 : 1); // Einheiten ohne Todo-Ablage hinten
    return ((ta.m_sort || 0) - (tb.m_sort || 0)) || ((ta.sort_order || 0) - (tb.sort_order || 0)) ||
      cmpMember(ta, tb);
  });

  const nextTodoSort = new Map();
  const maxSortStmt = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS mx FROM todos WHERE user_id = ?');
  const takeSort = (userId) => {
    if (!nextTodoSort.has(userId)) nextTodoSort.set(userId, maxSortStmt.get(userId).mx + 1);
    const v = nextTodoSort.get(userId);
    nextTodoSort.set(userId, v + 1);
    return v;
  };

  const insertItem = db.prepare(
    `INSERT INTO items (id, user_id, anchor_ref_type, anchor_ref_id, created_at, updated_at)
     VALUES (?, ?, 'topic', ?, ?, ?)`);
  const insertTodo = db.prepare(
    `INSERT INTO todos (id, user_id, title, description, done, result, result_date, sort_order,
                        created_at, snoozed_until, due_date, updated_at, is_private, completed_at, item_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`);
  const updateTopic = db.prepare(
    `UPDATE topics SET title = ?, description = ?, snoozed_until = ?, due_date = ?, is_private = ?,
                       updated_at = ?, item_id = ?, completed_at = ?, group_id = NULL, is_todo = 0
      WHERE id = ?`);

  for (const u of units) {
    const members = u.members.slice().sort(cmpMember);
    const todoSrc = members.find((m) => m.is_todo === 1) || null;
    const grouped = members.length >= 2;

    if (!grouped && !todoSrc) { clearFlags.run(members[0].id); continue; }

    const anchor = pickAnchor(members);
    const itemId = freeItemId(grouped ? u.groupId : null);

    // Gemeinsame Felder: title/description vom Mitglied mit groesstem updated_at
    // (Gleichstand: frueheres created_at, dann id), snoozed_until = spaetester Wert.
    const source = members.slice().sort((a, b) =>
      cmpStr(b.updated_at || '', a.updated_at || '') || cmpMember(a, b))[0];
    const shared = {
      title: source.title,
      description: source.description,
      snoozed_until: maxStr(members.map((m) => m.snoozed_until)),
      due_date: source.due_date || '',
      is_private: members.some((m) => m.is_private === 1) ? 1 : 0,
      updated_at: maxStr(members.map((m) => m.updated_at)),
    };

    const placements = members.map((m) => ({ done: !!m.done, archived: !!m.archived }));
    if (todoSrc) placements.push({ done: !!todoSrc.done, archived: false });
    const completedAt = itemDoneOf(placements) ? maxStr(members.map((m) => m.completed_at)) : '';

    insertItem.run(itemId, u.userId, anchor.id, anchor.created_at || nowIso, nowIso);

    for (const m of members) {
      if (m.id !== anchor.id) {
        childOps.retarget(db, u.userId,
          { refType: 'topic', refId: m.id }, { refType: 'topic', refId: anchor.id });
      }
    }
    for (const m of members) {
      updateTopic.run(shared.title, shared.description, shared.snoozed_until, shared.due_date,
        shared.is_private, shared.updated_at, itemId, m.id === anchor.id ? completedAt : '', m.id);
    }

    if (todoSrc) {
      insertTodo.run(crypto.randomUUID(), u.userId, shared.title, shared.description,
        todoSrc.done ? 1 : 0, todoSrc.result, todoSrc.result_date, takeSort(u.userId),
        todoSrc.created_at, shared.snoozed_until, shared.due_date, shared.updated_at,
        shared.is_private, itemId);
      stats.todoPlacementsCreated++;
    }
    if (grouped) stats.groupsMerged++;
  }

  return stats;
}

function runLinksMigrations(db, { childOps, now } = {}) {
  requireChildOps(childOps);
  const nowIso = toIso(now);
  return db.transaction(() => {
    runLinksSchemaMigrations(db);
    const stats = migrateLegacyLinks(db, { childOps, now: nowIso });
    db.prepare('INSERT OR IGNORE INTO links_migrations (version, applied_at, stats_json) VALUES (?, ?, ?)')
      .run(MIGRATION_VERSION, nowIso, JSON.stringify(stats));
    return stats;
  })();
}

// ---------------------------------------------------------------------------
// Reparatur
// ---------------------------------------------------------------------------

/** Alle Zeilen (Ablagen) mit item_id = itemId inkl. Besitzer und Archivstatus. */
function loadPlacementRows(db, itemId) {
  const topics = db.prepare(`
    SELECT t.id, t.created_at, m.user_id AS user_id, (a.ref_id IS NOT NULL) AS archived
      FROM topics t
      JOIN meetings m ON m.id = t.meeting_id
      LEFT JOIN archive_state a ON a.ref_type = 'meeting' AND a.ref_id = m.id
     WHERE t.item_id = ?`).all(itemId)
    .map((r) => ({ refType: 'topic', id: r.id, created_at: r.created_at, user_id: r.user_id, archived: !!r.archived }));
  const todos = db.prepare('SELECT id, created_at, user_id FROM todos WHERE item_id = ?').all(itemId)
    .map((r) => ({ refType: 'todo', id: r.id, created_at: r.created_at, user_id: r.user_id, archived: false }));
  return [...topics, ...todos];
}

function purgeLinksOrphans(db, { childOps } = {}) {
  requireChildOps(childOps);
  const res = { dissolved: 0, reanchored: 0, cleared: 0, deleted: 0 };

  db.transaction(() => {
    const itemsStmt = db.prepare('SELECT id, user_id, anchor_ref_type, anchor_ref_id FROM items ORDER BY id');
    const rowExists = (refType, refId) => !!db.prepare(
      `SELECT 1 FROM ${refType === 'topic' ? 'topics' : 'todos'} WHERE id = ?`).get(refId);
    const setNull = {
      topic: db.prepare('UPDATE topics SET item_id = NULL WHERE id = ?'),
      todo: db.prepare('UPDATE todos SET item_id = NULL WHERE id = ?'),
    };

    // A) Zeilen mit item_id ohne passende items-Zeile -> item_id := NULL.
    const orphanTopics = db.prepare(
      'SELECT id FROM topics WHERE item_id IS NOT NULL AND item_id NOT IN (SELECT id FROM items)').all();
    const orphanTodos = db.prepare(
      'SELECT id FROM todos WHERE item_id IS NOT NULL AND item_id NOT IN (SELECT id FROM items)').all();
    for (const r of orphanTopics) { setNull.topic.run(r.id); res.cleared++; }
    for (const r of orphanTodos) { setNull.todo.run(r.id); res.cleared++; }

    const items = itemsStmt.all();
    const anchorOfOtherItem = db.prepare(
      'SELECT 1 FROM items WHERE anchor_ref_type = ? AND anchor_ref_id = ? AND id != ?');
    const setAnchor = db.prepare(
      'UPDATE items SET anchor_ref_type = ?, anchor_ref_id = ?, updated_at = ? WHERE id = ?');
    const delItem = db.prepare('DELETE FROM items WHERE id = ?');
    const nowIso = new Date().toISOString();

    for (const item of items) {
      const anchorRef = { refType: item.anchor_ref_type, refId: item.anchor_ref_id };
      let P = loadPlacementRows(db, item.id);

      // Zeilen fremder Nutzer gehoeren nie zum Item.
      const foreign = P.filter((p) => p.user_id !== item.user_id);
      for (const p of foreign) { setNull[p.refType].run(p.id); res.cleared++; }
      if (foreign.length) P = P.filter((p) => p.user_id === item.user_id);

      const anchorRow = P.find((p) => p.refType === anchorRef.refType && p.id === anchorRef.refId);
      const anchorValid = !!anchorRow;
      const anchorGone = !rowExists(anchorRef.refType, anchorRef.refId);

      if (P.length === 0) {
        delItem.run(item.id);
        res.deleted++;
        if (anchorGone) childOps.deleteAll(db, item.user_id, [anchorRef]);
        continue;
      }

      if (P.length === 1) {
        const p0 = P[0];
        if (!anchorValid && anchorGone) {
          childOps.retarget(db, item.user_id, anchorRef, { refType: p0.refType, refId: p0.id });
        }
        setNull[p0.refType].run(p0.id);
        delItem.run(item.id);
        res.dissolved++;
        continue;
      }

      // |P| >= 2
      let needNew = !anchorValid;
      if (anchorValid && anchorRow.archived && P.some((p) => !p.archived)) needNew = true; // I5
      if (!needNew) continue;

      const candidates = P.filter((p) =>
        !anchorOfOtherItem.get(p.refType, p.id, item.id));
      if (candidates.length === 0) continue; // korrupt: nicht erfindbar, nichts anfassen
      const pool = candidates.filter((p) => !(p.refType === anchorRef.refType && p.id === anchorRef.refId));
      const next = pickAnchor(pool.length ? pool : candidates);
      if (next.refType === anchorRef.refType && next.id === anchorRef.refId) continue;
      const nextRef = { refType: next.refType, refId: next.id };

      // Anker-Spalte zuerst umhaengen (UNIQUE ux_items_anchor), dann Kind-Daten.
      setAnchor.run(nextRef.refType, nextRef.refId, nowIso, item.id);
      if (anchorGone || anchorValid) childOps.retarget(db, item.user_id, anchorRef, nextRef);
      res.reanchored++;
    }
  })();

  return res;
}

function repairAfterRestore(db, { childOps, now } = {}) {
  requireChildOps(childOps);
  const nowIso = toIso(now);
  db.transaction(() => {
    runLinksSchemaMigrations(db);
    migrateLegacyLinks(db, { childOps, now: nowIso });
    purgeLinksOrphans(db, { childOps });
  })();
}

module.exports = { runLinksMigrations, migrateLegacyLinks, purgeLinksOrphans, repairAfterRestore };
