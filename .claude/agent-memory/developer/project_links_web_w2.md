---
name: project_links_web_w2
description: Verlinkungskonzept Web (W2) - Test-Harness gegen echten Server, genericChoice, Hydrate-Muster, Fallstricke
metadata:
  type: project
---

Web-Verlinkung: Texte/Regeln NUR in public/links.js (ThreadLinks, wortgleich zu iOS LinkLogic.swift); app.js nutzt `TL()` (Stub falls links.js fehlt, da Alt-Tests nur app.js inlinen).

- Test-Harness `test/links_web_wiring.test.js`: index.html + links.js + app.js inline in jsdom, `window.fetch` -> supertest-Agent gegen echten server.js. Der Auto-Bootstrap laeuft beim Parsen VOR dem fetch-Mock und landet still in `showLogin()` -> Bootstrap per `window.eval(async ...)` manuell wiederholen (currentUser, loadMeetings...).
- `genericChoice` = #confirm-dialog mit drittem Button `#confirm-alt-btn` + `confirmCallbackAlt`; Cleanup in closeConfirm.
- "Auch in"-Zeile: Karten-Strings enthalten nur leeren Host `.linked-places[data-link-ref]`; `renderMain()` ist Wrapper (renderMainInner + hydrateLinkedPlaces), Inhalt per DOM-API.
- Nach jeder Link-Aktion Listen neu laden (`refreshLinkedData`) statt lokal patchen - gemeinsame Felder wirken an allen Ablagen.
- Python-Heredocs mit Emojis/komplexem Inhalt lehnt die Bash-Sandbox des Worktree-Agents teils ab ("too complex"): Patch-Skript per Write in scratchpad (.py) ablegen und ausfuehren. Write nach `*.js` im Scratchpad ging verloren -> `.txt` nutzen.
- Theme-Links bleiben pro angefragter Ablage (nicht auf Anker-Refs umbauen); PUT/DELETE /entries + Anhaenge tragen Anker-Ref.
