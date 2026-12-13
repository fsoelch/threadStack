---
name: threadstack-canonical-ref-di
description: Verlinkungskonzept - Strukturfallen beim Injizieren/Verdrahten von canonicalRef (N+1 in Batch, canon-Kopien, Schema-Sniffing, server.js-Wiring-Reste)
metadata:
  type: project
---

Beim Verlinkungskonzept (Ablagen + Anker, `lib/links/read.js#canonicalRef/canonicalRefs`)
bekommen bestehende Module `canonicalRef(refType, refId)` per DI mit Identitaets-Default.
Drei Muster tauchten dabei auf und sind bei jedem Folgepaket (B4/B5) zu pruefen:

1. **Einzel-Resolver in Batch-Funktionen = N+1.** Der Vertrag injiziert nur die
   Einzelform; Batch-Leser (z.B. `summaries/service.forRefs`, Listen-Anreicherung)
   rufen ihn dann pro Ref -> +1..2 Queries je Ref. Per Probe messen (`db.prepare`
   wrappen, n=2 vs n=40, Gegenprobe ohne canonicalRef). Fix: `canonicalRefs`
   (max. 3 Queries) einmal vorab, oder Aufrufer reicht `dataRefType/dataRefId`
   mit (Muster `progress.summaryFor`).
2. **`canon()`-Wrapper werden je Modul kopiert** (Validierung der Rueckgabe,
   Fallback auf angefragten Ref) und divergieren sofort (try/catch nur an einer
   Stelle, unterschiedliche Allowlists). Wiederverwendungs-Fund; gehoert einmal
   neben `canonicalRef` oder ins Wiring.
3. **Schema-Sniffing in der Query-Schicht** (`PRAGMA table_info`/`sqlite_master`
   um Alt-Harness-DBs ohne `item_id` zu bedienen) verbraucht still das Budget
   bestehender N+1-Tests (`contact_assignments_contact_side`: `<= 4` Statements)
   und wird nur positiv gememot. Explizites DI-Flag statt Implizit-Erkennung fordern.

   Orchestrator-Entscheidung (B3, 2026-11): explizites Opt-in-Flag per DI
   (`itemLevel`/`itemLevelStatus`, Default false = Altverhalten, B5 setzt true).
   B4 wiederholte das Sniffing trotzdem als geteilten Helfer (`hasLinksSchema`
   in lib/archive, konsumiert von momentum/ai/graph/export). Messmethode, ob
   Weichen noetig sind: Probe-Worktree, Helfer auf `return true`, server.js nach
   `purgeMomentumOrphans` um `runLinksSchemaMigrations` ergaenzen -> nur
   Alt-Harness-Tests (graph_read, graph_archive_flag, momentum_completion)
   brechen; ai_/export_-Tests ueber loadServer nicht. Weil B3/B4 VOR B5 mergen,
   braucht es die Uebergangsweiche dennoch - als Flag, nicht als Sniffing.
   Nachbesserung B4 (2026-11-30) umgesetzt: `itemLevel` in graph/export-ctx,
   momentum-Args, ai-Options; B3-Router-ctx heisst abweichend `itemLevelStatus`.
   Bei Nachbesserungen auf verwaiste Kommentare ("Schema-Weiche", "Ohne Links-Schema") greppen.
4. **Partielle Hook-Buendel** (`links:{detachPlacements?,...}` je Hook optional
   geprueft): ein fehlender/vertippter Hook faellt still auf Altverhalten
   zurueck (Purge loescht Kind-Daten des Ankers). Alles-oder-nichts beim
   Konstruieren einfordern.

Stand nach Nachbesserung: `lib/links/canon.js#makeCanon` ist jetzt der gemeinsame
Einzel-Wrapper (validiert, wirft, contact nie an Resolver). Batch-Pfade nehmen
`canonicalRefs(refs)->Map` und reichen `dataRefType/dataRefId` weiter. Restdrift:
die Batch-Validierung (Map-Eintrag pruefen) wird inline nachgebaut und faellt still
auf Identitaet zurueck, statt wie makeCanon zu werfen - bei Folgepaketen pruefen.
Vorbestehender N+1 ausserhalb B3: `summaries/service.forRefs` -> `isTopicArchived`
je Topic-Ref (~2 Queries/Topic) - nicht B3 zurechnen, aber bei Archiv-Paketen ansprechen.
Proben, die eine entfernte Option nutzen (z.B. `forRefs({canonicalRef})`), messen
danach still Identitaet - Probe an die neue API anpassen, sonst falsches PASS.

**Why:** Paket B3 (2026-11-29) zeigte alle drei; die Folgepakete wiederholen den
DI-Schnitt fuer Archiv, Momentum, KI, Export, Graph.
**How to apply:** Bei jedem Diff mit `canonicalRef` greppen: wird es in Schleifen
aufgerufen? Gibt es eine weitere lokale `canon`/`dataRefOf`-Kopie? Siehe auch
[[threadstack-testmuster]], [[threadstack-review-konventionen]].

**Wiring-Paket (B5, server.js, 2026-11-30) - typische Reste:**
- Direkte `links.canonicalRef(db, ...)`-Aufrufe mit inline `refType==='topic'||'todo'`-Guard
  an 4+ Routen (Stack, Anhaenge, Theme-Links) statt EINES `makeCanon(canonicalRefFn)`;
  `dataRefOf` ungenutzt, `it.dataRefType || it.refType` inline nachgebaut.
- Per-Treffer-Leser in Schleifen ausserhalb der Listen-Serialisierung: GET /search rief
  `placementsOf` je Item (gemessen 10 -> 86 Queries bei 2 -> 40 Items). Batch-Helfer in
  read.js fehlt (`loadItemEntries` privat) -> Eigentuemer B0 melden.
- Anker-Ref in Antworten (POST /themes/:id/links, Anhaenge): konsistent mit GET /themes,
  aber Web/iOS filtern `theme.links` per `refId === <Ablage-ID>` -> W2/I3 muessen mappen.
- `detachPlacements` liefert kein allDone-Delta -> Meeting-Delete/Archiv-Purge synchronisieren
  momentum `completed_at` nicht (Vertragsluecke, nicht nur Implementierung).
- Nachbesserung (Re-Review B5): N+1 wird an der gemeldeten Stelle behoben und an der
  NEUEN Hilfsfunktion derselben Nachbesserung wieder eingefuehrt (syncMeetingItemCompletion:
  placementsOf + 2 get je Item, obwohl placementsOfMany im selben Commit entstand).
  Neue Helfer einer Nachbesserung immer mitmessen (Archiv/Restore: N=2 vs N=40).
- "Wrapper"-Tests bauen childOps selbst und rufen die lib-Funktion direkt -> verdrahteter
  server.js-Pfad (Restore-Callback) bleibt ungetestet. Testnamen gegen Aufrufpfad pruefen.
