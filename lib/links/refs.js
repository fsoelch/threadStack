'use strict';
// Gemeinsame Ref-Helfer des Links-Moduls (eine Quelle fuer read/ops/child-data/routes).
const crypto = require('crypto');

const REF_TYPES = new Set(['topic', 'todo']);
const MAX_ID_LEN = 100;

/** Map-Schluessel `${refType}:${refId}` (Konvention des Projekts). */
function refKey(r) { return `${r.refType}:${r.refId}`; }

/** true gdw. r = {refType in {topic,todo}, refId: String 1..100}. */
function validRef(r) {
  return !!r && REF_TYPES.has(r.refType) && typeof r.refId === 'string' &&
    r.refId.length > 0 && r.refId.length <= MAX_ID_LEN;
}

/** Tabellenname zu einem VALIDEN Ref (Allowlist, nie aus Nutzereingabe). */
function tableOf(ref) { return ref.refType === 'topic' ? 'topics' : 'todos'; }

/** Neue Zeilen-/Item-ID im Format von uid() in server.js. */
function newId() {
  return Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

module.exports = { REF_TYPES, MAX_ID_LEN, refKey, validRef, tableOf, newId };
