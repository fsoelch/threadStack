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

  function alsoInEntries(linkInfo) {
    var n = normalize(linkInfo);
    if (!n.linked) return [];
    return n.others.map(function (p) {
      var isTodos = p.location === 'todos';
      var label = isTodos ? TODOS_LABEL : (p.meetingTitle || 'Meeting');
      var statusText = statusTextOf(p);
      var openArchive = p.archived && !!p.meetingId;
      var clickable = isTodos ? !!p.refId : !!p.meetingId;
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

  // meetings: aktive Meetings aus GET /meetings ({id,title,color,archived?}).
  // Rueckgabe: [{type:'meeting', meetingId, label, color} | {type:'todos', meetingId:null, label, color:null}]
  function availableTargets(linkInfo, meetings) {
    var n = normalize(linkInfo);
    var usedMeetings = {};
    var todosUsed = false;
    n.placements.forEach(function (p) {
      if (p.location === 'todos') todosUsed = true;
      else if (p.meetingId) usedMeetings[p.meetingId] = true;
    });
    var out = [];
    var list = Array.isArray(meetings) ? meetings : [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!isObj(m) || typeof m.id !== 'string' || !m.id) continue;
      if (m.archived === true || m.archived === 1) continue;
      if (Object.prototype.hasOwnProperty.call(usedMeetings, m.id)) continue;
      out.push({
        type: 'meeting',
        meetingId: m.id,
        label: typeof m.title === 'string' && m.title ? m.title : 'Meeting',
        color: typeof m.color === 'string' ? m.color : null
      });
    }
    if (!todosUsed) out.push({ type: 'todos', meetingId: null, label: TODOS_LABEL, color: null });
    return out;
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

  var TEXTS = {
    allPlacesTaken: 'Bereits an allen Stellen vorhanden.',
    offlineGate: 'Offline nicht m\u00f6glich. Verlinken, Erledigen und L\u00f6schen brauchen eine Verbindung.',
    notSynced: 'Noch nicht synchronisiert. Verlinken ist m\u00f6glich, sobald das Item hochgeladen wurde.'
  };

  var api = {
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
    TODOS_LABEL: TODOS_LABEL
  };

  root.ThreadLinks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
