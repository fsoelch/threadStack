---
name: threadstack-sql-fragmente
description: SQL-Fragment-Builder (alias -> String) in ThreadStack - Alias-Shadowing-Falle mit internen Subquery-Aliasen und doppelte ALIAS_RE-Validierung
metadata:
  type: project
---

Das Projekt baut wiederverwendbare WHERE-Fragmente als `fn(alias) -> string`
(`lib/archive/queries.js#notArchivedSql`, `lib/links/sql.js#canonical*Sql/itemOpenSql`),
jeweils mit eigener Kopie von `ALIAS_RE = /^[a-z_][a-z0-9_]*$/`.

**Why:** Die Fragmente enthalten korrelierte Subqueries mit festen internen Aliasen
(`_a`, `li`, `_lk_t`, `_lk_o`). Uebergibt ein Aufrufer zufaellig denselben Alias,
schattet die innere Tabelle die aeussere — SQLite wirft dabei NICHT zwingend, sondern
liefert still falsche Ergebnisse (2026-11 per Probe belegt: `itemOpenSql('_lk_t')`
vermischt Items, `canonicalTopicSql('li')` liefert fuer den Anker 0). ALIAS_RE laesst
diese Aliase durch; ein Kommentar "interne Aliase tragen Praefix X" schuetzt nichts.

**How to apply:** Bei jedem neuen/erweiterten Fragment-Builder die internen Aliase
sammeln, per kleinem Probe-Skript mit genau diesen Aliasen als Eingabe aufrufen und
einfordern, dass `checkAlias` reservierte Aliase/Praefixe ablehnt. Ausserdem: neue
Kopie von ALIAS_RE/checkAlias ist ein Wiederverwendungs-Fund (gemeinsamer Ort waere
`lib/http.js` o.ae., wo schon `placeholders` liegt). Siehe [[threadstack-review-konventionen]].
