'use strict';
// Router (Schnittstelle 11): Verlinken/Kopieren und Verknuepfung loesen.
// Mount-Pfad-relativ: POST /items/:refType/:refId/placements, .../unlink.
const express = require('express');
const ops = require('./ops');
const read = require('./read');

const REF_TYPES = new Set(['topic', 'todo']);
const MODES = new Set(['copy', 'linked']);
const MAX_ID_LEN = 100;
const ARCHIVED_MSG = 'Dieses Meeting ist archiviert. Zum Bearbeiten bitte wiederherstellen.';

function validId(s) { return typeof s === 'string' && s.length > 0 && s.length <= MAX_ID_LEN; }

function createLinksRouter({
  db, requireAuth, createLimiter, fail, ownsRef, isPlacementArchived,
  replay, clientIdem, childOps, serializeRows, onItemCompletionChanged, now,
}) {
  for (const [n, v] of Object.entries({
    db, requireAuth, createLimiter, fail, ownsRef, isPlacementArchived, replay,
    clientIdem, childOps, serializeRows,
  })) {
    if (!v) throw new TypeError(`createLinksRouter: ${n} fehlt`);
  }
  const router = express.Router();

  const nowIso = () => {
    const v = typeof now === 'function' ? now() : new Date();
    return v instanceof Date ? v.toISOString() : String(v);
  };

  function hook(args) {
    if (typeof onItemCompletionChanged !== 'function') return;
    try { onItemCompletionChanged(args); } catch (e) {
      console.error('[links] completion hook failed:', e && e.message ? e.message : e);
    }
  }

  /** 404 bei ungueltigem/fremdem/fehlendem Ref; 409 bei archivierter Ablage. */
  function guardSource(req, res) {
    const { refType, refId } = req.params;
    if (!REF_TYPES.has(refType) || !validId(refId) || !ownsRef(req.session.uid, refType, refId)) {
      fail(res, 404, 'NOT_FOUND', 'Nicht gefunden');
      return null;
    }
    const ref = { refType, refId };
    if (isPlacementArchived(ref)) {
      fail(res, 409, 'ARCHIVED_READONLY', ARCHIVED_MSG);
      return null;
    }
    return ref;
  }

  function loadPlacementRow(userId, refType, refId) {
    if (refType === 'topic') {
      return db.prepare(
        'SELECT t.* FROM topics t JOIN meetings m ON m.id = t.meeting_id WHERE t.id = ? AND m.user_id = ?'
      ).get(refId, userId);
    }
    return db.prepare('SELECT * FROM todos WHERE id = ? AND user_id = ?').get(refId, userId);
  }

  function placementBody(userId, ref) {
    const data = serializeRows(userId, [ref]).get(`${ref.refType}:${ref.refId}`) || null;
    const row = ref.refType === 'topic' ? loadPlacementRow(userId, 'topic', ref.refId) : null;
    return {
      refType: ref.refType, refId: ref.refId,
      meetingId: row ? row.meeting_id : null,
      data,
    };
  }

  function linkInfoOf(userId, ref) {
    return read.linkInfoFor(db, userId, [ref]).get(`${ref.refType}:${ref.refId}`) || null;
  }

  router.post('/items/:refType/:refId/placements', requireAuth, createLimiter, (req, res) => {
    const userId = req.session.uid;
    const body = (req.body && typeof req.body === 'object') ? req.body : {};

    // 2) clientToken
    const tok = clientIdem.parseClientToken(body.clientToken);
    if (!tok.ok) return fail(res, 400, 'INVALID_CLIENT_TOKEN', 'Ungültiges Client-Token.');

    // 3) Replay (Typ der NEUEN Ablage; Ziel wird erst in Schritt 6 geprueft)
    const expectedType = body.target && body.target.type === 'todos' ? 'todo' : 'topic';
    const source = { refType: req.params.refType, refId: req.params.refId };
    const doReplay = () => replay(res, userId, tok.token, expectedType,
      (id) => (validId(id) ? loadPlacementRow(userId, expectedType, id) : undefined),
      (row) => {
        const newRef = { refType: expectedType, refId: row.id };
        return {
          mode: body.mode,
          placement: placementBody(userId, newRef),
          source: {
            refType: source.refType, refId: source.refId,
            linkInfo: REF_TYPES.has(source.refType) && validId(source.refId) ? linkInfoOf(userId, source) : null,
          },
        };
      });
    if (tok.token && doReplay()) return;

    // 4) + 5)
    const src = guardSource(req, res);
    if (!src) return;

    // 6) formale Pruefung
    const { mode, target, confirmPrivate } = body;
    const targetOk = target && typeof target === 'object' &&
      (target.type === 'todos' || (target.type === 'meeting' && validId(target.meetingId)));
    if (!MODES.has(mode) || !targetOk ||
        (confirmPrivate !== undefined && typeof confirmPrivate !== 'boolean')) {
      return fail(res, 400, 'INVALID_INPUT', 'Ungültige Eingabe.');
    }
    const cleanTarget = target.type === 'todos' ? { type: 'todos' } : { type: 'meeting', meetingId: target.meetingId };

    const at = nowIso();
    let result;
    try {
      result = db.transaction(() => {
        const r = ops.createPlacement(db, {
          userId, source: src, mode, target: cleanTarget,
          confirmPrivate: confirmPrivate === true, nowIso: at, childOps,
        });
        if (r.ok && tok.token) {
          clientIdem.recordClientToken(db, {
            userId, token: tok.token, refType: r.newRef.refType, refId: r.newRef.refId, nowIso: at,
          });
        }
        return r;
      })();
    } catch (e) {
      // Paralleler Erst-Request mit demselben Token: Replay statt 500.
      if (tok.token && e && e.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' && doReplay()) return;
      throw e;
    }
    if (!result.ok) return fail(res, result.status, result.code, result.message);

    if (result.itemDoneBefore && !result.itemDoneAfter) {
      hook({ anchorRef: result.anchorRef, done: false, nowIso: at });
    }
    return res.status(201).json({
      mode,
      placement: placementBody(userId, result.newRef),
      source: { refType: src.refType, refId: src.refId, linkInfo: linkInfoOf(userId, src) },
    });
  });

  router.post('/items/:refType/:refId/unlink', requireAuth, createLimiter, (req, res) => {
    const userId = req.session.uid;
    const src = guardSource(req, res);
    if (!src) return;
    const at = nowIso();
    const result = ops.unlinkPlacement(db, { userId, ref: src, nowIso: at, childOps });
    if (!result.ok) return fail(res, result.status, result.code, result.message);
    if (result.itemDoneBefore !== result.itemDoneAfter) {
      hook({ anchorRef: result.anchorRef, done: result.itemDoneAfter, nowIso: at });
    }
    return res.json({
      placement: placementBody(userId, result.ref),
      remaining: {
        refType: result.remainingRef.refType, refId: result.remainingRef.refId,
        linkInfo: linkInfoOf(userId, result.remainingRef),
      },
    });
  });

  return router;
}

module.exports = { createLinksRouter };
