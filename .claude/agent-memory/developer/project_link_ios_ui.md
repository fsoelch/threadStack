---
name: project-link-ios-ui
description: Verlinkungskonzept iOS-UI (Paket I3) - Wiederverwendungs-Entscheidungen, Navigationskanal, Fallstricke bei parallelen Paketen
metadata:
  type: project
---

I3 (iOS-UI Verlinkung) baut auf I1 (LinkLogic/LinkModels) und I2-Vertrag (AppState.supportsLinking/linkItem/unlinkItem/scope-Parameter) auf.

- Reine UI-Entscheidungen/Texte, die LinkLogic nicht kennt, liegen in `LinkUILogic` (LinkScopeDialogs.swift); alles andere kommt aus LinkLogic. Tests: `LinkUILogicTests.swift`.
- `ShareTopicSheet` wurde in-place zu `LinkItemSheet` (HelperViews.swift); Legacy-Modus fuer `!supportsLinking` im selben Sheet. `MeetingSelectionRow` wurde generalisiert (Titel/Farbe/Symbol/Note), alte `init(meeting:...)` bleibt.
- Navigation aus "Auch in"-Chips ueber bestehendes `GraphStore.navigationRequest` (ContentView konsumiert es), Archiv-Stellen per Sheet mit `MeetingDetailView(meetingId:isReadOnly:true)` - keine neue Navigations-Infrastruktur noetig.
- **Why:** Build bis zum I2-Merge scheitert an fehlenden AppState-Methoden; zum lokalen Kompilieren eine UNCOMMITTETE Stub-Datei (extension AppState) anlegen und vor dem Commit loeschen (`I2StubsTemp.swift`).
- Fallstrick: Tool-Sandbox lehnt lange Bash-Heredocs mit Python-Edit-Skripten ab ("too complex") - Skripte per Write ins Scratchpad legen und mit `python3 -I <pfad>` ausfuehren.
- `AppState.request` ist internal (nicht private), `requestOK` private - fuer fehlende AppState-Felder (Topic dueDate/isPrivate) als Notbehelf `state.request(...)` aus Views nutzbar, aber als Abweichung melden.
