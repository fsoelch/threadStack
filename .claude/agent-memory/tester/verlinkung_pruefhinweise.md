---
name: verlinkung-pruefhinweise
description: API-Vertrag und Stolpersteine fuer Ad-hoc-Proben des Verlinkungskonzepts (placements/scope/unlink), Migrationsprobe, Web/iOS-Textparitaet
metadata:
  type: project
---

- API: POST /api/items/:refType/:refId/placements {mode:'copy'|'linked', target:{type:'meeting',meetingId}|{type:'todos'}, confirmPrivate?, clientToken?}; PUT/DELETE mit scope=here|everywhere; POST .../unlink. Progress-Eintrag-Feld heisst `body`; Stack-Pop `resolution:'done'`; Export-scope nur knowledge|todos|both; Archiv via POST/DELETE /api/archive/meeting/:id.
- Web-Texte in public/links.js sind \uXXXX-escaped: Textparitaet per `new Function` laden, nicht grep.
- Migrationsprobe: Kopie von data/app.db(+wal,shm) in Scratchpad, server.js mit DATA_DIR laden; Log "[links] migration: groupsMerged=..". Zweiter Lauf = Idempotenzbeleg.
- progress_entries.test.js "Rate-Limit 60 Schreibzugriffe" liefert unter Volllast gelegentlich 404 statt 429 (flaky), isoliert gruen.
- Why: wiederkehrende Fehlsignale bei eigenen Proben (falsche Body-Felder) wurden als Bugs missverstanden. How to apply: erst Route-Code lesen, dann Probe schreiben.
