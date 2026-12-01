'use strict';
// Reine SQL-Bausteine (Schnittstelle 7): keine DB, keine Parameter.
// Aliase werden strikt per Regex validiert (kein SQL-Injection-Pfad ueber
// Aliasnamen). Intern belegte Aliase sind reserviert und werden abgelehnt:
// `li` (canonical*Sql) sowie alles mit Praefix `_lk_` (itemOpenSql).

const { isSqlIdent } = require('../sql');

function checkAlias(alias) {
  if (!isSqlIdent(alias) ||
      alias === 'li' || alias.startsWith('_lk_')) {
    throw new TypeError('Ungueltiger SQL-Alias');
  }
  return alias;
}

function canonicalSql(alias, type) {
  const a = checkAlias(alias);
  return `(${a}.item_id IS NULL OR EXISTS (SELECT 1 FROM items li WHERE li.id = ${a}.item_id AND li.anchor_ref_type = '${type}' AND li.anchor_ref_id = ${a}.id))`;
}

/** TRUE gdw. Zeile eigenstaendig ODER Anker ihres Items. */
function canonicalTopicSql(alias) { return canonicalSql(alias, 'topic'); }
function canonicalTodoSql(alias) { return canonicalSql(alias, 'todo'); }

/**
 * TRUE gdw. das Item (nicht die Ablage) NICHT "insgesamt erledigt" ist.
 * Regel (identisch zu read.itemDoneOf): gibt es aktive (nicht archivierte)
 * Ablagen -> allDone gdw. alle aktiven erledigt; sonst gdw. alle erledigt.
 * Eigenstaendig (item_id NULL): offen gdw. done = 0.
 * `kind` dient nur der Validierung; die Regel ist typunabhaengig.
 */
function itemOpenSql(alias, kind) {
  const a = checkAlias(alias);
  if (kind !== 'topic' && kind !== 'todo') throw new TypeError('Ungueltige Art');
  const notArchived =
    "NOT EXISTS (SELECT 1 FROM archive_state _lk_a WHERE _lk_a.ref_type = 'meeting' AND _lk_a.ref_id = _lk_t.meeting_id)";
  const topics = (extra, active) =>
    `EXISTS (SELECT 1 FROM topics _lk_t WHERE _lk_t.item_id = ${a}.item_id${extra}${active ? ` AND ${notArchived}` : ''})`;
  const todos = (extra) =>
    `EXISTS (SELECT 1 FROM todos _lk_o WHERE _lk_o.item_id = ${a}.item_id${extra})`;
  const tOpen = ' AND _lk_t.done = 0';
  const oOpen = ' AND _lk_o.done = 0';
  const anyActive = `(${topics('', true)} OR ${todos('')})`;
  const activeOpen = `(${topics(tOpen, true)} OR ${todos(oOpen)})`;
  const anyOpen = `(${topics(tOpen, false)} OR ${todos(oOpen)})`;
  return `(CASE WHEN ${a}.item_id IS NULL THEN ${a}.done = 0 WHEN ${anyActive} THEN ${activeOpen} ELSE ${anyOpen} END)`;
}

/**
 * Komplement zu itemOpenSql als Integer-Ausdruck: 0 = offen, 1 = erledigt
 * (Item-Ebene). Drop-in-Ersatz fuer eine Ablage-Spalte `x.done` in SELECT/
 * WHERE/ORDER BY. Validierung von `alias`/`kind` wie itemOpenSql.
 */
function itemDoneSql(alias, kind) {
  return `(CASE WHEN ${itemOpenSql(alias, kind)} THEN 0 ELSE 1 END)`;
}

module.exports = { canonicalTopicSql, canonicalTodoSql, itemOpenSql, itemDoneSql };
