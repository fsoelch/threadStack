---
name: links-b5-server-wiring
description: Verlinkungskonzept B5 (server.js-Wiring) - zentrale Helper, Test-Muster, Fallstricke
metadata:
  type: project
---

server.js haengt Verlinkung ueber EINE `serializeItemRows(userId,{topicRows,todoRows})` (GET-Listen, Links-Router via `serializeRefs`, Archiv via `enrichArchiveTopics`) und gemeinsame `handleItemUpdate`/`handleItemDelete` fuer Topic- UND Todo-Routen.

- `assignments.contactsForRefs` kennt KEIN dataRefType - Aufrufer muss mit kanonischen Refs fragen und selbst zurueckmappen (progress.summaryFor/summaries.forRefs koennen dataRef).
- Echte Dev-DB liegt unter `<repo>/data/app.db` (+ -wal, WAL mitkopieren!), nicht `data.db` (leer, 4 KB). Probelauf: Kopie im Scratchpad, server.js mit `DATA_DIR` laden.
- Query-Budget-Test: `db.prepare` auf der Instanz per Proxy ueberschreiben (`delete db.prepare` stellt zurueck).
- Bei Load > 100 `node --test` mit `--test-concurrency=2` im Hintergrund; eigene haengende Runs ueber `lsof -d cwd` identifizieren statt pkill.
- macOS-sed: `sed -i "s/..."` scheitert; perl -pi -e nutzen. Lange Python-Heredocs mit Sonderzeichen: Script per Write ins Scratchpad legen.
- Vorbestehender eslint-Fehler server.js (no-useless-escape in safeMime-Regex) ist nicht von B5.
