'use strict';
// Gemeinsame Test-Helfer fuer links_migration/links_repair/links_migration_legacy_client (Paket B2).
// Kein Testfile (kein *.test.js). childOps: automatisch das echte createChildDataOps (B1),
// sobald vorhanden und vollstaendig verdrahtbar; sonst Stub gemaess Schnittstelle 10.
// Die Tests selbst bleiben unveraendert. Der Stub dient zusaetzlich der Fehlerinjektion.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { runCoreMigrations } = require('../db/schema');
const { runArchiveMigrations } = require('../lib/archive/schema');
const { runLinksSchemaMigrations } = require('../lib/links/schema');

function mkDb({ links = true } = {}) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runCoreMigrations(db, { htmlToText: (s) => s });
  require('../lib/progress').runProgressMigrations(db);
  runArchiveMigrations(db);
  require('../lib/contacts').runContactMigrations(db);
  require('../lib/contacts/assignments').runAssignmentMigrations(db);
  require('../lib/momentum').runMomentumMigrations(db);
  if (links) runLinksSchemaMigrations(db);
  const u = db.prepare("INSERT INTO users(id, username, password_hash, created_at) VALUES (?,?,'x','t')");
  u.run('u1', 'u1');
  u.run('u2', 'u2');
  return db;
}

const REF_TABLES = ['progress_entries', 'attachments', 'stack_frames', 'contact_assignments', 'ai_artifacts', 'theme_links', 'progress_meta'];

function stubChildOps(calls = []) {
  return {
    retarget(db, userId, from, to) {
      calls.push(['retarget', from.refId, to.refId]);
      if (from.refType === to.refType && from.refId === to.refId) return;
      const f = [from.refType, from.refId]; const t = [to.refType, to.refId];
      db.prepare('UPDATE progress_entries SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?').run(...t, ...f);
      db.prepare('UPDATE OR IGNORE progress_meta SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?').run(...t, ...f);
      db.prepare('DELETE FROM progress_meta WHERE ref_type=? AND ref_id=?').run(...f);
      db.prepare('UPDATE OR IGNORE contact_assignments SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?').run(...t, ...f);
      db.prepare('DELETE FROM contact_assignments WHERE ref_type=? AND ref_id=?').run(...f);
      db.prepare('UPDATE OR IGNORE theme_links SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?').run(...t, ...f);
      db.prepare('DELETE FROM theme_links WHERE ref_type=? AND ref_id=?').run(...f);
      db.prepare('UPDATE attachments SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?').run(...t, ...f);
      db.prepare('UPDATE stack_frames SET ref_type=?, ref_id=? WHERE ref_type=? AND ref_id=?').run(...t, ...f);
      db.prepare('DELETE FROM ai_artifacts WHERE ref_type=? AND ref_id=?').run(...f);
      // wie momentum.transferCompletion: nicht-leeres completed_at wandert von -> nach (ueberschreibt das Ziel)
      const tbl = (r) => (r.refType === 'todo' ? 'todos' : 'topics');
      const src = db.prepare(`SELECT completed_at c FROM ${tbl(from)} WHERE id=?`).get(from.refId);
      if (src && src.c) {
        db.prepare(`UPDATE ${tbl(to)} SET completed_at=? WHERE id=?`).run(src.c, to.refId);
        db.prepare(`UPDATE ${tbl(from)} SET completed_at='' WHERE id=?`).run(from.refId);
      }
    },
    deleteAll(db, userId, refs) {
      calls.push(['deleteAll', ...refs.map((r) => r.refId)]);
      const storedFiles = [];
      for (const r of refs) {
        for (const a of db.prepare('SELECT stored_as FROM attachments WHERE ref_type=? AND ref_id=?').all(r.refType, r.refId)) storedFiles.push(a.stored_as);
        for (const t of REF_TABLES) {
          db.prepare(`DELETE FROM ${t} WHERE ref_type=? AND ref_id=?`).run(r.refType, r.refId);
        }
      }
      return { storedFiles };
    },
    copyForCopy() {},
  };
}

// Echtes createChildDataOps (B1), sobald lib/links/child-data.js existiert UND die DI-Module
// (B3/B4) die benoetigten Funktionen liefern; sonst Stub (Fehlerinjektion ueberschreibt Methoden des Ergebnisses).
function tryRealChildOps() {
  if (!fs.existsSync(path.join(__dirname, '../lib/links/child-data.js'))) return null;
  // Kein try/catch: existiert child-data.js, muss ein Defekt laut fehlschlagen.
  const { createChildDataOps } = require('../lib/links/child-data');
  const deps = {
    progress: require('../lib/progress'),
    assignments: require('../lib/contacts/assignments'),
    summaries: require('../lib/summaries'),
    momentum: require('../lib/momentum'),
  };
  const needed = [['progress', 'mergeRef'], ['progress', 'deleteForRefs'], ['assignments', 'moveAssignments'],
    ['assignments', 'copyAssignments'], ['assignments', 'deleteForRefs'], ['summaries', 'deleteForRefs'],
    ['momentum', 'transferCompletion']];
  const missing = needed.filter(([m, fn]) => typeof deps[m][fn] !== 'function').map(([m, fn]) => `${m}.${fn}`);
  if (missing.length) {
    console.warn(`[links-test] childOps-Stub statt createChildDataOps, fehlende DI-Funktionen: ${missing.join(', ')}`);
    return null;
  }
  return createChildDataOps(deps);
}

function makeChildOps(calls) {
  return tryRealChildOps() || stubChildOps(calls);
}

const meeting = (db, id, user, sort = 0, created = '2026-01-01') =>
  db.prepare('INSERT INTO meetings(id,user_id,title,color,sort_order,created_at) VALUES (?,?,?,?,?,?)')
    .run(id, user, `M ${id}`, '#111111', sort, created);
const archive = (db, mid, user = 'u1') =>
  db.prepare("INSERT INTO archive_state(ref_type,ref_id,user_id,archived_at) VALUES ('meeting',?,?,'t')").run(mid, user);

// Legacy-Thema (group_id/is_todo). f: Feld-Overrides.
function topic(db, id, mid, f = {}) {
  const r = {
    title: `T ${id}`, description: `D ${id}`, done: 0, result: '', result_date: '', created_at: '2026-01-01T00:00:00Z',
    updated_at: '', snoozed_until: '', sort_order: 0, group_id: null, is_todo: 0, completed_at: '', item_id: null, ...f,
  };
  db.prepare(`INSERT INTO topics(id,meeting_id,title,description,done,result,result_date,created_at,updated_at,snoozed_until,
      sort_order,group_id,is_todo,completed_at,item_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, mid, r.title, r.description, r.done, r.result, r.result_date, r.created_at, r.updated_at, r.snoozed_until,
      r.sort_order, r.group_id, r.is_todo, r.completed_at, r.item_id);
}
function todo(db, id, user, f = {}) {
  const r = { title: `Todo ${id}`, sort_order: 0, created_at: '2026-01-01T00:00:00Z', item_id: null, done: 0, ...f };
  db.prepare('INSERT INTO todos(id,user_id,title,sort_order,created_at,item_id,done) VALUES (?,?,?,?,?,?,?)')
    .run(id, user, r.title, r.sort_order, r.created_at, r.item_id, r.done);
}
const item = (db, id, user, type, ref) =>
  db.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES (?,?,?,?,'t','t')").run(id, user, type, ref);

// Kind-Daten
const progress = (db, id, ref, body = 'x', type = 'topic') =>
  db.prepare("INSERT INTO progress_entries(id,user_id,ref_type,ref_id,kind,source,body_html,body_text,created_at) VALUES (?,?,?,?,'note','manual',?,?,'2026-01-01')")
    .run(id, 'u1', type, ref, body, body);
const attach = (db, id, ref, stored, type = 'topic') =>
  db.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,mime_type,size,created_at) VALUES (?,?,?,?,?,?,'text/plain',1,'t')")
    .run(id, 'u1', type, ref, `${id}.txt`, stored);
const themeLink = (db, id, themeId, ref, type = 'topic') => {
  db.prepare("INSERT OR IGNORE INTO themes(id,user_id,title,created_at) VALUES (?,'u1',?,'t')").run(themeId, themeId);
  db.prepare("INSERT INTO theme_links(id,theme_id,ref_type,ref_id,created_at) VALUES (?,?,?,?,'t')").run(id, themeId, type, ref);
};
const contactAssign = (db, id, contactId, ref, type = 'topic') => {
  db.prepare("INSERT OR IGNORE INTO contacts(id,user_id,name,created_at) VALUES (?,'u1',?,'t')").run(contactId, contactId);
  db.prepare("INSERT INTO contact_assignments(id,user_id,contact_id,ref_type,ref_id,created_at) VALUES (?,?,?,?,?,'t')")
    .run(id, 'u1', contactId, type, ref);
};
const stackFrame = (db, id, ref, type = 'topic') =>
  db.prepare("INSERT INTO stack_frames(id,user_id,ref_type,ref_id,next_step_note,pushed_at) VALUES (?,'u1',?,?,'n','t')")
    .run(id, type, ref);

// Gesamt-Snapshot aller relevanten Tabellen (fuer "DB unveraendert"/Idempotenz).
function snapshot(db) {
  const out = {};
  for (const t of ['topics', 'todos', 'items', 'progress_entries', 'progress_meta', 'attachments', 'theme_links',
    'contact_assignments', 'stack_frames', 'ai_artifacts', 'links_migrations']) {
    out[t] = db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all();
  }
  return JSON.stringify(out);
}

module.exports = {
  mkDb, makeChildOps, stubChildOps, meeting, archive, topic, todo, item, progress, attach, themeLink,
  contactAssign, stackFrame, snapshot,
};
