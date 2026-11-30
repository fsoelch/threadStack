'use strict';
// Gemeinsame Test-Helfer fuer links_ops_*/links_child_data/links_routes.
// Baut eine In-Memory-DB mit allen Migrationen (Reihenfolge wie server.js)
// und ein ChildOps-Buendel. Die DI-Vertraege aus Schnittstelle 13, die in B3/B4
// entstehen (progress.mergeRef, assignments.copyAssignments,
// momentum.transferCompletion), sind hier per Stub gemaess Vertrag umgesetzt.
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const clientIdem = require('../lib/client-idempotency');
const progress = require('../lib/progress');
const archive = require('../lib/archive');
const contacts = require('../lib/contacts');
const assignments = require('../lib/contacts/assignments');
const summaries = require('../lib/summaries');
const momentum = require('../lib/momentum');
const { runLinksSchemaMigrations } = require('../lib/links/schema');
const { createChildDataOps } = require('../lib/links/child-data');

function mkDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  clientIdem.runClientIdempotencyMigrations(db);
  progress.runProgressMigrations(db);
  archive.runArchiveMigrations(db);
  contacts.runContactMigrations(db);
  assignments.runAssignmentMigrations(db);
  momentum.runMomentumMigrations(db);
  runLinksSchemaMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1');
  u.run('u2', 'u2');
  return db;
}

function tbl(ref) { return ref.refType === 'topic' ? 'topics' : 'todos'; }

function stubDeps() {
  return {
    progress: {
      // Vertrag: wie retargetRef, PK-konfliktsicher fuer progress_meta
      mergeRef(db, from, to) {
        db.prepare('UPDATE progress_entries SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?')
          .run(to.refType, to.refId, from.refType, from.refId);
        db.prepare('UPDATE OR IGNORE progress_meta SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?')
          .run(to.refType, to.refId, from.refType, from.refId);
        db.prepare('DELETE FROM progress_meta WHERE ref_type=? AND ref_id=?').run(from.refType, from.refId);
      },
      deleteForRefs: progress.deleteForRefs,
    },
    assignments: {
      moveAssignments: assignments.moveAssignments,
      copyAssignments(db, from, to, nowIso) {
        const rows = db.prepare('SELECT user_id, contact_id FROM contact_assignments WHERE ref_type=? AND ref_id=?')
          .all(from.refType, from.refId);
        let copied = 0;
        for (const r of rows) {
          copied += db.prepare('INSERT OR IGNORE INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES (?,?,?,?,?,?)')
            .run(`ca${Math.random().toString(36).slice(2)}`, r.user_id, r.contact_id, to.refType, to.refId, nowIso).changes;
        }
        return { copied };
      },
      deleteForRefs: assignments.deleteForRefs,
    },
    summaries: { deleteForRefs: summaries.deleteForRefs },
    momentum: {
      transferCompletion(db, from, to) {
        const f = db.prepare(`SELECT completed_at FROM ${tbl(from)} WHERE id=?`).get(from.refId);
        if (f && f.completed_at) {
          db.prepare(`UPDATE ${tbl(to)} SET completed_at=? WHERE id=?`).run(f.completed_at, to.refId);
          db.prepare(`UPDATE ${tbl(from)} SET completed_at='' WHERE id=?`).run(from.refId);
        }
      },
    },
  };
}

function mkChildOps() { return createChildDataOps(stubDeps()); }

const NOW = '2026-01-01T10:00:00.000Z';

const meeting = (db, id, user = 'u1', sort = 0) =>
  db.prepare("INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,?,?,?,?)")
    .run(id, user, `M-${id}`, '#112233', sort, `2025-01-0${sort + 1}`);
const topic = (db, id, mid, o = {}) =>
  db.prepare(
    `INSERT INTO topics(id,meeting_id,title,description,created_at,item_id,done,sort_order,due_date,is_private,snoozed_until)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, mid, o.title || `T-${id}`, o.description || '', 't', o.item || null, o.done ? 1 : 0,
    o.sort || 0, o.due || '', o.priv ? 1 : 0, o.snooze || '');
const todo = (db, id, user = 'u1', o = {}) =>
  db.prepare(
    `INSERT INTO todos(id,user_id,title,description,created_at,item_id,done,sort_order,due_date,is_private)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user, o.title || `T-${id}`, o.description || '', 't', o.item || null, o.done ? 1 : 0,
    o.sort || 0, o.due || '', o.priv ? 1 : 0);
const item = (db, id, user, type, ref) =>
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,'t','t')")
    .run(id, user, type, ref);
const archiveMeeting = (db, mid, user = 'u1') =>
  db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting',?,?,'t')").run(mid, user);
const T = (id) => ({ refType: 'topic', refId: id });
const D = (id) => ({ refType: 'todo', refId: id });

function count(db, sql, ...p) { return db.prepare(sql).get(...p).c; }

module.exports = {
  mkDb, mkChildOps, stubDeps, NOW, meeting, topic, todo, item, archiveMeeting, T, D, count,
};
