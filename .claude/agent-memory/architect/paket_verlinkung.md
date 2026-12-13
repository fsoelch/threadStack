---
name: paket-verlinkung
description: Architekturentscheidungen Verlinkungskonzept (ein Item an mehreren Ablageorten, Anker-Modell, canonicalRef, Legacy-Felder fuer alte iOS-Clients, Restore-Fallstrick) - Referenz fuer jede Anforderung "gleiches Objekt an mehreren Stellen" oder neue ref-gebundene Kind-Tabellen
metadata:
  type: project
---

Entwurf 2026-11-29 (Verlinkung ToDos/Themen). Wiederverwendbare Erkenntnisse:

- **Anker-Modell statt neuer Entitaet**: Zeilen in `topics`/`todos` bleiben Ablagen (IDs stabil
  fuer alte Clients/Outbox/Stack), neue Tabelle `items(id, user_id, anchor_ref_type, anchor_ref_id)`
  nur fuer Items mit >=2 Ablagen (`item_id` NULL = eigenstaendig -> Bestandsdaten unberuehrt).
  Gemeinsame Skalarfelder denormalisiert, einziger Schreibpfad `writeShared`. Kind-Daten nur am
  Anker; jeder Zugriff ueber `canonicalRef` (DI in progress/assignments/summaries-Routern).
  **Why:** neuer ref_type 'item' haette CHECK-Constraint-Rebuilds (progress_entries) und unbekannte
  refTypes fuer alte Clients (Stack) erzwungen.
- **Ref-gebundene Kind-Tabellen (Stand 2026-11)**: progress_entries, progress_meta (PK ref!),
  contact_assignments, theme_links (UNIQUE theme_id+ref_id), attachments, stack_frames,
  ai_artifacts, graph_node_positions, dazu topics/todos.completed_at (momentum). Jede neue Tabelle
  mit (ref_type, ref_id) MUSS in `lib/links/child-data.js` (retarget/copy/deleteAll) aufgenommen werden.
- **Invariante "Anker nie in archiviertem Meeting, solange aktive Ablage existiert"** (Re-Anchoring
  beim Archivieren) haelt `isRefReadOnly` unveraendert korrekt - Readonly-Fragen nicht pro Modul neu loesen.
- **Legacy-Felder**: alte iOS-Formulare senden `isTodo` bei JEDEM Speichern mit -> eingehendes
  `false` nie als "entfernen" deuten. Neue Semantik additiv, Default = alte Semantik (`scope=here`).
  Feature-Erkennung der App ueber bestehendes `GET /sync/capabilities`.
- **Backup-Restore-Fallstrick**: `copyAllTables` kopiert nur Tabellen, die in Quelle UND Live
  existieren -> Live-only-Tabellen (neu eingefuehrte) bleiben nach Restore eines Alt-Backups mit
  veralteten Zeilen stehen. Neue Tabellen mit Bezug zu Kern-Daten brauchen eine Reparatur nach
  Restore (eingehaengt in den bestehenden `rebuildSearchIndex`-Callback).
- Paketschnitt bewaehrt: Fundament-Paket (schema/sql/read) zuerst mergen, damit Folgepakete
  (archive, momentum, ai) reine SQL-Bausteine per require nutzen koennen; migrate.js separat und
  direkt von server.js eingebunden, damit kein gemeinsames index.js zwischen Paketen entsteht.

Siehe [[architektur-konventionen-threadstack]], [[paketschnitt-hotspot-dateien]], [[paket-offline-ios]], [[paket-backup]].
