'use strict';
// Reine SQL-Bausteine (Schnittstelle 7): keine DB, keine Parameter.
// Aliase werden strikt per Regex validiert (kein SQL-Injection-Pfad ueber
// Aliasnamen). Interne Subquery-Aliase tragen das Praefix `_lk_`.

const ALIAS_RE = /^[a-z_][a-z0-9_]*$/;

function checkAlias(alias) {
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) {
    throw new TypeError('Ungueltiger SQL-Alias');
  }
  return alias;
}

/** TRUE gdw. Zeile eigenstaendig ODER Anker ihres Items. */
function canonicalTopicSql(alias) {
  const a = checkAlias(alias);
  return `(${a}.item_id IS NULL OR EXISTS (SELECT 1 FROM items li WHERE li.id = ${a}.item_id AND li.anchor_ref_type = 'topic' AND li.anchor_ref_id = ${a}.id))`;
}

function canonicalTodoSql(alias) {
  const a = checkAlias(alias);
  return `(${a}.item_id IS NULL OR EXISTS (SELECT 1 FROM items li WHERE li.id = ${a}.item_id AND li.anchor_ref_type = 'todo' AND li.anchor_ref_id = ${a}.id))`;
}

/**
 * TRUE gdw. das Item (nicht die Ablage) NICHT "insgesamt erledigt" ist.
 * Regel (identisch zu read.itemDoneOf): gibt es aktive (nicht archivierte)
 * Ablagen -> allDone gdw. alle aktiven erledigt; sonst gdw. alle erledigt.
 * Eigenstaendig (item_id NULL): offen gdw. done = 0.
 */
function itemOpenSql(alias, kind) {
  const a = checkAlias(alias);
  if (kind !== 'topic' && kind !== 'todo') throw new TypeError('Ungueltige Art');
  const notArchived =
    "NOT EXISTS (SELECT 1 FROM archive_state _lk_a WHERE _lk_a.ref_type = 'meeting' AND _lk_a.ref_id = _lk_t.meeting_id)";
  const activeTopic = (extra) =>
    `EXISTS (SELECT 1 FROM topics _lk_t WHERE _lk_t.item_id = ${a}.item_id${extra} AND ${notArchived})`;
  const anyTodo = (extra) =>
    `EXISTS (SELECT 1 FROM todos _lk_o WHERE _lk_o.item_id = ${a}.item_id${extra})`;
  const anyActive = `(${activeTopic('')} OR ${anyTodo('')})`;
  const activeOpen = `(${activeTopic(' AND _lk_t.done = 0')} OR ${anyTodo(' AND _lk_o.done = 0')})`;
  const anyOpen =
    `(EXISTS (SELECT 1 FROM topics _lk_t WHERE _lk_t.item_id = ${a}.item_id AND _lk_t.done = 0)` +
    ` OR ${anyTodo(' AND _lk_o.done = 0')})`;
  return `(CASE WHEN ${a}.item_id IS NULL THEN ${a}.done = 0 WHEN ${anyActive} THEN ${activeOpen} ELSE ${anyOpen} END)`;
}

module.exports = { canonicalTopicSql, canonicalTodoSql, itemOpenSql };
