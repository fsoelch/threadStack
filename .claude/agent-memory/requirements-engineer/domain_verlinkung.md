---
name: domain-verlinkung
description: Ist-Zustand der drei bestehenden "Item an weitere Stelle bringen"-Mechanismen (Teilen/group_id, Als Todo markieren/is_todo, Verschieben/Umwandeln) - vor jeder Verlinkungs-/Kopier-/Mehrfachablage-Anforderung lesen
metadata:
  type: project
---

Stand 2026-11-29 (vor Wiederverwendung am Code verifizieren, ein Umbau war beauftragt):

Es gibt DREI verschiedene Mechanismen, die Menschen alle "Verlinken" nennen koennen:
1. "In weiterem Meeting teilen" (nur Thema -> Meeting, POST .../topics/:tid/share):
   legt eine ZWEITE `topics`-Zeile mit gemeinsamer `topics.group_id` an. Nur Titel und
   Beschreibung werden synchron gehalten (PUT propagiert); Erledigt/Ergebnis, Snooze,
   is_todo, Zwischenstaende, Anhaenge, Topic-Zuweisungen, Ansprechpartner und Stack sind
   PRO KOPIE getrennt. Loeschen entfernt nur die eine Zeile. Der Hilfetext in index.html
   ("Aenderungen sind in allen Meetings sichtbar") widerspricht dem Modal-Text
   ("Ergebnis bleibt pro Meeting separat").
2. "Als Todo markieren" (`topics.is_todo`): dasselbe Thema erscheint zusaetzlich in
   "Meine ToDos" (Gruppe der Meeting-Themen). Das ist faktisch schon "ein Item an zwei
   Stellen". Das Outlook-Add-in blendet is_todo-Themen aus.
3. "Verschieben": Thema -> Meeting (verschiebt, loest group_id), Thema <-> Meine ToDos
   ist eine UMWANDLUNG (neue Zeile in der anderen Tabelle, alte geloescht). Uebertragen
   werden nur Zwischenstaende (retargetRef), theme_links und Ansprechpartner, NICHT
   Anhaenge, Stack-Frames oder KI-Zusammenfassungen (wahrscheinlich ein bestehender Bug).

Es gibt nur Single-User-Meetings (meetings.user_id, kein Meeting-Sharing mit anderen
Nutzern). "Rechte bei geteilten Meetings" ist deshalb heute kein Thema.
ToDo und Thema haben unterschiedliche Felder: nur todos haben due_date und is_private,
nur topics haben is_todo und group_id.

**Why:** Nur durch Code-Lesen zu finden. Sobald ein Item "an mehreren Stellen" liegen
soll, betrifft das jede Tabelle mit ref_type/ref_id (progress, attachments, stack_frames,
theme_links, Zustaendigkeiten, ai_artifacts, search_index, archive purge).
**How to apply:** Bei Anforderungen zu Teilen, Kopieren, Verlinken oder Mehrfachablage
zuerst diese drei Mechanismen auseinanderhalten und eine Migrationsstory fuer
group_id/is_todo-Bestaende vorsehen. Verwandt: [[domain-progress-mechanik]], [[domain-ios-offline]].
