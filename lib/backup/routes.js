'use strict';
// HTTP-Schicht fuer DB-Backup/Restore (Arbeitspaket B1).
//
// Alles wird von AUSSEN injiziert (Dependency Injection, Muster aus
// lib/archive/routes.js) - dieses Modul importiert NICHTS aus server.js.
// `db`, `requireAdmin`, `backupsDir`, `sessionStore`, `rebuildSearchIndex`,
// `now` werden von B2 (Wiring) bereitgestellt.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline, Transform } = require('stream');

const { getSettings, saveSettings, VALIDATION_ERRORS } = require('./queries');
const {
  createBackup, listBackups, deleteBackup,
  withBackupLock, checkBackupRate, ensureValidFilename,
  InvalidFilenameError, BackupNotFoundError,
} = require('./store');
const { restoreFromFile, RestoreValidationError, RestoreFailedError } = require('./restore');
const { sendError, makeInternalErrorHandler } = require('../http');

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024; // 200 MB, siehe Requirements-Annahme
// Prozessweit hoechstens EIN Restore-Upload gleichzeitig im Speicher. Ein
// vorgeschalteter Proxy sollte zusaetzlich Timeouts/Parallelitaet begrenzen.
let restoreUploadInProgress = false;

const VALIDATION_MESSAGES = {
  [VALIDATION_ERRORS.INVALID_ENABLED]: 'enabled muss ein boolescher Wert sein.',
  [VALIDATION_ERRORS.INVALID_HOUR]: 'Uhrzeit muss zwischen 0 und 23 liegen.',
  [VALIDATION_ERRORS.INVALID_RETENTION]: 'Aufbewahrung muss zwischen 1 und 100 liegen.',
};

function contentLengthGuard(maxBytes) {
  return (req, res, next) => {
    const len = Number(req.headers['content-length']);
    if (Number.isFinite(len) && len > maxBytes) {
      return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Die Datei ist zu groß (maximal 200 MB).');
    }
    next();
  };
}

// Streamt den Request-Body asynchron in eine app-eigene Temp-Datei (statt ihn
// komplett im Speicher zu puffern und synchron zu schreiben). Ein Byte-Zaehler
// bricht bei Ueberschreitung von maxBytes ab (auch bei chunked Uploads ohne
// Content-Length); Teildateien werden in jedem Fehlerfall entfernt. Fehler
// muenden in unser eigenes Fehler-Envelope.
function streamUploadToTempFile(backupsDir, maxBytes) {
  return (req, res, next) => {
    try {
      fs.mkdirSync(backupsDir, { recursive: true });
    } catch (_) {
      return sendError(res, 500, 'INTERNAL_ERROR', 'Die Datei konnte nicht gespeichert werden.');
    }
    const tempPath = path.join(backupsDir, `.upload-tmp-${crypto.randomBytes(8).toString('hex')}.sqlite`);
    let received = 0;
    let tooLarge = false;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > maxBytes) {
          tooLarge = true;
          return cb(new Error('PAYLOAD_TOO_LARGE'));
        }
        cb(null, chunk);
      },
    });
    const out = fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 });
    pipeline(req, limiter, out, (err) => {
      if (err || received === 0) {
        fs.unlink(tempPath, () => { /* evtl. nie angelegt, ignorieren */ });
        if (res.headersSent) return;
        if (tooLarge) {
          return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Die Datei ist zu groß (maximal 200 MB).');
        }
        if (!err) return sendError(res, 400, 'INVALID_FILE', 'Keine Dateidaten erhalten.');
        return sendError(res, 400, 'INVALID_FILE', 'Datei konnte nicht gelesen werden.');
      }
      req.uploadTempPath = tempPath;
      next();
    });
  };
}

function mapRestoreError(res, err) {
  if (err instanceof RestoreValidationError) {
    return sendError(res, 422, 'RESTORE_VALIDATION_FAILED', 'Diese Datei ist keine gültige ThreadStack-Sicherung oder ist beschädigt.');
  }
  if (err instanceof RestoreFailedError) {
    const messages = {
      unchanged: 'Wiederherstellung ist fehlgeschlagen. Es wurde keine Änderung vorgenommen.',
      reverted: 'Wiederherstellung ist fehlgeschlagen. Deine Daten wurden automatisch unverändert gelassen.',
      needs_manual_recovery: 'Wiederherstellung UND die automatische Rücksicherung sind fehlgeschlagen. Bitte wende dich umgehend an einen Administrator mit Serverzugriff, um die Datenbank manuell aus dem Sicherheits-Backup wiederherzustellen.',
    };
    return sendError(res, 500, 'RESTORE_FAILED', messages[err.dbState] || messages.unchanged, {
      reverted: !!err.reverted,
      dbState: err.dbState,
      preRestoreBackup: err.preRestoreBackup,
    });
  }
  return null;
}

/**
 * @param {object} ctx
 * @param {import('better-sqlite3').Database} ctx.db
 * @param {import('express').RequestHandler} ctx.requireAdmin
 * @param {string} ctx.backupsDir
 * @param {{clear: (cb: (err?: Error) => void) => void}} ctx.sessionStore
 * @param {(db: import('better-sqlite3').Database) => void} ctx.rebuildSearchIndex
 * @param {() => Date} [ctx.now]
 * @returns {import('express').Router}
 */
function createBackupRouter(ctx) {
  const {
    db, requireAdmin, backupsDir, sessionStore, rebuildSearchIndex, now = () => new Date(),
    // Nur fuer Tests ueberschreibbar (kleineres Limit statt 200 MB schreiben zu muessen).
    maxUploadBytes = MAX_UPLOAD_BYTES,
  } = ctx || {};
  if (!db) throw new Error('createBackupRouter: db ist erforderlich');
  if (typeof requireAdmin !== 'function') throw new Error('createBackupRouter: requireAdmin ist erforderlich');
  if (!backupsDir) throw new Error('createBackupRouter: backupsDir ist erforderlich');
  if (!sessionStore || typeof sessionStore.clear !== 'function') {
    throw new Error('createBackupRouter: sessionStore mit clear() ist erforderlich');
  }
  if (typeof rebuildSearchIndex !== 'function') throw new Error('createBackupRouter: rebuildSearchIndex ist erforderlich');

  const router = express.Router();
  const internalError = makeInternalErrorHandler('backup');

  function checkRate(req, res) {
    const userId = req.session.uid;
    if (!checkBackupRate(userId, now().getTime())) {
      sendError(res, 429, 'RATE_LIMITED', 'Zu viele Backup-Aktionen in kurzer Zeit. Bitte in ein paar Minuten erneut versuchen.');
      return false;
    }
    return true;
  }

  function clearAllSessions() {
    return new Promise((resolve) => {
      sessionStore.clear((err) => {
        if (err) console.error('[backup] Session-Store konnte nach Restore nicht geleert werden:', err.message || err);
        resolve();
      });
    });
  }

  // Gemeinsamer Ablauf fuer beide Restore-Einstiegspunkte (aus Liste /
  // Upload) - Lock, Aufruf von restoreFromFile, Session-Invalidierung und
  // Fehler-Mapping sind identisch, nur die Herkunft von `sourcePath`
  // unterscheidet sich zwischen den beiden Routen.
  async function performRestore(res, routeLabel, sourcePath) {
    try {
      const result = await withBackupLock(() => restoreFromFile(db, {
        sourcePath, backupsDir, rebuildSearchIndex, now,
      }));
      await clearAllSessions();
      res.json({ ok: true, sessionsInvalidated: true, preRestoreBackup: result.preRestoreBackup });
    } catch (err) {
      if (err && err.code === 'BACKUP_IN_PROGRESS') {
        return sendError(res, 409, 'BACKUP_IN_PROGRESS', 'Es läuft bereits eine Backup-Operation. Bitte kurz warten.');
      }
      const mapped = mapRestoreError(res, err);
      if (mapped) return mapped;
      internalError(res, routeLabel, err);
    }
  }

  router.get('/settings', requireAdmin, (req, res) => {
    try {
      res.json(getSettings(db));
    } catch (err) {
      internalError(res, 'GET /settings', err);
    }
  });

  router.put('/settings', requireAdmin, (req, res) => {
    try {
      const body = req.body || {};
      const patch = {};
      if (body.enabled !== undefined) patch.enabled = body.enabled;
      if (body.hour !== undefined) patch.hour = body.hour;
      if (body.retentionCount !== undefined) patch.retentionCount = body.retentionCount;

      const result = saveSettings(db, patch, { updatedAt: now().toISOString(), updatedBy: req.session.uid });
      if (!result.ok) {
        return sendError(res, 400, 'VALIDATION_FAILED', VALIDATION_MESSAGES[result.error] || 'Ungültige Eingabe.');
      }
      res.json(result.settings);
    } catch (err) {
      internalError(res, 'PUT /settings', err);
    }
  });

  router.get('/', requireAdmin, (req, res) => {
    try {
      res.json({ backups: listBackups(backupsDir) });
    } catch (err) {
      internalError(res, 'GET /', err);
    }
  });

  router.post('/', requireAdmin, async (req, res) => {
    if (!checkRate(req, res)) return;
    try {
      const backup = await withBackupLock(() => createBackup(db, { backupsDir, type: 'manual', now }));
      res.status(201).json({ backup });
    } catch (err) {
      if (err && err.code === 'BACKUP_IN_PROGRESS') {
        return sendError(res, 409, 'BACKUP_IN_PROGRESS', 'Es läuft bereits eine Backup-Operation. Bitte kurz warten.');
      }
      internalError(res, 'POST /', err);
    }
  });

  router.get('/:filename/download', requireAdmin, (req, res) => {
    let filePath;
    try {
      ({ filePath } = ensureValidFilename(backupsDir, req.params.filename));
    } catch (err) {
      if (err instanceof InvalidFilenameError) return sendError(res, 400, 'INVALID_FILENAME', err.message);
      return internalError(res, 'GET /:filename/download', err);
    }
    if (!fs.existsSync(filePath)) return sendError(res, 404, 'NOT_FOUND', 'Backup nicht gefunden.');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(req.params.filename)}`);
    res.setHeader('Content-Type', 'application/octet-stream');
    // dotfiles:'allow' ist hier unbedenklich (kein Sicherheitsnachteil): der
    // Dateiname wurde bereits per Allowlist-Regex + Containment-Check
    // (ensureValidFilename) validiert, enthält also nie einen "..“-Segment
    // oder einen führenden Punkt. Ohne diese Option würde `send` (Express'
    // sendFile-Backend) faelschlich 404 liefern, falls IRGENDEIN Segment von
    // `backupsDir` selbst mit einem Punkt beginnt (z.B. ein versteckter
    // DATA_DIR-Unterordner) - unabhängig vom (stets unbedenklichen) Dateinamen.
    res.sendFile(filePath, { dotfiles: 'allow' });
  });

  router.delete('/:filename', requireAdmin, (req, res) => {
    try {
      deleteBackup(backupsDir, req.params.filename);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof InvalidFilenameError) return sendError(res, 400, 'INVALID_FILENAME', err.message);
      if (err instanceof BackupNotFoundError) return sendError(res, 404, 'NOT_FOUND', err.message);
      internalError(res, 'DELETE /:filename', err);
    }
  });

  router.post('/:filename/restore', requireAdmin, async (req, res) => {
    if (!checkRate(req, res)) return;
    let filePath;
    try {
      ({ filePath } = ensureValidFilename(backupsDir, req.params.filename));
    } catch (err) {
      if (err instanceof InvalidFilenameError) return sendError(res, 400, 'INVALID_FILENAME', err.message);
      return internalError(res, 'POST /:filename/restore', err);
    }
    if (!fs.existsSync(filePath)) return sendError(res, 404, 'NOT_FOUND', 'Backup nicht gefunden.');

    await performRestore(res, 'POST /:filename/restore', filePath);
  });

  router.post(
    '/restore-upload',
    requireAdmin,
    contentLengthGuard(maxUploadBytes),
    (req, res, next) => {
      if (!checkRate(req, res)) return;
      next();
    },
    (req, res, next) => {
      if (restoreUploadInProgress) {
        return sendError(res, 409, 'BACKUP_IN_PROGRESS', 'Es läuft bereits eine Backup-Operation. Bitte kurz warten.');
      }
      restoreUploadInProgress = true;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        restoreUploadInProgress = false;
      };
      res.once('finish', release);
      res.once('close', release);
      next();
    },
    // Body wird gestreamt (statt 200 MB im Speicher zu puffern und synchron zu
    // schreiben). Temp-Datei liegt in `backupsDir` (app-eigen, NICHT os.tmpdir());
    // der Praefix "." verhindert, dass sie je als Backup gelistet wird (store.js#FILENAME_RE).
    streamUploadToTempFile(backupsDir, maxUploadBytes),
    async (req, res) => {
      const tempPath = req.uploadTempPath;
      try {
        await performRestore(res, 'POST /restore-upload', tempPath);
      } finally {
        fs.promises.unlink(tempPath).catch(() => { /* bereits weg, ignorieren */ });
      }
    }
  );

  return router;
}

module.exports = { createBackupRouter };
