'use strict';
// HTTP-Schicht der idempotenten Neuanlage (Replay-Antworten).
const { lookupClientToken } = require('./queries');

// Idempotenz-Replay (Verhalten 1:1 wie das bisherige handleClientTokenReplay
// in server.js). loadRow(refId) liefert die eigentumsgeprueft geladene Zeile
// oder undefined, toBody(row) den 200-Body. Liefert true, wenn bereits
// geantwortet wurde.
function createReplayHandler({ db, fail }) {
  if (!db || typeof fail !== 'function') throw new TypeError('createReplayHandler: db und fail erforderlich');
  return function handleClientTokenReplay(res, userId, token, refType, loadRow, toBody) {
    if (!token) return false;
    const hit = lookupClientToken(db, userId, token);
    if (!hit) return false;
    if (hit.refType !== refType) {
      fail(res, 409, 'CLIENT_TOKEN_CONFLICT', 'Client-Token wurde bereits für einen anderen Eintrag verwendet.');
      return true;
    }
    const row = loadRow(hit.refId);
    if (row) {
      res.status(200).json({ ...toBody(row), idempotent: true });
    } else {
      fail(res, 410, 'CLIENT_TOKEN_TARGET_GONE', 'Dieser Eintrag wurde bereits übertragen und inzwischen entfernt.', { refType, refId: hit.refId });
    }
    return true;
  };
}

module.exports = { createReplayHandler };
