'use strict';
// Paket B5 (Nachbesserung): Restore-Verdrahtung ueber die ECHTE Backup-Restore-Route
// (Alt-Backup mit group_id/is_todo + Geister-Item mit Anhang) und Boot-Migration
// (DB mit Altspalten vorbefuellt -> loadServer).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const Database = require('better-sqlite3');
const H = require('./helpers');

function freshRequire() {
  for (const k of Object.keys(require.cache)) {
    if (k.includes('/server.js') || k.includes('/ai/')) delete require.cache[k];
  }
  return H.loadServer(H.REPO_ROOT);
}

test('Restore ueber die echte Route: Alt-Backup (group_id/is_todo, Geister-Item mit Anhang) wird repariert, Dateien geloescht', async (t) => {
  const dir = H.setupEnv();
  t.after(() => H.cleanup(dir));
  const { app, db } = H.loadServer(H.REPO_ROOT);
  const admin = H.ensureTestAdmin(db);
  let agent = await H.login(request, app, admin.username, admin.password);
  const m1 = (await agent.post('/api/meetings').send({ title: 'R1', color: '#6366f1' })).body.id;
  const m2 = (await agent.post('/api/meetings').send({ title: 'R2', color: '#6366f1' })).body.id;
  const a = (await agent.post(`/api/meetings/${m1}/topics`).send({ title: 'Gruppe' })).body.id;
  const b = (await agent.post(`/api/meetings/${m2}/topics`).send({ title: 'Gruppe' })).body.id;
  const c = (await agent.post(`/api/meetings/${m1}/topics`).send({ title: 'AlsTodo' })).body.id;

  const created = await agent.post('/api/backup');
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const filename = created.body.backup.filename;

  // Backup in den Zustand "vor dem Verlinkungskonzept" (+ verwaistes Item mit Anhang) bringen
  const uploads = path.join(process.env.DATA_DIR, 'uploads');
  const ghostFile = 'ghost-file.bin';
  fs.writeFileSync(path.join(uploads, ghostFile), 'x');
  const bdb = new Database(path.join(process.env.DATA_DIR, 'backups', filename));
  bdb.prepare("UPDATE topics SET group_id='grp-alt' WHERE id IN (?,?)").run(a, b);
  bdb.prepare('UPDATE topics SET is_todo=1 WHERE id=?').run(c);
  bdb.prepare("INSERT INTO items(id,user_id,anchor_ref_type,anchor_ref_id,created_at,updated_at) VALUES ('ghost',?,'topic','gone','t','t')").run(admin.id);
  bdb.prepare("INSERT INTO attachments(id,user_id,ref_type,ref_id,filename,stored_as,mime_type,size,created_at) VALUES ('att-ghost',?,'topic','gone','g.bin',?,'application/octet-stream',1,'t')")
    .run(admin.id, ghostFile);
  bdb.close();

  const restore = await agent.post(`/api/backup/${filename}/restore`);
  assert.equal(restore.status, 200, JSON.stringify(restore.body));

  assert.equal(db.prepare("SELECT COUNT(*) c FROM items WHERE id='ghost'").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM attachments WHERE id='att-ghost'").get().c, 0);
  assert.equal(fs.existsSync(path.join(uploads, ghostFile)), false, 'storedFiles der Reparatur geloescht');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM topics WHERE group_id IS NOT NULL OR is_todo=1').get().c, 0);
  const item = db.prepare("SELECT id FROM items WHERE id='grp-alt'").get();
  assert.ok(item, 'Gruppe wurde zu einem Item');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM topics WHERE item_id='grp-alt'").get().c, 2);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM todos WHERE title='AlsTodo' AND item_id IS NOT NULL").get().c, 1);

  // Sitzungen wurden invalidiert -> neu anmelden; API zeigt das reparierte Modell
  agent = await H.login(request, app, admin.username, admin.password);
  const list = (await agent.get('/api/meetings')).body.flatMap((m) => m.topics);
  assert.equal(list.find((x) => x.id === a).groupId, 'grp-alt');
  assert.equal(list.find((x) => x.id === a).linkInfo.linked, true);
});

test('Boot: DB mit Altspalten vorbefuellt -> loadServer migriert; GET /meetings liefert groupId/linkInfo, Todo-Ablage existiert', async (t) => {
  const dir = H.setupEnv();
  t.after(() => H.cleanup(dir));
  // 1. Start: Schema anlegen und Alt-Daten eintragen
  const first = H.loadServer(H.REPO_ROOT);
  const admin = H.ensureTestAdmin(first.db);
  const agent1 = await H.login(request, first.app, admin.username, admin.password);
  const m1 = (await agent1.post('/api/meetings').send({ title: 'B1', color: '#6366f1' })).body.id;
  const m2 = (await agent1.post('/api/meetings').send({ title: 'B2', color: '#6366f1' })).body.id;
  const p1 = (await agent1.post(`/api/meetings/${m1}/topics`).send({ title: 'Teilen' })).body.id;
  const p2 = (await agent1.post(`/api/meetings/${m2}/topics`).send({ title: 'Teilen' })).body.id;
  const p3 = (await agent1.post(`/api/meetings/${m1}/topics`).send({ title: 'Einzel-Todo' })).body.id;
  first.db.prepare("UPDATE topics SET group_id='grp-boot' WHERE id IN (?,?)").run(p1, p2);
  first.db.prepare('UPDATE topics SET is_todo=1 WHERE id IN (?,?)').run(p2, p3);

  // 2. Neustart gegen dieselbe Datenbankdatei
  const second = freshRequire();
  assert.equal(second.db.prepare('SELECT COUNT(*) c FROM topics WHERE group_id IS NOT NULL OR is_todo=1').get().c, 0);
  const agent2 = await H.login(request, second.app, admin.username, admin.password);
  const topics = (await agent2.get('/api/meetings')).body.flatMap((m) => m.topics);
  const t1 = topics.find((x) => x.id === p1);
  assert.equal(t1.groupId, 'grp-boot');
  assert.equal(t1.isTodo, false);
  assert.equal(t1.linkInfo.linked, true);
  assert.ok(t1.linkInfo.placements.some((p) => p.location === 'todos'), 'Todo-Ablage in linkInfo');
  const todos = (await agent2.get('/api/todos')).body;
  assert.equal(todos.filter((x) => x.title === 'Teilen').length, 1);
  assert.equal(todos.filter((x) => x.title === 'Einzel-Todo').length, 1);
  // Alt-Client-PUT (isTodo mitgesendet) bleibt harmlos
  const put = await agent2.put(`/api/meetings/${m1}/topics/${p3}`).send({ title: 'Einzel-Todo', isTodo: false });
  assert.equal(put.status, 200);
  assert.equal((await agent2.get('/api/todos')).body.filter((x) => x.title === 'Einzel-Todo').length, 1);
});

test('Restore ueber die echte Route: werfende Reparatur -> Revert, Antwort reverted, Bestand wie vor Restore', async (t) => {
  const dir = H.setupEnv();
  t.after(() => H.cleanup(dir));
  const { app, db } = H.loadServer(H.REPO_ROOT);
  const admin = H.ensureTestAdmin(db);
  const agent = await H.login(request, app, admin.username, admin.password);
  await agent.post('/api/meetings').send({ title: 'Vorher', color: '#6366f1' });
  const created = await agent.post('/api/backup');
  const filename = created.body.backup.filename;
  // Zustand NACH dem Backup, der nach dem fehlgeschlagenen Restore erhalten bleiben muss
  await agent.post('/api/meetings').send({ title: 'Nachher', color: '#6366f1' });

  const migrate = require('../lib/links/migrate');
  const orig = migrate.repairAfterRestore;
  let calls = 0;
  migrate.repairAfterRestore = (...a) => { calls++; if (calls === 1) throw new Error('kaputt'); return orig(...a); };
  t.after(() => { migrate.repairAfterRestore = orig; });

  const res = await agent.post(`/api/backup/${filename}/restore`);
  assert.notEqual(res.status, 200);
  assert.equal(JSON.stringify(res.body).includes('reverted'), true, JSON.stringify(res.body));
  assert.equal(calls, 2, 'Reparatur nach Revert erneut ausgefuehrt');
  const titles = db.prepare('SELECT title FROM meetings').all().map((r) => r.title);
  assert.ok(titles.includes('Vorher') && titles.includes('Nachher'), 'Bestand wie vor dem Restore');
});
