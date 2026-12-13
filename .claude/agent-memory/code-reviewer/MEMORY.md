# Code-Reviewer Memory

- [ThreadStack Review-Konventionen](project_threadstack_conventions.md) — Fehler-Envelope, Helper-Injection, ref_type-Tabellen, Rate-Limiting, zwei Client-Token-Varianten, server.js-Kommentarbloecke.
- [ThreadStack Web-Modul-Konventionen](project_threadstack_web_module_conventions.md) — public/*.js: TSHost.api statt fetch, BASE_PATH=/notes, Host-Modals, escJsAttr, Regelkommentar-Drift bei Swift-Zwillingen.
- [ThreadStack Testmuster](project_threadstack_testmuster.md) — eigener Harness, blinde Flecken, Test-Baseline, veraltete Worktree-Basis (merge-base pruefen).
- [SQLite-Tabellen-Rebuild](project_threadstack_sqlite_table_rebuild.md) — DROP+RENAME: stille Trigger-/CASCADE-Verluste, IF-NOT-EXISTS-Indexfalle, Idempotenz per rootpage messen.
- [Polymorphe refType-Erweiterungen](project_threadstack_reftype_erweiterung.md) — neuer ref_type in geteilter Komponente: verstreute `=== 'x'`-Sonderfaelle und untestete Exportflaeche.
- [Aggregierte Snippets vs. Vertraulichkeit](project_threadstack_aggregierte_snippets.md) — server-konkatenierte Textauszuege ueber gemischte Rubriken; clientseitige Guards tragen dort strukturell nicht.
- [ThreadStack iOS/SwiftUI-Konventionen](project_threadstack_ios_konventionen.md) — geteilte SwiftUI-Bausteine, totes `.onMove`, MainActor-Equatable-Warnung, xcresult-Baseline, pbxproj-Sync-Groups.
- [Offline-Gating-Funde](project_threadstack_offline_gating.md) — Text-Kopien von OfflineTexts, paketbenannte Logic-Enums, doppeltes Offline-disabled, tote Retry-Buttons.
- [Async-Koordinatoren iOS](project_threadstack_async_koordination.md) — Task-Sharing-Nil-Falle, Status-Schreiber, Renewal-Kopien, Outbox-Ref-Nachbau, Reload-Kopien/Capability-Doppel (I2).
- [SQL-Fragment-Builder](project_threadstack_sql_fragmente.md) — alias->SQL-Helfer: Alias-Shadowing mit internen Subquery-Aliasen liefert still falsche Daten; ALIAS_RE-Kopien.
- [Migration + Reparatur](project_threadstack_migration_reparatur.md) — Fixpunkt migrate->purge, nicht-atomare Exporte, storedFiles, transferCompletion ueberschreibt Anker-Felder, stiller Stub-Fallback.
- [Ops mit Fehler-Rueckgabe](project_threadstack_ops_transaktionen.md) — return err() nach Writes committet Teilzustand; Route/Ops-Doppelvalidierung; nowIso-Mix; Ref-Helfer-Kopien.
- [canonicalRef-DI-Fallen](project_threadstack_canonical_ref_di.md) — N+1 in Batch, makeCanon-Wrapper, Inline-Guards, Search-placementsOf, Anker-Ref-Antworten, Wiring-Tests.
- [Web/iOS-Zwillingslogik](project_threadstack_web_ios_zwillinge.md) — Logic- und UI-Pakete: verteilte Normalisierung, Zaehler, readOnly-Chips, Einmal-Flags, Texte nur einseitig.
