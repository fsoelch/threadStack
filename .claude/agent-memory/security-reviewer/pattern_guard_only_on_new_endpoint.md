---
name: pattern-guard-only-on-new-endpoint
description: Wiederkehrend - neue Schutzregel (Privat-Bestaetigung, Rate-Limit) wird nur am NEUEN Endpunkt erzwungen, parallele Alt-/Alias-Pfade (move, share, Web-Notification) umgehen sie
metadata:
  type: project
---

Beim Verlinkungskonzept (Review 2026-11-30) sauber umgesetzt: `PRIVATE_CONFIRM_REQUIRED`
und `createLimiter` am neuen `POST /api/items/:refType/:refId/placements`. Aber:
- `POST /todos/:id/move` (Alt-Route) uebernimmt `is_private` jetzt ins Thema, OHNE
  Bestaetigung - vorher ging das Flag beim Umwandeln verloren, d.h. das Feature hat die
  Luecke erst geschaffen.
- `POST /meetings/:id/topics/:tid/share` ist Alias auf createPlacement, aber ohne
  `createLimiter` -> Limit des neuen Endpunkts per Alias umgehbar.
- Web-Notification (`checkSnoozeWakeups` in app.js) blendet nur fuer `kind==='todo'`
  den Titel privater Eintraege aus; iOS (`NotificationScheduler.body`) auch fuer Themen.
  Sobald ein Flag auf einen neuen Typ ausgeweitet wird (hier is_private auf topics),
  brechen alle typ-spezifischen Abfragen `kind === 'todo' && isPrivate`.

**Why:** Developer-Pakete implementieren die Regel am Vertrags-Endpunkt; Alt-Routen und
Clients mit hart verdrahteten Typ-Abfragen liegen in anderen Paketen.

**How to apply:** Bei jeder neuen Schutzregel per grep alle Pfade suchen, die denselben
Effekt erzeugen (INSERT in dieselbe Tabelle, Alias-Routen, Move/Convert, Restore) und
bei Flag-Ausweitung auf neue Typen nach `kind === '<alter Typ>'`/`refType ==`-Bedingungen
neben dem Flag greppen. Siehe auch [[pattern-momentum-writes-need-rate-limit]].

Weitere Erkenntnis desselben Reviews: `links.canonicalRef(s)` (lib/links/read.js) ist
NICHT nutzergebunden - Isolation haengt an der Invariante "items/item_id nie
nutzeruebergreifend" (erzwungen durch ops + purgeLinksOrphans). Neue Leser, die ueber
canonicalRef auf Kind-Daten zugreifen, muessen weiterhin `user_id` filtern (z. B.
Anhang-Liste `GET /attachments/:refType/:refId` filtert NICHT nach user_id).

Proben-Rezept: Skript im Scratchpad, `require('<repo>/test/helpers.js')` (setupEnv nutzt
os.tmpdir, nie data/), zweiter Nutzer via Admin `POST /api/users`, Lauf mit
`node --test --test-force-exit` (sonst haengt der Prozess), console-Ausgabe erscheint
als `# `-Zeilen.
