/*
 * ThreadStack — Verlinkungskonzept ToDos/Themen (Arbeitspaket W1, Web-Fachlogik)
 *
 * Reine, DOM-freie Funktionen. Exponiert window.ThreadLinks (im Browser) bzw.
 * module.exports (Node/Tests). Keine Fremdbibliothek, kein Build-Step.
 * Alle Ausgaben sind reine Daten (keine HTML-Strings) - W2 rendert sie per
 * textContent/createElement, nie per innerHTML.
 *
 * Eingabe: `linkInfo` gemaess Architektur "Schnittstelle 1":
 *   { id, linked, allDone, placements:[{refType, refId, location:'meeting'|'todos',
 *     meetingId, meetingTitle, meetingColor, archived, done, isCurrent}] }
 * Fehlendes/ungueltiges linkInfo (alter Server) wirft nie und verhaelt sich wie
 * ein eigenstaendiges Item (linked=false, keine Abfragen, keine "Auch in"-Eintraege).
 *
 * REGELN (muessen 1:1 in Swift LinkLogic.swift, Paket I1, umgesetzt werden):
 *  - Ungueltige Ablagen werden verworfen: kein Objekt, location nicht
 *    meeting|todos, oder refId fehlt/leer.
 *  - "verknuepft" = linkInfo.linked === true UND >= 2 gueltige Ablagen
 *    (location meeting|todos) UND eine Ablage mit isCurrent === true;
 *    sonst eigenstaendig. "aktuell" = Ablage mit isCurrent === true;
 *    "andere" = alle ausser der aktuellen; "aktiv" = archived !== true.
 *  - needsDoneScopePrompt (Erledigen): verknuepft UND mindestens eine ANDERE
 *    aktive Ablage ist offen (done !== true).
 *  - needsReopenScopePrompt (Oeffnen): verknuepft UND aktuelle Ablage erledigt
 *    UND mindestens eine ANDERE aktive Ablage erledigt.
 *  - needsDeleteScopePrompt (Loeschen): verknuepft (auch bei nur archivierten
 *    Geschwistern).
 *  - canUnlink (Verknuepfung loesen): verknuepft UND aktuelle Ablage nicht archiviert.
 *  - alsoInEntries: alle ANDEREN Ablagen in der Reihenfolge des Servers;
 *    Eintrag = {label, statusText, archived, done, color, ariaLabel, nav};
 *    label = meetingTitle (Fallback "Meeting") bzw. "Meine ToDos";
 *    statusText = "" | "erledigt" | "Archiv" | "erledigt · Archiv";
 *    color = meetingColor bzw. null bei Meine ToDos;
 *    archived (oben) = Anzeige; nav = Navigation:
 *    nav = {kind:'meeting'|'todos', refType, refId, meetingId, archived,
 *           openArchive:(archived && meetingId vorhanden),
 *           clickable:(todos ? refId vorhanden : meetingId vorhanden)};
 *    onlyHereDone-Badge der aktuellen Karte: onlyHereDone(linkInfo) =
 *    aktuelle Ablage done UND linkInfo.allDone === false (verknuepft).
 *  - deleteDialogFacts: count = Anzahl gueltiger Ablagen (eigenstaendig: 1),
 *    archivedCount = Anzahl gueltiger Ablagen mit archived === true.
 *  - availableTargets: aktive (nicht archivierte) Meetings, in denen das Item
 *    noch keine Ablage hat, plus "Meine ToDos" gdw. keine Ablage mit
 *    location==='todos'.
 *  - notificationKey: linkInfo.id, wenn das Item verknuepft ist (siehe oben,
 *    normalisiert) und id nicht leer; sonst `${refType}:${id}`.
 *  - Fehlertexte: je API-Code (errorInfo), keine technischen Details.
 */
(function (root) {
  'use strict';

  var TODOS_LABEL = 'Meine ToDos';

  // ---- Normalisierung (robust gegen fehlende/kaputte Daten) ----------------

  function isObj(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x);
  }

  function normPlacement(p) {
    if (!isObj(p)) return null;
    var location = p.location === 'todos' ? 'todos' : (p.location === 'meeting' ? 'meeting' : null);
    if (!location) return null;
    if (p.refId == null || String(p.refId) === '') return null;
    return {
      refType: typeof p.refType === 'string' ? p.refType : (location === 'todos' ? 'todo' : 'topic'),
      refId: String(p.refId),
      location: location,
      meetingId: typeof p.meetingId === 'string' && p.meetingId ? p.meetingId : null,
      meetingTitle: typeof p.meetingTitle === 'string' ? p.meetingTitle : null,
      meetingColor: typeof p.meetingColor === 'string' ? p.meetingColor : null,
      archived: p.archived === true,
      done: p.done === true,
      isCurrent: p.isCurrent === true
    };
  }

  // -> { linked, id, allDone, placements, current, others }
  function normalize(linkInfo) {
    var empty = { linked: false, id: null, allDone: false, placements: [], current: null, others: [] };
    if (!isObj(linkInfo) || !Array.isArray(linkInfo.placements)) return empty;
    var placements = [];
    for (var i = 0; i < linkInfo.placements.length; i++) {
      var n = normPlacement(linkInfo.placements[i]);
      if (n) placements.push(n);
    }
    var current = null;
    for (var j = 0; j < placements.length; j++) {
      if (placements[j].isCurrent) { current = placements[j]; break; }
    }
    var linked = linkInfo.linked === true && placements.length >= 2 && current !== null;
    return {
      linked: linked,
      id: linked && typeof linkInfo.id === 'string' && linkInfo.id ? linkInfo.id : null,
      allDone: linkInfo.allDone === true,
      placements: placements,
      current: current,
      others: linked ? placements.filter(function (p) { return p !== current; }) : []
    };
  }

  // ---- Abfrage-Regeln -------------------------------------------------------

  function needsDoneScopePrompt(linkInfo) {
    var n = normalize(linkInfo);
    if (!n.linked) return false;
    return n.others.some(function (p) { return !p.archived && !p.done; });
  }

  function needsReopenScopePrompt(linkInfo) {
    var n = normalize(linkInfo);
    if (!n.linked || !n.current.done) return false;
    return n.others.some(function (p) { return !p.archived && p.done; });
  }

  function needsDeleteScopePrompt(linkInfo) {
    return normalize(linkInfo).linked;
  }

  function canUnlink(linkInfo) {
    var n = normalize(linkInfo);
    return n.linked && !n.current.archived;
  }

  function onlyHereDone(linkInfo) {
    var n = normalize(linkInfo);
    return n.linked && n.current.done && !n.allDone;
  }

  // ---- "Auch in"-Eintraege --------------------------------------------------

  function statusTextOf(p) {
    var parts = [];
    if (p.done) parts.push('erledigt');
    if (p.archived) parts.push('Archiv');
    return parts.join(' · ');
  }

  // opts.readOnly (Archiv-/readOnly-Ansicht): Chips NICHT interaktiv
  // (clickable=false, Screenreader-Label ohne ". Öffnen").
  function alsoInEntries(linkInfo, opts) {
    var n = normalize(linkInfo);
    if (!n.linked) return [];
    var readOnly = !!(opts && opts.readOnly);
    return n.others.map(function (p) {
      var isTodos = p.location === 'todos';
      var label = placementLabel(p);
      var statusText = statusTextOf(p);
      var openArchive = !readOnly && p.archived && !!p.meetingId;
      var clickable = !readOnly && (isTodos ? !!p.refId : !!p.meetingId);
      return {
        label: label,
        statusText: statusText,
        archived: p.archived,
        done: p.done,
        color: isTodos ? null : p.meetingColor,
        ariaLabel: 'Auch in ' + label + (statusText ? ', ' + statusText : '') +
          (clickable ? '. Öffnen' : ''),
        nav: {
          kind: isTodos ? 'todos' : 'meeting',
          refType: p.refType,
          refId: p.refId,
          meetingId: p.meetingId,
          archived: p.archived,
          openArchive: openArchive,
          clickable: clickable
        }
      };
    });
  }

  // ---- Loeschdialog-Fakten --------------------------------------------------

  function deleteDialogFacts(linkInfo) {
    var n = normalize(linkInfo);
    if (!n.linked) return { count: 1, archivedCount: 0 };
    return {
      count: n.placements.length,
      archivedCount: n.placements.filter(function (p) { return p.archived; }).length
    };
  }

  // ---- Zielauswahl ----------------------------------------------------------

  // Alle Zielzeilen in Anzeige-Reihenfolge (1:1 wie Swift LinkLogic.targetOptions):
  // "Meine ToDos" zuerst, dann NICHT archivierte Meetings in uebergebener Reihenfolge.
  // Belegte/aktuelle Orte sind gekennzeichnet (nicht ausgeblendet); aktuelle Stelle
  // hat Vorrang vor "bereits vorhanden" (current > alreadyPlaced > available).
  // -> [{type:'todos'|'meeting', meetingId, label, color, availability:'available'|'current'|'alreadyPlaced'}]
  function targetOptions(linkInfo, meetings) {
    var n = normalize(linkInfo);
    var meetingState = {};
    var todosState = 'available';
    n.placements.forEach(function (p) {
      var state = p === n.current ? 'current' : 'alreadyPlaced';
      if (p.location === 'todos') {
        if (todosState !== 'current') todosState = state;
      } else if (p.meetingId) {
        if (meetingState[p.meetingId] !== 'current') meetingState[p.meetingId] = state;
      }
    });
    var rows = [{ type: 'todos', meetingId: null, label: TODOS_LABEL, color: null, availability: todosState }];
    var list = Array.isArray(meetings) ? meetings : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!isObj(m) || typeof m.id !== 'string' || !m.id) continue;
      if (m.archived === true || m.archived === 1) continue;
      rows.push({
        type: 'meeting',
        meetingId: m.id,
        label: meetingLabel(m.title),
        color: typeof m.color === 'string' ? m.color : null,
        availability: Object.prototype.hasOwnProperty.call(meetingState, m.id) ? meetingState[m.id] : 'available'
      });
    }
    return rows;
  }

  // Nur die waehlbaren Ziele, Reihenfolge wie Swift: Meetings, dann "Meine ToDos".
  function availableTargets(linkInfo, meetings) {
    var sel = targetOptions(linkInfo, meetings).filter(function (r) { return r.availability === 'available'; });
    return sel.filter(function (r) { return r.type !== 'todos'; })
      .concat(sel.filter(function (r) { return r.type === 'todos'; }));
  }

  // Themen-Detail: verknuepfte Items nur EINMAL (gruppiert ueber linkInfo.id,
  // Repraesentant = erste nicht archivierte Ablage, sonst die erste).
  // entries: [{item:{linkInfo}, ...}] -> gefilterte Liste in Ursprungsreihenfolge.
  function uniqueLinkedEntries(entries) {
    var list = Array.isArray(entries) ? entries : [];
    var chosen = {};
    list.forEach(function (e, idx) {
      var n = normalize(isObj(e) && isObj(e.item) ? e.item.linkInfo : null);
      if (!n.linked || !n.id) return;
      var cur = chosen[n.id];
      var active = !n.current.archived;
      if (!cur || (!cur.active && active)) chosen[n.id] = { idx: idx, active: active };
    });
    return list.filter(function (e, idx) {
      var n = normalize(isObj(e) && isObj(e.item) ? e.item.linkInfo : null);
      if (!n.linked || !n.id) return true;
      return chosen[n.id].idx === idx;
    });
  }

  // ---- Benachrichtigungs-Dedupe ---------------------------------------------

  function notificationKey(obj, refType) {
    var n = normalize(isObj(obj) ? obj.linkInfo : null);
    if (n.linked && n.id) return n.id;
    var id = isObj(obj) && obj.id != null ? String(obj.id) : '';
    return String(refType) + ':' + id;
  }

  // ---- Fehlertexte ----------------------------------------------------------

  var GENERIC = {
    link: 'Verlinken war nicht möglich. Bitte versuchen Sie es erneut.',
    complete: 'Erledigen war nicht möglich. Bitte versuchen Sie es erneut.',
    reopen: 'Wieder öffnen war nicht möglich. Bitte versuchen Sie es erneut.',
    delete: 'Löschen war nicht möglich. Es wurde nichts verändert.',
    unlink: 'Die Verknüpfung konnte nicht gelöst werden. Es wurde nichts verändert.'
  };

  // code: API-Code (Architektur) | 'rate_limited' | 'offline'.
  // ctx: { action:'link'|'complete'|'reopen'|'delete'|'unlink', targetName?:string }
  // -> { text, reload:boolean (Ansicht neu laden), reshowPrivate:boolean }
  function errorInfo(code, ctx) {
    var c = isObj(ctx) ? ctx : {};
    var action = Object.prototype.hasOwnProperty.call(GENERIC, c.action) ? c.action : 'link';
    var generic = GENERIC[action];
    var info = { text: generic, reload: false, reshowPrivate: false };
    switch (code) {
      case 'TARGET_NOT_FOUND': {
        var name = typeof c.targetName === 'string' && c.targetName ? '„' + c.targetName + '“' : '';
        info.text = 'Das Ziel ' + (name ? name + ' ' : '') +
          'ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.';
        info.reload = true;
        break;
      }
      case 'ALREADY_PLACED':
        info.text = 'Dieses Item ist dort bereits vorhanden.';
        info.reload = true;
        break;
      case 'SAME_LOCATION':
        info.text = 'Das Element liegt bereits hier.';
        break;
      case 'NOT_FOUND':
        info.text = 'Dieses Item existiert nicht mehr. Die Ansicht wird aktualisiert.';
        info.reload = true;
        break;
      case 'PRIVATE_CONFIRM_REQUIRED':
        info.text = 'Dieses Element ist privat. Bitte bestätigen, dass es im Meeting sichtbar sein soll.';
        info.reshowPrivate = true;
        break;
      case 'NOT_LINKED':
        info.text = 'Dieses Element ist nicht verknüpft. Die Ansicht wird aktualisiert.';
        info.reload = true;
        break;
      case 'ARCHIVED_READONLY':
        info.text = 'Im Archiv kann nichts verändert werden.';
        break;
      case 'rate_limited':
        info.text = 'Zu viele Aktionen in kurzer Zeit. Bitte warten Sie einen Moment.';
        break;
      case 'offline':
        info.text = 'Keine Verbindung. Bitte versuchen Sie es erneut, sobald Sie online sind.';
        break;
      default:
        // INVALID_SCOPE, INVALID_INPUT, INVALID_CLIENT_TOKEN, unbekannt: allgemeiner Text der Aktion
        break;
    }
    return info;
  }

  function errorText(code, ctx) {
    return errorInfo(code, ctx).text;
  }

  // ---- Dialog-/Button-Texte (WORT FUER WORT identisch zu iOS LinkLogic.swift) --

  function meetingLabel(title) {
    return typeof title === 'string' && title ? title : 'Meeting';
  }

  function placementLabel(p) {
    if (p.location === 'todos') return TODOS_LABEL;
    return meetingLabel(p.meetingTitle);
  }

  // refType 'topic' | 'todo' -> "Thema" | "ToDo"
  function typeWord(refType) {
    return refType === 'topic' ? 'Thema' : 'ToDo';
  }

  // "Meeting A, Meeting B, Meine ToDos" (alle gueltigen Ablagen, Server-Reihenfolge)
  function placementNames(linkInfo) {
    return normalize(linkInfo).placements.map(placementLabel).join(', ');
  }

  // refType: 'topic' | 'todo'
  function linkDialogTitle(refType) {
    return refType === 'topic' ? 'Thema verlinken' : 'ToDo verlinken';
  }

  function doneChoiceMessage(title, linkInfo) {
    var n = normalize(linkInfo);
    var here = n.current ? placementLabel(n.current) : '';
    return '\u201e' + title + '\u201c ist an ' + n.placements.length + ' Stellen vorhanden (' +
      placementNames(linkInfo) + '). Soll es \u00fcberall oder nur hier (\u201e' + here +
      '\u201c) erledigt werden?';
  }

  // Zaehlt nur NICHT archivierte erledigte Stellen (UX Story 7).
  function reopenChoiceMessage(title, linkInfo) {
    var done = normalize(linkInfo).placements.filter(function (p) { return p.done && !p.archived; });
    return '\u201e' + title + '\u201c ist an ' + done.length + ' Stellen erledigt (' +
      done.map(placementLabel).join(', ') + ').';
  }

  function deleteChoiceTitle(title) {
    return '\u201e' + title + '\u201c l\u00f6schen?';
  }

  // 2. Loeschstufe: KEIN eigener Titel (= deleteChoiceTitle).
  function deleteFinalTitle(title) {
    return deleteChoiceTitle(title);
  }

  function deleteChoiceMessage(refType, linkInfo) {
    var word = typeWord(refType);
    var facts = deleteDialogFacts(linkInfo);
    return 'Dieses ' + word + ' ist an ' + facts.count + ' Stellen vorhanden: ' + placementNames(linkInfo) +
      '. Sie k\u00f6nnen es nur hier entfernen oder \u00fcberall l\u00f6schen.';
  }

  // K2: nur Anzahl der Ablageorte + generischer Satz (keine API-Zaehler).
  function deleteEverywhereConfirmMessage(title, linkInfo) {
    var n = normalize(linkInfo);
    var facts = deleteDialogFacts(linkInfo);
    var text = '\u201e' + title + '\u201c wird an allen ' + facts.count + ' Stellen gel\u00f6scht. ' +
      'Zwischenst\u00e4nde, Anh\u00e4nge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgel\u00f6scht.';
    if (facts.archivedCount > 0) {
      var arch = null;
      for (var i = 0; i < n.placements.length; i++) {
        if (n.placements[i].archived) { arch = n.placements[i]; break; }
      }
      if (arch) {
        text += ' Auch die Ansicht im archivierten Meeting \u201e' + placementLabel(arch) + '\u201c geht verloren.';
      }
    }
    return text + ' Das kann nicht r\u00fcckg\u00e4ngig gemacht werden.';
  }

  function unlinkConfirmMessage(title, linkInfo) {
    var n = normalize(linkInfo);
    var here = n.current ? placementLabel(n.current) : '';
    var others = n.others.map(placementLabel).join(', ');
    return '\u201e' + title + '\u201c wird in \u201e' + here + '\u201c zu einer eigenen Kopie. ' +
      'Danach wirken \u00c4nderungen nicht mehr in den anderen Stellen (' + others + '). ' +
      'Zwischenst\u00e4nde und Anh\u00e4nge bleiben am bisherigen gemeinsamen Item; die neue Kopie startet ohne sie. ' +
      'Die Kopie \u00fcbernimmt Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner. ' +
      'Die Kopie startet offen, ohne Ergebnis.';
  }

  var TEXTS = {
    allPlacesTaken: 'Bereits an allen Stellen vorhanden.',
    doneChoiceTitle: 'Wo erledigen?',
    reopenChoiceTitle: 'Wo wieder \u00f6ffnen?',
    unlinkConfirmTitle: 'Verkn\u00fcpfung l\u00f6sen?',
    scopeButtonDoneHere: 'Nur hier erledigen',
    scopeButtonDoneEverywhere: '\u00dcberall erledigen',
    scopeButtonReopenHere: 'Nur hier \u00f6ffnen',
    scopeButtonReopenEverywhere: '\u00dcberall \u00f6ffnen',
    scopeButtonDeleteHere: 'Nur hier entfernen',
    scopeButtonDeleteEverywhere: '\u00dcberall l\u00f6schen',
    scopeButtonDeleteEverywhereFinal: 'Endg\u00fcltig \u00fcberall l\u00f6schen',
    scopeButtonUnlink: 'Verkn\u00fcpfung l\u00f6sen',
    cancelButton: 'Abbrechen',
    currentPlaceSuffix: 'aktuelle Stelle',
    takenPlaceSuffix: 'bereits vorhanden',
    migrationNotice: 'Geteilte Themen und als ToDo markierte Themen sind jetzt \u201everkn\u00fcpfte Items\u201c. Sie erkennen sie an der Zeile \u201eAuch in: ...\u201c. Ihre Daten sind unver\u00e4ndert.',
    migrationNoticeDismiss: 'Hinweis schlie\u00dfen',
    migrationNoticeHelpLink: 'Mehr in der Hilfe',
    legendTarget: 'Wohin?',
    legendMode: 'Wie soll es dort erscheinen?',
    modeCopyTitle: 'Als Kopie anlegen',
    modeCopyDescription: 'Eine eigenst\u00e4ndige Kopie. Sp\u00e4tere \u00c4nderungen wirken nicht auf das Original (und umgekehrt).',
    copyDetails: '\u00dcbernommen werden Titel, Beschreibung, Topic-Zuweisungen, Ansprechpartner und F\u00e4lligkeit. Zwischenst\u00e4nde, Anh\u00e4nge, Ergebnis und Schlafen-bis werden nicht kopiert.',
    modeLinkedTitle: 'Verkn\u00fcpft anzeigen',
    modeLinkedDescription: 'Ein einziges Item an mehreren Stellen. \u00c4nderungen sind \u00fcberall sichtbar. Erledigen und L\u00f6schen k\u00f6nnen Sie sp\u00e4ter pro Stelle oder \u00fcberall.',
    privateConfirmCheckbox: 'Ja, trotzdem dort anzeigen',
    privateWakeTopic: 'Ein privates Thema ist aufgewacht',
    privateWakeTodo: 'Ein privates Todo ist aufgewacht',
    linkSubmit: 'Verlinken',
    linkSubmitHint: 'Bitte Ziel und Art w\u00e4hlen.',
    closeLabel: 'Schlie\u00dfen',
    scopeEverywhereHint: 'Dieses Ergebnis wird an allen Stellen eingetragen.',
    alsoInLabel: 'Auch in:',
    lessChips: 'weniger',
    onlyHereDoneBadge: 'Nur hier erledigt',
    archivedChipTitle: 'Archiviertes Meeting',
    toastDoneEverywhere: '\u00dcberall erledigt.',
    toastDoneHereLast: 'Erledigt. Damit ist das Item an allen Stellen erledigt.'
  };

  // ---- Texte mit Parametern (ERWEITERUNG texte_verlinkung.md, wortgleich zu iOS) ----

  function sheetInfo(title) {
    return '\u201e' + title + '\u201c an einer weiteren Stelle anzeigen.';
  }

  function privateNotice(refType, meetingName) {
    return 'Dieses ' + typeWord(refType) + ' ist privat. Im Meeting \u201e' + meetingName +
      '\u201c ist es dann ebenfalls sichtbar (z. B. im Export). M\u00f6chten Sie es trotzdem dort anzeigen?';
  }

  // Text der Aufwach-Benachrichtigung (Web). Private Eintraege zeigen NIE den
  // Titel, sondern nur den typabhaengigen Standardtext (Wortlaut wie iOS).
  // kind 'todo' | 'topic'; label: 'Todo' | 'Thema' (nur fuer nicht-private).
  function wakeNotificationBody(item, kind, label) {
    var it = isObj(item) ? item : {};
    if (it.isPrivate === true) return kind === 'topic' ? TEXTS.privateWakeTopic : TEXTS.privateWakeTodo;
    return label + ': ' + (it.title == null ? '' : String(it.title));
  }

  // Verschieben ToDo -> Meeting macht ein privates Element dort sichtbar:
  // Bestaetigung noetig (spiegelt den Server, POST /todos/:id/move).
  function needsMovePrivateConfirm(item, targetType) {
    return isObj(item) && item.isPrivate === true && targetType === 'meeting';
  }

  // N = 1 + Anzahl anderer NICHT archivierter Stellen (archivierte zaehlen nie).
  function scopeContextLine(scope, linkInfo) {
    if (scope === 'everywhere') {
      var active = 1 + normalize(linkInfo).others.filter(function (p) { return !p.archived; }).length;
      return 'Gilt f\u00fcr: \u00fcberall (' + active + ' Stellen)';
    }
    return 'Gilt f\u00fcr: nur \u201e' + currentLabel(linkInfo) + '\u201c';
  }

  function moreChips(n) { return '+' + n + ' weitere'; }
  function moreChipsAria(n) { return n + ' weitere Stellen anzeigen'; }

  function readOnlyNote(linkInfo) {
    var names = normalize(linkInfo).others.map(placementLabel).join(', ');
    return 'Stand von heute (verkn\u00fcpft mit ' + names + '). Hier nicht bearbeitbar.';
  }

  // Label = Chip-Label (gilt auch fuer Archiv, kein Zusatz)
  function navigationAnnouncement(refType, label) {
    return typeWord(refType) + ' ge\u00f6ffnet in \u201e' + label + '\u201c';
  }

  function toastLinked(refType, target) {
    return typeWord(refType) + ' verlinkt: erscheint jetzt auch in \u201e' + target + '\u201c.';
  }
  function toastCopied(target) { return 'Kopie in \u201e' + target + '\u201c angelegt.'; }
  function toastDeleteEverywhere(title) { return '\u201e' + title + '\u201c wurde an allen Stellen gel\u00f6scht.'; }
  function toastUnlinked(title) {
    return 'Verkn\u00fcpfung gel\u00f6st. \u201e' + title + '\u201c ist hier jetzt eine eigene Kopie.';
  }

  // Erledigen-Toast aus dem linkInfo VOR der Aktion.
  function doneToastText(scope, linkInfo) {
    if (scope === 'everywhere') return TEXTS.toastDoneEverywhere;
    var open = normalize(linkInfo).others.filter(function (p) { return !p.archived && !p.done; }).map(placementLabel);
    if (open.length === 0) return TEXTS.toastDoneHereLast;
    return 'In \u201e' + currentLabel(linkInfo) + '\u201c erledigt. Weiterhin offen in: ' + open.join(', ') + '.';
  }

  // Loeschen-Toast aus dem linkInfo VOR der Aktion.
  function deleteToastText(scope, title, linkInfo) {
    if (scope === 'everywhere') return toastDeleteEverywhere(title);
    var names = normalize(linkInfo).others.map(placementLabel).join(', ');
    return 'Aus \u201e' + currentLabel(linkInfo) + '\u201c entfernt. Weiterhin vorhanden in: ' + names + '.';
  }

  // ---- Migrations-Einmalhinweis (S8): Regel ----
  function migrationNoticeKey(username) {
    if (typeof username !== 'string' || !username) return null;
    return 'linkMigrationNoticeDismissed.' + username;
  }
  // anzeigen gdw. supportsLinking && eingeloggt && nicht geschlossen && mind. ein verknuepftes Item
  function shouldShowMigrationNotice(state) {
    var st = isObj(state) ? state : {};
    return st.supportsLinking === true && st.loggedIn === true &&
      st.dismissed !== true && st.hasLinkedItem === true;
  }

  function isLinked(linkInfo) { return normalize(linkInfo).linked; }
  function currentLabel(linkInfo) {
    var n = normalize(linkInfo);
    return n.current ? placementLabel(n.current) : '';
  }

  var api = {
    isLinked: isLinked,
    currentLabel: currentLabel,
    targetOptions: targetOptions,
    uniqueLinkedEntries: uniqueLinkedEntries,
    meetingLabel: meetingLabel,
    typeWord: typeWord,
    deleteFinalTitle: deleteFinalTitle,
    sheetInfo: sheetInfo,
    privateNotice: privateNotice,
    wakeNotificationBody: wakeNotificationBody,
    needsMovePrivateConfirm: needsMovePrivateConfirm,
    scopeContextLine: scopeContextLine,
    moreChips: moreChips,
    moreChipsAria: moreChipsAria,
    readOnlyNote: readOnlyNote,
    navigationAnnouncement: navigationAnnouncement,
    toastLinked: toastLinked,
    toastCopied: toastCopied,
    toastDeleteEverywhere: toastDeleteEverywhere,
    toastUnlinked: toastUnlinked,
    doneToastText: doneToastText,
    deleteToastText: deleteToastText,
    migrationNoticeKey: migrationNoticeKey,
    shouldShowMigrationNotice: shouldShowMigrationNotice,
    TEXTS: TEXTS,
    availableTargets: availableTargets,
    needsDoneScopePrompt: needsDoneScopePrompt,
    needsReopenScopePrompt: needsReopenScopePrompt,
    needsDeleteScopePrompt: needsDeleteScopePrompt,
    canUnlink: canUnlink,
    onlyHereDone: onlyHereDone,
    alsoInEntries: alsoInEntries,
    deleteDialogFacts: deleteDialogFacts,
    notificationKey: notificationKey,
    errorInfo: errorInfo,
    errorText: errorText,
    placementLabel: placementLabel,
    placementNames: placementNames,
    linkDialogTitle: linkDialogTitle,
    doneChoiceMessage: doneChoiceMessage,
    reopenChoiceMessage: reopenChoiceMessage,
    deleteChoiceTitle: deleteChoiceTitle,
    deleteChoiceMessage: deleteChoiceMessage,
    deleteEverywhereConfirmMessage: deleteEverywhereConfirmMessage,
    unlinkConfirmMessage: unlinkConfirmMessage,
    TODOS_LABEL: TODOS_LABEL
  };

  root.ThreadLinks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
