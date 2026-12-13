---
name: threadstack-web-ios-zwillinge
description: Wie man ein Swift-Logikpaket gegen sein bereits gemergtes JS-Pendant (public/*.js) auf Regel- und Textgleichheit prueft und wo die Abweichungen typischerweise sitzen
metadata:
  type: project
---

Feature-Pakete werden in ThreadStack oft paarweise gebaut: Web-Fachlogik `public/<x>.js`
(rein, DOM-frei) und Swift-Pendant `<X>Logic.swift`. CLAUDE.md verlangt identische Regeln
und Texte.

**Why:** Beim Verlinkungskonzept (2026-11, W1 links.js vs. I1 LinkLogic.swift) sassen die
Abweichungen NICHT in den Kernregeln, die beide Seiten sauber umsetzten, sondern an den
Raendern, die ein Test der jeweils anderen Plattform nie sieht.

**How to apply:** Gezielt diese Stellen nebeneinanderlegen:
- **Normalisierung verteilt**: JS normalisiert in EINER Funktion; Swift verteilt es auf
  einen toleranten `init(from:)` (Model) plus Logic-Helfer und hat dazu noch Convenience-
  Properties am Model (`current`/`others`). Dann entstehen zwei Definitionen von "andere
  Ablagen" (z.B. JS `p !== current` vs. Swift `!isCurrent`), die bei Randdaten auseinandergehen.
- **Defaults beim Decoding fehlender Felder**: JS `x === true` -> false; Swift leitet gern
  "klug" ab (`linked ?? count>=2`, `allDone ?? eigeneRegel`) = stille Divergenz und eine
  zweite Implementierung einer Server-Regel.
- **Label-Fallbacks** (leerer Titel -> "Meeting") nur auf einer Seite.
- **Texte, die nur auf einer Seite zentral liegen** (z.B. Dialogtexte nur in Swift-Logic,
  Web-Logic hat sie nicht -> W2 schreibt sie frei in app.js). Als Querschnitts-Risiko
  an den Orchestrator melden.
- **Zusatzparameter/-ausgaben auf einer Seite** (Fallback-Parameter, deaktivierte Zeilen).
- Tests: Texte mit `contains`/`hasPrefix` statt exakter Gleichheit pruefen die Paritaet nicht.

Siehe auch [[threadstack-ios-konventionen]], [[threadstack-web-module-konventionen]].

**Zusatz (UI-Pakete I3 vs. W2, 2026-11-30):** Die UI-Pakete beider Plattformen erfinden Texte, die
NICHT in der bindenden Textliste stehen (Sheet-Header, Toasts, "Gilt für"-Zeile, Stufe-2-Titel).
Dort sitzt die Drift: andere Zaehlregel (iOS alle Ablagen vs. Web nur nicht-archivierte),
abweichender Dialogtitel ("Verlinken" vs. `linkDialogTitle`), Mini-Abweichungen ("z.B." vs "z. B.",
"Ja, trotzdem"). Vorgehen: ALLE String-Literale der Swift-Logic gegen `public/app.js` + `index.html`
des Web-Worktrees greppen (W2 liegt oft nur uncommittet in einem gesperrten Worktree). Ausserdem: eine
Logic-Funktion mit dem bindenden Text, die nur von Tests aufgerufen wird, waehrend die View eine
zweite Funktion nutzt (`sheetTitle` vs. `sheetNavTitle`) — gruener Test, falscher UI-Text.

**Zusatz (W2-Review gegen I3, 2026-11-30):** Weitere typische Drift-Stellen zwischen Web-`app.js` und
Swift-`LinkUILogic`: (1) Zaehler in Kontextzeilen (Web zaehlt nur nicht-archivierte, Swift alle) ->
gegen Architektur-Semantik pruefen, welche Seite recht hat; (2) Zweitbestaetigungs-TITEL (Swift eigener
Text, Web recycelt Stufe-1-Titel); (3) Archiv/readOnly-Chips: Swift nicht interaktiv, Web klickbar;
(4) Einmal-Hinweis-Flag: Swift je Benutzer + andere Anzeigebedingung als Web (global + "nur wenn
verknuepfte Items"); (5) Swift hat Zielzeilen-Logik (`targetOptions` mit current/alreadyPlaced) in der
Logic, Web baut dieselbe Regel inline in app.js nach; (6) Dialog-Fliesstexte (Modusbeschreibungen) im
Web statisch in index.html statt im Logic-Modul. Toasts aus UX-Storys fehlen oft auf einer Seite ganz.
Empfehlung immer: fehlende Funktion ins JS-Logic-Modul (`public/links.js`) heben, dann 1:1 spiegeln.
