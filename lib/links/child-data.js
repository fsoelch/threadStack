'use strict';
// Kind-Daten-Buendel (Schnittstelle 10, DI). Kennt ALLE Tabellen, die per
// (ref_type, ref_id) an einem Topic/Todo haengen, und bewegt/kopiert/loescht
// sie gemeinsam. Neue ref-gebundene Tabellen MUESSEN hier aufgenommen werden
// (test/links_child_data.test.js schlaegt bei unbekannten Tabellen fehl).
//
// Module-Vertraege (DI, aus Schnittstelle 13):
//   progress:    mergeRef(db, from, to), deleteForRefs(db, refs)
//   assignments: moveAssignments(db, from, to), copyAssignments(db, from, to, nowIso),
//                deleteForRefs(db, refs)
//   summaries:   deleteForRefs(db, userId, refs)
//   momentum:    transferCompletion(db, from, to)
// Ausschliesslich parametrisierte Queries; IN-Listen ueber placeholders(n).
const crypto = require('crypto');
const { placeholders } = require('../http');

const REF_TYPES = new Set(['topic', 'todo']);
const MAX_ID_LEN = 100;

function checkRef(r) {
  if (!r || !REF_TYPES.has(r.refType) || typeof r.refId !== 'string' ||
      !r.refId || r.refId.length > MAX_ID_LEN) {
    throw new TypeError('links.child-data: ungueltiger Ref');
  }
  return r;
}
function checkUser(userId) {
  if (typeof userId !== 'string' || !userId) throw new TypeError('links.child-data: userId fehlt');
  return userId;
}

function newId() {
  return Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function requireFn(obj, name, mod) {
  if (!obj || typeof obj[name] !== 'function') {
    throw new TypeError(`createChildDataOps: ${mod}.${name} fehlt`);
  }
}

/** Gruppiert Refs nach Typ (validiert, dedupliziert). */
function byType(refs) {
  const out = { topic: new Set(), todo: new Set() };
  for (const r of Array.isArray(refs) ? refs : []) out[checkRef(r).refType].add(r.refId);
  return { topic: [...out.topic], todo: [...out.todo] };
}

function createChildDataOps({ progress, assignments, summaries, momentum } = {}) {
  requireFn(progress, 'mergeRef', 'progress');
  requireFn(progress, 'deleteForRefs', 'progress');
  requireFn(assignments, 'moveAssignments', 'assignments');
  requireFn(assignments, 'copyAssignments', 'assignments');
  requireFn(assignments, 'deleteForRefs', 'assignments');
  requireFn(summaries, 'deleteForRefs', 'summaries');
  requireFn(momentum, 'transferCompletion', 'momentum');

  function retarget(db, userId, from, to) {
    checkUser(userId); checkRef(from); checkRef(to);
    if (from.refType === to.refType && from.refId === to.refId) return;
    db.transaction(() => {
      progress.mergeRef(db, from, to);
      assignments.moveAssignments(db, from, to);

      // theme_links: UNIQUE(theme_id, ref_id) -> Konflikte ignorieren, Rest loeschen
      db.prepare('UPDATE OR IGNORE theme_links SET ref_type = ?, ref_id = ? WHERE ref_type = ? AND ref_id = ?')
        .run(to.refType, to.refId, from.refType, from.refId);
      db.prepare('DELETE FROM theme_links WHERE ref_type = ? AND ref_id = ?').run(from.refType, from.refId);

      db.prepare('UPDATE attachments SET ref_type = ?, ref_id = ? WHERE user_id = ? AND ref_type = ? AND ref_id = ?')
        .run(to.refType, to.refId, userId, from.refType, from.refId);
      db.prepare('UPDATE stack_frames SET ref_type = ?, ref_id = ? WHERE user_id = ? AND ref_type = ? AND ref_id = ?')
        .run(to.refType, to.refId, userId, from.refType, from.refId);

      // KI-Zusammenfassung der Quelle verwerfen (wird am Ziel neu erzeugt),
      // restliche KI-Artefakte uebernehmen
      summaries.deleteForRefs(db, userId, [from]);
      db.prepare('UPDATE ai_artifacts SET ref_type = ?, ref_id = ? WHERE user_id = ? AND ref_type = ? AND ref_id = ?')
        .run(to.refType, to.refId, userId, from.refType, from.refId);

      db.prepare(
        'UPDATE OR IGNORE graph_node_positions SET node_type = ?, node_id = ? WHERE user_id = ? AND node_type = ? AND node_id = ?'
      ).run(to.refType, to.refId, userId, from.refType, from.refId);
      db.prepare('DELETE FROM graph_node_positions WHERE user_id = ? AND node_type = ? AND node_id = ?')
        .run(userId, from.refType, from.refId);

      momentum.transferCompletion(db, from, to);
    })();
  }

  function copyForCopy(db, userId, from, to, nowIso) {
    checkUser(userId); checkRef(from); checkRef(to);
    if (from.refType === to.refType && from.refId === to.refId) return;
    db.transaction(() => {
      const rows = db.prepare(
        `SELECT tl.theme_id FROM theme_links tl
           JOIN themes th ON th.id = tl.theme_id
          WHERE tl.ref_type = ? AND tl.ref_id = ? AND th.user_id = ?`
      ).all(from.refType, from.refId, userId);
      const ins = db.prepare(
        'INSERT OR IGNORE INTO theme_links(id, theme_id, ref_type, ref_id, created_at) VALUES (?,?,?,?,?)'
      );
      for (const r of rows) ins.run(newId(), r.theme_id, to.refType, to.refId, nowIso);
      assignments.copyAssignments(db, from, to, nowIso);
    })();
  }

  function deleteAll(db, userId, refs) {
    checkUser(userId);
    const grouped = byType(refs);
    const all = [
      ...grouped.topic.map((refId) => ({ refType: 'topic', refId })),
      ...grouped.todo.map((refId) => ({ refType: 'todo', refId })),
    ];
    const storedFiles = [];
    if (!all.length) return { storedFiles };
    db.transaction(() => {
      for (const type of ['topic', 'todo']) {
        const ids = grouped[type];
        if (!ids.length) continue;
        const ph = placeholders(ids.length);
        for (const a of db.prepare(
          `SELECT stored_as FROM attachments WHERE user_id = ? AND ref_type = ? AND ref_id IN (${ph})`
        ).all(userId, type, ...ids)) storedFiles.push(a.stored_as);
        db.prepare(`DELETE FROM attachments WHERE user_id = ? AND ref_type = ? AND ref_id IN (${ph})`).run(userId, type, ...ids);
        db.prepare(`DELETE FROM theme_links WHERE ref_type = ? AND ref_id IN (${ph})`).run(type, ...ids);
        db.prepare(`DELETE FROM stack_frames WHERE user_id = ? AND ref_type = ? AND ref_id IN (${ph})`).run(userId, type, ...ids);
        db.prepare(`DELETE FROM ai_artifacts WHERE user_id = ? AND ref_type = ? AND ref_id IN (${ph})`).run(userId, type, ...ids);
        db.prepare(`DELETE FROM graph_node_positions WHERE user_id = ? AND node_type = ? AND node_id IN (${ph})`).run(userId, type, ...ids);
      }
      summaries.deleteForRefs(db, userId, all);
      progress.deleteForRefs(db, all);
      assignments.deleteForRefs(db, all);
    })();
    return { storedFiles };
  }

  return { retarget, copyForCopy, deleteAll };
}

module.exports = { createChildDataOps };
