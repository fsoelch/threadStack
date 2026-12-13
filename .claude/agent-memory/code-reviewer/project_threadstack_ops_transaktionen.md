---
name: threadstack-ops-transaktionen
description: Pruefmuster fuer Schreib-Ops-Module mit "Fachfehler als Rueckgabeobjekt" in db.transaction (lib/links/ops.js) - Teil-Commits, Validierungskopien, nowIso-Mix
metadata:
  type: project
---

Module, deren Ops fachliche Fehler als `{ok:false,...}` ZURUECKGEBEN (statt zu werfen) und
in `db.transaction(() => ...)()` laufen (Vorbild `lib/links/ops.js`, Verlinkung 2026-11).

**Why:** better-sqlite3 rollt nur bei throw zurueck. Ein `return err(...)` NACH ersten
Schreibschritten committet den Teilzustand still (in B1: applyUpdate schreibt writeShared +
Status und kann danach aus dem Legacy-isTodo-Zweig noch ein Fehlerobjekt liefern). Tests
sehen das nicht, weil der Pfad praktisch unerreichbar ist - bis jemand createPlacement um
eine Pruefung erweitert.

**How to apply:**
- In jeder Op die Position jedes `return err()` gegen den ersten Schreibbefehl pruefen;
  spaete Fehler muessen werfen (Sentinel-Error + catch ausserhalb) oder vorgezogen werden.
- Router + Ops validieren gern doppelt (`targetOk` in routes.js vs. `validTarget` in ops.js)
  und divergieren dabei in Details (null-Handling von confirmPrivate). Eine Quelle einfordern.
- `REF_TYPES`/`MAX_ID_LEN`/`validRef`/`refKey` existieren in lib/links je Datei als Kopie
  (read, ops, child-data, routes); ebenso `newId()` projektweit je Modul (das ist
  Bestandskonvention, nur Kopien innerhalb EINES Pakets als Fund werten).
- `nowIso` gemischt Pflicht/optional innerhalb eines Moduls: fehlt es bei den Pflicht-Ops,
  crasht es spaet mit NOT NULL constraint statt TypeError - per Probe pruefen.
- Siehe [[threadstack-migration-reparatur]] (pickAnchor-Doppelung B1/B2) und
  [[threadstack-review-konventionen]].

**Re-Reviews nach Umbau (Refactor "gemeinsamer Kern"):** Verhaltensgleichheit per
Differenzprobe messen statt lesen: alten Commit als temporaeren Worktree im Scratchpad
(`git worktree add --detach`, node_modules-Symlink), dasselbe Szenario-Skript gegen alte und
neue ops laufen lassen, DB-Dumps (IDs maskiert) vergleichen. 2026-11-30 bei B1 so in einem
Durchgang belegt: 13/14 Szenarien bitidentisch, einzige Abweichung = angekuendigte
Semantikaenderung (Self-Healing jetzt auch bei unlink) - die dann typischerweise ungetestet ist.
Typischer Nebeneffekt solcher Umbauten: die alte kleine Helferfunktion (`reanchor`) verschwindet
und ihr Inhalt steht danach wieder inline an 3 Stellen.
