'use strict';
// Restore-Logik fuer DB-Backups (Arbeitspaket B1). Laeuft IM LAUFENDEN
// PROZESS auf der bestehenden `db`-Instanz (kein Connection-Swap, kein
// Serverneustart) - `db` wird in server.js als `const` an ueber ein Dutzend
// Module durchgereicht; ein Reassign wuerde bereits gemountete Router mit
// der alten Referenz zuruecklassen (siehe Architektur-Entscheidung).
//
// Sicherheitsgarantie: `validateBackupFile` ruehrt die Live-DB NIE an und
// laeuft IMMER vor jeder Aenderung. Der eigentliche Datenuebertrag laeuft in
// EINER `db.transaction()` - wirft sie, ist automatisch NICHTS committet
// (SQLite-Transaktionsgarantie). Nur eine ERST NACH dem Commit erkannte
// FK-Inkonsistenz (foreign_key_check) braucht einen expliziten Revert-Pfad
// ueber das automatisch VOR dem Restore erstellte Sicherheits-Backup.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { createBackup } = require('./store');

const REQUIRED_TABLES = ['users', 'meetings', 'todos', 'topics', 'themes'];

class RestoreValidationError extends Error {
  constructor(reason) {
    super(`Ungültige Backup-Datei: ${reason}`);
    this.code = 'RESTORE_VALIDATION_FAILED';
    this.reason = reason;
  }
}

// Security-Review-Fund (Hoch): frueher meldete der Revert-Pfad unten IMMER
// `reverted:true`, sobald ein Revert-VERSUCH stattfand - auch wenn dieser
// zweite Kopiervorgang selbst fehlschlug (z.B. Sicherheits-Backup-Datei
// waehrend des Laufs entfernt). Damit koennte ein Admin faelschlich glauben,
// die Live-DB sei wieder im urspruenglichen Zustand, obwohl sie tatsaechlich
// im fehlerhaften Zwischenzustand des gescheiterten Restores verharrt.
// `dbState` unterscheidet daher DREI, nicht zwei Faelle:
// - 'unchanged': Haupttransaktion selbst warf (automatischer Rollback durch
//   SQLite) - Live-DB ist unveraendert wie vor dem Restore-Versuch.
// - 'reverted': Haupttransaktion committete etwas Fehlerhaftes
//   (foreign_key_check schlug an), der anschliessende Revert-Versuch auf
//   das automatische Vor-Restore-Backup war TATSAECHLICH erfolgreich.
// - 'needs_manual_recovery': wie oben, aber der Revert-Versuch selbst
//   scheiterte ebenfalls - die Live-DB enthaelt den fehlerhaften
//   Zwischenzustand, KEINE automatische Korrektur moeglich. `reverted`
//   bleibt als abwaertskompatibles boolesches Feld erhalten (nur bei
//   dbState==='reverted' true), `preRestoreBackup` benennt die Datei, aus
//   der ein Mensch mit Serverzugriff manuell wiederherstellen muesste.
class RestoreFailedError extends Error {
  constructor(dbState, preRestoreBackupFilename) {
    const messages = {
      unchanged: 'Wiederherstellung fehlgeschlagen. Es wurde keine Änderung vorgenommen.',
      reverted: 'Wiederherstellung fehlgeschlagen und automatisch zurückgesetzt.',
      needs_manual_recovery: 'Wiederherstellung UND die automatische Rücksicherung sind fehlgeschlagen. Die Datenbank muss manuell aus dem Sicherheits-Backup wiederhergestellt werden.',
    };
    super(messages[dbState] || messages.unchanged);
    this.code = 'RESTORE_FAILED';
    this.dbState = dbState;
    this.reverted = dbState === 'reverted';
    this.preRestoreBackup = preRestoreBackupFilename || null;
  }
}

// Prueft Integritaet + Kompatibilitaet einer Backup-Datei, OHNE die Live-DB
// anzuruehren. Oeffnet die Datei standalone read-only und schliesst sie
// wieder - kein ATTACH, kein Zugriff auf `db`.
//
// SQLite oeffnet Dateien lazy: eine Datei, die gar keine SQLite-Datenbank
// ist, wirft NICHT beim `new Database(...)`-Konstruktor, sondern erst bei
// der ersten tatsaechlichen Abfrage (hier `PRAGMA integrity_check`) einen
// rohen `SqliteError` ("file is not a database") - deshalb umschliesst EIN
// try/catch den gesamten Pruefblock, nicht nur die Konstruktion.
function validateBackupFile(filePath) {
  if (!fs.existsSync(filePath)) throw new RestoreValidationError('Datei nicht gefunden.');
  let testDb;
  try {
    testDb = new Database(filePath, { readonly: true });
  } catch (_) {
    throw new RestoreValidationError('Datei ist keine gültige SQLite-Datenbank.');
  }
  try {
    let integrity;
    try {
      integrity = testDb.pragma('integrity_check');
    } catch (_) {
      throw new RestoreValidationError('Datei ist keine gültige SQLite-Datenbank.');
    }
    const ok = Array.isArray(integrity) && integrity.length === 1 && integrity[0].integrity_check === 'ok';
    if (!ok) throw new RestoreValidationError('Integritätsprüfung fehlgeschlagen.');

    const tables = new Set(
      testDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    for (const required of REQUIRED_TABLES) {
      if (!tables.has(required)) throw new RestoreValidationError(`Tabelle "${required}" fehlt.`);
    }
  } finally {
    testDb.close();
  }
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

// Nur vollstaendige, schemagleiche Sicherungen wiederherstellen. Der
// Suchindex wird anschliessend neu aufgebaut; sqlite_sequence muss dagegen
// nach den Anwendungstabellen aus derselben Sicherung uebernommen werden.
function copyAllTables(db) {
  const copy = db.transaction(() => {
    const tableFilter = "type='table' AND (substr(name, 1, 7) <> 'sqlite_' OR name = 'sqlite_sequence') AND substr(name, 1, 12) <> 'search_index'";
    const liveTables = db.prepare(`SELECT name, sql FROM main.sqlite_master WHERE ${tableFilter}`).all();
    const sourceTables = new Map(
      db.prepare(`SELECT name, sql FROM restore_src.sqlite_master WHERE ${tableFilter}`)
        .all().map((row) => [row.name, row.sql])
    );

    if (liveTables.length !== sourceTables.size) {
      throw new RestoreValidationError('Das Backup-Schema stimmt nicht mit der Live-Datenbank überein.');
    }

    const tablesToCopy = [];
    for (const table of liveTables) {
      if (!sourceTables.has(table.name) || sourceTables.get(table.name) !== table.sql ||
          !table.sql || /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(table.sql)) {
        throw new RestoreValidationError('Das Backup-Schema stimmt nicht mit der Live-Datenbank überein.');
      }
      const qt = quoteIdent(table.name);
      const liveCols = db.prepare(`PRAGMA main.table_xinfo(${qt})`).all();
      const sourceCols = db.prepare(`PRAGMA restore_src.table_xinfo(${qt})`).all();
      if (!liveCols.length || liveCols.length !== sourceCols.length ||
          liveCols.some((col, i) => col.name !== sourceCols[i].name || col.hidden !== sourceCols[i].hidden)) {
        throw new RestoreValidationError('Das Backup-Schema stimmt nicht mit der Live-Datenbank überein.');
      }
      const cols = liveCols.filter((col) => col.hidden === 0).map((col) => col.name);
      if (!cols.length) throw new RestoreValidationError('Das Backup-Schema enthält keine kopierbaren Spalten.');
      tablesToCopy.push({ name: table.name, qt, colList: cols.map(quoteIdent).join(',') });
    }

    // INSERTs in AUTOINCREMENT-Tabellen koennen sqlite_sequence veraendern.
    const ordered = tablesToCopy.filter((table) => table.name !== 'sqlite_sequence')
      .concat(tablesToCopy.filter((table) => table.name === 'sqlite_sequence'));
    for (const { qt, colList } of ordered) {
      db.prepare(`DELETE FROM main.${qt}`).run();
      db.prepare(`INSERT INTO main.${qt}(${colList}) SELECT ${colList} FROM restore_src.${qt}`).run();
    }
  });
  copy();
}

// Fuehrt den eigentlichen Datenuebertrag von `sourcePath` nach `db` (main)
// durch. `PRAGMA foreign_keys` kann laut SQLite NICHT innerhalb einer
// laufenden Transaktion umgeschaltet werden - deshalb liegt OFF/ON bewusst
// AUSSERHALB der `db.transaction()`-Closure.
function applyRestoreTransaction(db, sourcePath) {
  db.pragma('foreign_keys = OFF');
  try {
    db.prepare('ATTACH DATABASE ? AS restore_src').run(sourcePath);
    try {
      copyAllTables(db);
    } finally {
      db.prepare('DETACH DATABASE restore_src').run();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * @param {import('better-sqlite3').Database} db laufende Live-DB-Instanz
 * @param {object} opts
 * @param {string} opts.sourcePath absoluter Pfad zur zu ladenden Backup-Datei
 * @param {string} opts.backupsDir Verzeichnis fuer das automatische Vor-Restore-Backup
 * @param {(db: import('better-sqlite3').Database) => void} opts.rebuildSearchIndex
 * @param {() => Date} [opts.now]
 * @returns {Promise<{preRestoreBackup: string, reverted: boolean}>}
 */
async function restoreFromFile(db, { sourcePath, backupsDir, rebuildSearchIndex, now = () => new Date() }) {
  validateBackupFile(sourcePath); // wirft VOR jeder Aenderung an der Live-DB.

  const preRestoreBackup = await createBackup(db, { backupsDir, type: 'prerestore', now });
  const preRestorePath = path.join(backupsDir, preRestoreBackup.filename);

  try {
    applyRestoreTransaction(db, sourcePath);
  } catch (err) {
    // Die Transaktion selbst ist automatisch zurückgerollt (SQLite-Garantie)
    // - nichts wurde committet, die Live-DB ist unverändert wie zuvor.
    if (err instanceof RestoreValidationError) throw err;
    throw new RestoreFailedError('unchanged');
  }

  // Fehlerhafter Zwischenzustand: entweder FK-Verletzung ODER die
  // Nachbearbeitung (Suchindex + Verlinkungs-Reparatur, Hook rebuildSearchIndex)
  // wirft. Beides wird gleich behandelt - Revert auf das Vor-Restore-Backup mit
  // dem Drei-Zustands-Muster. Ein Hook-Fehler wird NIE geschluckt: sonst bliebe
  // ein unreparierter Bestand (z.B. veraltete Verlinkungen) im Live-System.
  let postFailed = false;
  const violations = db.pragma('foreign_key_check');
  if (violations && violations.length) {
    postFailed = true;
  } else {
    try {
      rebuildSearchIndex(db);
    } catch (postErr) {
      postFailed = true;
      console.error('[backup] Nachbearbeitung nach Restore fehlgeschlagen:', postErr && postErr.message);
    }
  }

  if (postFailed) {
    let revertSucceeded = false;
    try {
      applyRestoreTransaction(db, preRestorePath);
      rebuildSearchIndex(db);
      revertSucceeded = true;
    } catch (revertErr) {
      // Der urspruengliche Restore-Fehler wird unten ohnehin gemeldet -
      // dieser Log-Eintrag dokumentiert zusaetzlich, dass auch der
      // Rueckrollversuch selbst fehlschlug (siehe dbState-Erklaerung oben).
      console.error('[backup] Revert nach fehlgeschlagenem Restore ist selbst fehlgeschlagen:', revertErr && revertErr.message);
    }
    throw new RestoreFailedError(revertSucceeded ? 'reverted' : 'needs_manual_recovery', preRestoreBackup.filename);
  }

  return { preRestoreBackup: preRestoreBackup.filename, reverted: false };
}

module.exports = {
  validateBackupFile,
  restoreFromFile,
  RestoreValidationError,
  RestoreFailedError,
};
