'use strict';
// Gemeinsamer Helfer zum Entfernen gespeicherter Anhang-Dateien NACH einem
// DB-Commit (server.js, lib/archive). Best effort: Fehler werden nur mit dem
// Dateinamen (ohne Pfad) geloggt, nie geworfen.
const fs = require('fs');
const path = require('path');

/**
 * @param {string[]} files  gespeicherte Dateinamen (attachments.stored_as)
 * @param {string} uploadsDir  Upload-Verzeichnis (Pfad-Guard: nur darunter wird geloescht)
 */
function removeStoredFiles(files, uploadsDir) {
  if (typeof uploadsDir !== 'string' || !uploadsDir) throw new TypeError('removeStoredFiles: uploadsDir erforderlich');
  const root = path.resolve(uploadsDir);
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f !== 'string' || !f) continue;
    const full = path.resolve(root, f);
    if (!full.startsWith(root + path.sep)) continue; // Defense-in-depth
    try {
      fs.unlinkSync(full);
    } catch (e) {
      if (e && e.code === 'ENOENT') continue; // bereits weg
      console.error('[uploads] unlink failed:', path.basename(full));
    }
  }
}

module.exports = { removeStoredFiles };
