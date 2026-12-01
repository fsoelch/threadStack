'use strict';
// Paket B2: Kompatibilitaet fuer aeltere Clients (erwarten groupId/isTodo) - bis B5 als
// Datenebenen-Test: Alt-IDs, Gruppen-ID-Kontinuitaet und Sichtbarkeit je Ablageort.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./links_migrate_helpers');
const { runLinksMigrations } = require('../lib/links/migrate');

test('Alt-Clients: Topic-IDs/URLs bleiben, groupId (=items.id) bleibt stabil, Item an jedem Ablageort sichtbar', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1'); H.meeting(db, 'm2', 'u1', 1);
  H.topic(db, 'p1', 'm1', { group_id: 'grp-old', created_at: '1', title: 'Teilen' });
  H.topic(db, 'p2', 'm2', { group_id: 'grp-old', created_at: '2', title: 'Teilen', is_todo: 1 });
  runLinksMigrations(db, { childOps: H.makeChildOps(), now: () => new Date() });

  // Alt-Client-Sicht je Meeting: Zeile existiert unter alter ID, Gruppen-ID ist die frueher bekannte
  for (const [mid, id] of [['m1', 'p1'], ['m2', 'p2']]) {
    const r = db.prepare('SELECT id, title, item_id FROM topics WHERE meeting_id = ?').get(mid);
    assert.equal(r.id, id);
    assert.equal(r.item_id, 'grp-old'); // = frueherer group_id
    assert.equal(r.title, 'Teilen');
  }
  // "Als Todo"-Anzeige: Item erscheint weiterhin in Meine ToDos
  const td = db.prepare("SELECT title FROM todos WHERE user_id = 'u1' AND item_id = 'grp-old'").all();
  assert.equal(td.length, 1);
  assert.equal(td[0].title, 'Teilen');
  // Legacy-Spalten sind leer (neue Server lesen sie nicht mehr): kein Absturz durch Altwerte
  const legacy = db.prepare('SELECT group_id, is_todo FROM topics').all();
  assert.ok(legacy.every((l) => l.group_id === null && l.is_todo === 0));
});

test('Alt-Client: Einzelthema mit is_todo ist weiter als Thema UND in Meine ToDos auffindbar', () => {
  const db = H.mkDb();
  H.meeting(db, 'm1', 'u1');
  H.topic(db, 'p1', 'm1', { is_todo: 1, title: 'Aufgabe' });
  runLinksMigrations(db, { childOps: H.makeChildOps(), now: () => new Date() });
  assert.equal(db.prepare("SELECT title FROM topics WHERE id='p1'").get().title, 'Aufgabe');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM todos WHERE title='Aufgabe'").get().c, 1);
});
