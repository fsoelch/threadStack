'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const {
  validateBackupFile, restoreFromFile, RestoreValidationError, RestoreFailedError,
} = require('../lib/backup/restore');

const REQUIRED_SCHEMA = `
  CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL);
  CREATE TABLE meetings (id TEXT PRIMARY KEY, title TEXT NOT NULL);
  CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL);
  CREATE TABLE topics (id TEXT PRIMARY KEY, title TEXT NOT NULL);
  CREATE TABLE themes (id TEXT PRIMARY KEY, title TEXT NOT NULL);
`;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'backup-restore-test-'));
}
function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

function makeValidBackupFile(filePath, { userTitle = 'orig' } = {}) {
  const db = new Database(filePath);
  db.exec(REQUIRED_SCHEMA);
  db.prepare("INSERT INTO users VALUES ('u1', ?)").run(userTitle);
  db.close();
}

test('validateBackupFile: gültige Datei mit allen Pflichttabellen passt', (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const p = path.join(dir, 'backup.sqlite');
  makeValidBackupFile(p);
  assert.doesNotThrow(() => validateBackupFile(p));
});

test('validateBackupFile: fehlende Datei -> RestoreValidationError, keine Ausnahme sonstiger Art', (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  assert.throws(() => validateBackupFile(path.join(dir, 'does-not-exist.sqlite')), RestoreValidationError);
});

test('validateBackupFile: keine gültige SQLite-Datei -> RestoreValidationError', (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const p = path.join(dir, 'garbage.sqlite');
  fs.writeFileSync(p, 'dies ist keine sqlite datei, nur zufaelliger text');
  assert.throws(() => validateBackupFile(p), RestoreValidationError);
});

test('validateBackupFile: fehlende Pflichttabelle -> RestoreValidationError', (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const p = path.join(dir, 'incomplete.sqlite');
  const db = new Database(p);
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY)'); // themes/meetings/todos/topics fehlen
  db.close();
  assert.throws(() => validateBackupFile(p), (err) => err instanceof RestoreValidationError && /themes|meetings|todos|topics/.test(err.reason));
});

test('restoreFromFile: Validierungsfehler lässt Live-DB komplett unverändert, kein Vor-Restore-Backup', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live')").run();

  const backupsDir = path.join(dir, 'backups');
  const badSource = path.join(dir, 'bad.sqlite');
  fs.writeFileSync(badSource, 'garbage');

  let rebuildCalls = 0;
  await assert.rejects(
    restoreFromFile(liveDb, { sourcePath: badSource, backupsDir, rebuildSearchIndex: () => { rebuildCalls++; } }),
    RestoreValidationError
  );

  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'live');
  assert.equal(rebuildCalls, 0);
  assert.ok(!fs.existsSync(backupsDir) || fs.readdirSync(backupsDir).length === 0);
});

test('restoreFromFile: Happy Path ersetzt Live-Daten durch Backup-Inhalt und legt Vor-Restore-Backup an', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live-vorher')").run();

  const backupsDir = path.join(dir, 'backups');
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  makeValidBackupFile(sourcePath, { userTitle: 'aus-backup' });

  let rebuildCalls = 0;
  const result = await restoreFromFile(liveDb, {
    sourcePath, backupsDir, rebuildSearchIndex: () => { rebuildCalls++; },
  });

  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'aus-backup');
  assert.equal(rebuildCalls, 1);
  assert.equal(result.reverted, false);
  assert.ok(fs.existsSync(path.join(backupsDir, result.preRestoreBackup)));

  // Das Vor-Restore-Backup enthält den ALTEN (Vor-Restore-)Stand.
  const preDb = new Database(path.join(backupsDir, result.preRestoreBackup), { readonly: true });
  assert.equal(preDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'live-vorher');
  preDb.close();
});

test('restoreFromFile: nach Commit erkannte FK-Verletzung wird automatisch zurückgerollt (reverted:true)', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));

  // Die Sicherung hat dasselbe Schema, enthält aber eine ungültige
  // Fremdschlüsselreferenz, die nach dem Kopieren erkannt werden muss.
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.exec(`CREATE TABLE assignments (id TEXT PRIMARY KEY, todo_id TEXT NOT NULL REFERENCES todos(id));`);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live-vorher')").run();
  liveDb.prepare("INSERT INTO todos VALUES ('t-live','Live-Todo')").run();
  liveDb.prepare("INSERT INTO assignments VALUES ('a1','t-live')").run();

  const backupsDir = path.join(dir, 'backups');
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  const srcDb = new Database(sourcePath);
  srcDb.exec(REQUIRED_SCHEMA);
  srcDb.exec('CREATE TABLE assignments (id TEXT PRIMARY KEY, todo_id TEXT NOT NULL REFERENCES todos(id));');
  srcDb.pragma('foreign_keys = OFF');
  srcDb.prepare("INSERT INTO users VALUES ('u1','aus-backup')").run();
  srcDb.prepare("INSERT INTO todos VALUES ('t-other','Anderes Todo')").run();
  srcDb.prepare("INSERT INTO assignments VALUES ('a1','fehlendes-todo')").run();
  srcDb.close();

  let rebuildCalls = 0;
  let caughtErr;
  await assert.rejects(
    restoreFromFile(liveDb, { sourcePath, backupsDir, rebuildSearchIndex: () => { rebuildCalls++; } }).catch((e) => { caughtErr = e; throw e; }),
    (err) => err instanceof RestoreFailedError && err.reverted === true
  );
  assert.equal(caughtErr.dbState, 'reverted');
  assert.match(caughtErr.preRestoreBackup, /^backup-prerestore-/);

  // Zurückgerollt: Live-DB zeigt wieder den ORIGINALEN Stand (nicht den defekten Restore-Zwischenstand).
  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'live-vorher');
  assert.equal(liveDb.prepare('SELECT COUNT(*) c FROM todos').get().c, 1);
  assert.equal(liveDb.prepare('SELECT COUNT(*) c FROM assignments').get().c, 1);
  assert.deepEqual(liveDb.pragma('foreign_key_check'), []);
  // rebuildSearchIndex wird sowohl nach dem gescheiterten als auch nach dem
  // revertierenden Restore-Durchlauf aufgerufen.
  assert.equal(rebuildCalls, 1);
});

test('restoreFromFile: schlaegt der Revert-VERSUCH selbst fehl (z.B. Backup-Datei waehrend des Laufs beschaedigt), wird das NICHT als reverted:true gemeldet (Security-Review-Fund)', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));

  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.exec(`CREATE TABLE assignments (id TEXT PRIMARY KEY, todo_id TEXT NOT NULL REFERENCES todos(id));`);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live-vorher')").run();
  liveDb.prepare("INSERT INTO todos VALUES ('t-live','Live-Todo')").run();
  liveDb.prepare("INSERT INTO assignments VALUES ('a1','t-live')").run();

  const backupsDir = path.join(dir, 'backups');
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  const srcDb = new Database(sourcePath);
  srcDb.exec(REQUIRED_SCHEMA);
  srcDb.exec('CREATE TABLE assignments (id TEXT PRIMARY KEY, todo_id TEXT NOT NULL REFERENCES todos(id));');
  srcDb.pragma('foreign_keys = OFF');
  srcDb.prepare("INSERT INTO users VALUES ('u1','aus-backup')").run();
  srcDb.prepare("INSERT INTO assignments VALUES ('a1','fehlendes-todo')").run();
  srcDb.close();

  // Simuliert einen Revert-VERSUCH, der selbst scheitert: das zweite ATTACH
  // (Ziel = das automatische Vor-Restore-Backup) wirft absichtlich, das
  // ERSTE ATTACH (Ziel = die hochgeladene/gewaehlte Restore-Datei) bleibt
  // unangetastet.
  const origPrepare = liveDb.prepare.bind(liveDb);
  let attachCalls = 0;
  liveDb.prepare = function (sql) {
    const stmt = origPrepare(sql);
    if (sql === 'ATTACH DATABASE ? AS restore_src') {
      const origRun = stmt.run.bind(stmt);
      stmt.run = function (p) {
        attachCalls += 1;
        if (attachCalls === 2) throw new Error('simulierter Revert-Fehler');
        return origRun(p);
      };
    }
    return stmt;
  };

  let caughtErr;
  await assert.rejects(
    restoreFromFile(liveDb, { sourcePath, backupsDir, rebuildSearchIndex: () => {} }).catch((e) => { caughtErr = e; throw e; }),
    (err) => err instanceof RestoreFailedError
  );
  assert.equal(caughtErr.reverted, false);
  assert.equal(caughtErr.dbState, 'needs_manual_recovery');
  assert.match(caughtErr.preRestoreBackup, /^backup-prerestore-/);
  // Live-DB verharrt im FEHLERHAFTEN Zwischenzustand (NICHT zurueckgerollt) -
  // das ist der Kern des Fundes: reverted MUSS false sein, nicht true.
  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'aus-backup');
});


test('restoreFromFile: lehnt eine fehlende Live-Tabelle ab und belässt den gesamten Bestand', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.exec('CREATE TABLE private_items (id TEXT PRIMARY KEY, secret TEXT)');
  liveDb.prepare("INSERT INTO users VALUES ('u1','live')").run();
  liveDb.prepare("INSERT INTO private_items VALUES ('p1','original')").run();
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  makeValidBackupFile(sourcePath, { userTitle: 'aus-backup' });
  await assert.rejects(restoreFromFile(liveDb, { sourcePath, backupsDir: path.join(dir, 'backups'), rebuildSearchIndex: () => {} }), RestoreValidationError);
  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'live');
  assert.equal(liveDb.prepare('SELECT secret FROM private_items WHERE id=?').get('p1').secret, 'original');
  liveDb.close();
});

test('restoreFromFile: lehnt unbekannte Tabellen ab und verändert Live-Daten nicht', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live')").run();

  const backupsDir = path.join(dir, 'backups');
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  const srcDb = new Database(sourcePath);
  srcDb.exec(REQUIRED_SCHEMA);
  srcDb.exec(`CREATE TABLE evil_table (id TEXT PRIMARY KEY, payload TEXT)`);
  srcDb.prepare("INSERT INTO evil_table VALUES ('x','sollte niemals live landen')").run();
  srcDb.prepare("INSERT INTO users VALUES ('u1','aus-backup')").run();
  srcDb.close();

  await assert.rejects(restoreFromFile(liveDb, { sourcePath, backupsDir, rebuildSearchIndex: () => {} }), RestoreValidationError);

  const evilExists = liveDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='evil_table'").get();
  assert.equal(evilExists, undefined);
  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'live');
});

test('restoreFromFile: werfende Nachbearbeitung/Reparatur (Hook) -> Revert, dbState reverted, Bestand wie vor dem Restore', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live-vorher')").run();
  const backupsDir = path.join(dir, 'backups');
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  makeValidBackupFile(sourcePath, { userTitle: 'aus-backup' });

  let calls = 0;
  let caught;
  await assert.rejects(
    restoreFromFile(liveDb, {
      sourcePath, backupsDir,
      // 1. Aufruf (nach Restore) wirft, 2. Aufruf (nach Revert) gelingt.
      rebuildSearchIndex: () => { calls++; if (calls === 1) throw new Error('Reparatur kaputt'); },
    }),
    (err) => { caught = err; return err instanceof RestoreFailedError; }
  );
  assert.equal(caught.dbState, 'reverted');
  assert.equal(caught.reverted, true);
  assert.equal(calls, 2);
  assert.equal(liveDb.prepare('SELECT username FROM users WHERE id=?').get('u1').username, 'live-vorher');
});

test('restoreFromFile: werfende Reparatur UND werfender Revert-Hook -> needs_manual_recovery', async (t) => {
  const dir = tempDir();
  t.after(() => cleanup(dir));
  const liveDb = new Database(path.join(dir, 'live.db'));
  liveDb.exec(REQUIRED_SCHEMA);
  liveDb.prepare("INSERT INTO users VALUES ('u1','live-vorher')").run();
  const backupsDir = path.join(dir, 'backups');
  const sourcePath = path.join(dir, 'restore-source.sqlite');
  makeValidBackupFile(sourcePath);
  let caught;
  await assert.rejects(
    restoreFromFile(liveDb, { sourcePath, backupsDir, rebuildSearchIndex: () => { throw new Error('x'); } }),
    (err) => { caught = err; return err instanceof RestoreFailedError; }
  );
  assert.equal(caught.dbState, 'needs_manual_recovery');
  assert.equal(caught.reverted, false);
});
