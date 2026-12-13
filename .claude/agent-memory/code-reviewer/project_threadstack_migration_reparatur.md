---
name: threadstack-migration-reparatur
description: Pruefmuster fuer Daten-Migrationen mit zugehoeriger Reparaturfunktion (migrate + purge/repair), z.B. lib/links/migrate.js - Fixpunkt-Test, nicht-atomare Exporte, verworfene Rueckgaben
metadata:
  type: project
---

Wenn ein Paket eine datenumformende Migration UND eine Reparatur-/Purge-Funktion fuer
dieselben Invarianten liefert (Muster: `lib/links/migrate.js`, `purgeArchiveOrphans`),
diese drei Punkte per Probe-Skript messen statt lesen.

**Why:** Beim Verlinkungs-Paket B2 (2026-11) waren alle 57 Tests gruen, trotzdem:
(1) die Migration erzeugte einen Zustand, den die Reparatur danach sofort wieder
umbaute (Anker in archiviertem Meeting bei Einzel-is_todo -> I5 verletzt; der
Vertrag selbst schrieb "Anker = Thema" vor, also Vertragsluecke); (2) die innere
Migrationsfunktion war exportiert, oeffnete aber keine eigene Transaktion -> direkter
Aufruf hinterliess nachweislich Teilzustaende; (3) `childOps.deleteAll` liefert laut
Vertrag `storedFiles` fuer den Aufrufer, die Reparatur verwarf den Rueckgabewert ->
Dateileichen auf der Platte.

**How to apply:**
- Fixpunkt-Probe: Migration laufen lassen, danach Reparatur; liefert die Reparatur
  Zaehler != 0, verletzt die Migration eine Invariante. Besonders Grenzfaelle mit
  archivierten Meetings + neu angelegten Ablagen (todos sind nie archiviert).
- Jede exportierte Funktion, die mehrere Statements schreibt: eigene `db.transaction`
  (in better-sqlite3 verschachtelbar per Savepoint) oder nicht exportieren.
- Jeden ignorierten Rueckgabewert eines Vertrags-Callbacks (`storedFiles` etc.)
  gegen den Vertrag pruefen; fehlt im Ergebnis-Typ des Aufrufers ein Feld dafuer, ist
  das eine Vertragsluecke fuer den architect.
- Test-Stubs mit Opt-in-Env-Schalter fuer die "echte" Implementierung
  (`LINKS_REAL_CHILDOPS=1`) werden nie gesetzt -> Tests verifizieren dauerhaft den Stub.
- Reihenfolge "eigenes Feld schreiben -> childOps.retarget": das echte
  `momentum.transferCompletion` (lib/momentum/completion.js) UEBERSCHREIBT
  `completed_at` am Ziel mit dem Wert der Quelle. Jedes vom Aufrufer berechnete
  Anker-Feld muss NACH allen retarget-Aufrufen final geschrieben werden. Stub-Tests
  sehen das nicht -> Probe mit einem Stub, der transferCompletion nachbildet.
- Auto-Umschalten Stub->echt mit `try { ... } catch { return null }` faellt bei
  Defekten still auf den Stub zurueck; `calls`-Assertions werden mit echten Ops vakuum.
- Die Anker-Regel (`pickAnchor`) entsteht in B2, wird aber von B1 (ops.js,
  Re-Anchoring) ebenfalls gebraucht: auf eine Quelle achten.

Siehe auch [[threadstack-testmuster]] und [[threadstack-sqlite-table-rebuild]].
