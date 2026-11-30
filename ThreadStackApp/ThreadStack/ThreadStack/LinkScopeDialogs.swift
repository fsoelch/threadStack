//
//  LinkScopeDialogs.swift
//  ThreadStack
//
//  Paket I3 (Verlinkungskonzept ToDos/Themen): Scope-/Loesch-/Loesen-Abfragen als
//  ViewModifier (erweitert das bestehende confirmationDialog-Muster, kein neues
//  Dialogsystem) und die reine, testbare UI-Logik (`LinkUILogic`) fuer alle
//  I3-Views. ALLE Regeln und Texte, die es bereits in `LinkLogic` (I1) gibt, werden
//  von dort bezogen - hier stehen nur Texte, die LinkLogic nicht kennt.
//

import SwiftUI

// MARK: - Anfrage-Modell

/// Eine offene Scope-Abfrage (Erledigen / Wieder oeffnen / Loeschen / Verknuepfung loesen).
struct LinkScopeRequest: Identifiable, Equatable {
    enum Kind: Equatable { case done, reopen, delete, unlink }

    let id = UUID()
    let kind: Kind
    let refType: LinkRefType
    let title: String
    let linkInfo: LinkInfo?
    /// Ablage-ID (fuer Listen-Aktionen, die mehrere Zeilen kennen; sonst leer).
    var refId: String = ""
}

/// Inhalt eines Scope-Dialogs (Stufe 1).
struct LinkScopeDialogContent: Equatable {
    let title: String
    let message: String
    /// "Nur hier ..." (nil bei Verknuepfung loesen: dort nur eine Aktion).
    let hereLabel: String?
    /// "Ueberall ..." bzw. "Verknuepfung loesen".
    let everywhereLabel: String
    let everywhereIsDestructive: Bool
}

/// Ziel der Navigation aus einem "Auch in"-Chip.
enum LinkNavigationAction: Equatable {
    case openArchive(meetingId: String)
    case meeting(meetingId: String)
    case todos
    case none
}

// MARK: - Reine UI-Logik

enum LinkUILogic {

    // MARK: Capability

    /// Ohne `supportsLinking` (alter Server) wird `linkInfo` komplett ignoriert -> Verhalten wie heute.
    static func effectiveLinkInfo(_ linkInfo: LinkInfo?, supportsLinking: Bool) -> LinkInfo? {
        supportsLinking ? linkInfo : nil
    }

    // MARK: Scope-Entscheidungen (Wrapper um LinkLogic + Capability)

    static func completeNeedsScope(_ linkInfo: LinkInfo?, supportsLinking: Bool) -> Bool {
        supportsLinking && LinkLogic.needsDoneScopePrompt(linkInfo)
    }

    static func reopenNeedsScope(_ linkInfo: LinkInfo?, supportsLinking: Bool) -> Bool {
        supportsLinking && LinkLogic.needsReopenScopePrompt(linkInfo)
    }

    static func deleteNeedsScope(_ linkInfo: LinkInfo?, supportsLinking: Bool) -> Bool {
        supportsLinking && LinkLogic.needsDeleteScopePrompt(linkInfo)
    }

    /// "Verknuepfung loesen" und "Verlinken" nur mit Capability, nicht im Archiv-Nur-Lesen-Modus.
    static func showsUnlink(_ linkInfo: LinkInfo?, supportsLinking: Bool, isReadOnly: Bool) -> Bool {
        supportsLinking && !isReadOnly && LinkLogic.canUnlink(linkInfo)
    }

    static func showsLinkAction(supportsLinking: Bool, isReadOnly: Bool) -> Bool {
        supportsLinking && !isReadOnly
    }

    // MARK: Dialoginhalte

    static func dialogContent(for r: LinkScopeRequest) -> LinkScopeDialogContent {
        switch r.kind {
        case .done:
            return LinkScopeDialogContent(
                title: LinkLogic.doneChoiceTitle,
                message: LinkLogic.doneChoiceMessage(title: r.title, linkInfo: r.linkInfo),
                hereLabel: LinkLogic.scopeButtonDoneHere,
                everywhereLabel: LinkLogic.scopeButtonDoneEverywhere,
                everywhereIsDestructive: false)
        case .reopen:
            return LinkScopeDialogContent(
                title: LinkLogic.reopenChoiceTitle,
                message: LinkLogic.reopenChoiceMessage(title: r.title, linkInfo: r.linkInfo),
                hereLabel: LinkLogic.scopeButtonReopenHere,
                everywhereLabel: LinkLogic.scopeButtonReopenEverywhere,
                everywhereIsDestructive: false)
        case .delete:
            return LinkScopeDialogContent(
                title: LinkLogic.deleteChoiceTitle(title: r.title),
                message: LinkLogic.deleteChoiceMessage(refType: r.refType, linkInfo: r.linkInfo),
                hereLabel: LinkLogic.scopeButtonDeleteHere,
                everywhereLabel: LinkLogic.scopeButtonDeleteEverywhere,
                everywhereIsDestructive: true)
        case .unlink:
            return LinkScopeDialogContent(
                title: LinkLogic.unlinkConfirmTitle,
                message: LinkLogic.unlinkConfirmMessage(title: r.title, linkInfo: r.linkInfo),
                hereLabel: nil,
                everywhereLabel: LinkLogic.scopeButtonUnlink,
                everywhereIsDestructive: false)
        }
    }

    /// Stufe 2 von "Ueberall loeschen" (nur dieser Pfad hat eine Zweitbestaetigung).
    static let deleteFinalTitle = "Endgültig überall löschen?"

    static func deleteFinalMessage(_ r: LinkScopeRequest) -> String {
        LinkLogic.deleteEverywhereConfirmMessage(title: r.title, linkInfo: r.linkInfo)
    }

    // MARK: "Gilt fuer" im Ergebnis-Sheet (UX S5)

    /// nil bei nicht verknuepftem Item oder `here` ohne bekannte aktuelle Stelle.
    static func scopeContextLine(scope: LinkScope, linkInfo: LinkInfo?) -> String? {
        let n = LinkLogic.normalize(linkInfo)
        guard n.linked else { return nil }
        switch scope {
        case .everywhere:
            return "Gilt für: überall (\(n.placements.count) Stellen)"
        case .here:
            guard let cur = n.current else { return nil }
            return "Gilt für: nur „\(LinkLogic.placementLabel(cur))“"
        }
    }

    static func everywhereResultHint(scope: LinkScope, linkInfo: LinkInfo?) -> String? {
        guard scope == .everywhere, LinkLogic.normalize(linkInfo).linked else { return nil }
        return "Dieses Ergebnis wird an allen Stellen eingetragen."
    }

    // MARK: Toasts

    static func unlinkSuccessToast(title: String) -> String {
        "Verknüpfung gelöst. „\(title)“ ist hier jetzt eine eigene Kopie."
    }

    static func linkSuccessToast(refType: LinkRefType, mode: LinkMode, targetTitle: String) -> String {
        switch mode {
        case .linked: return "\(refType == .topic ? "Thema" : "ToDo") verlinkt: erscheint jetzt auch in „\(targetTitle)“"
        case .copy:   return "Kopie in „\(targetTitle)“ angelegt"
        }
    }

    // MARK: Verlinken-Sheet

    static let sheetTargetHeader = "Wohin?"
    static let sheetModeHeader = "Wie soll es dort erscheinen?"
    static let sheetSubmit = "Verlinken"
    static let sheetPrivateToggle = "Trotzdem dort anzeigen"

    static let modeCopyTitle = "Als Kopie anlegen"
    static let modeLinkedTitle = "Verknüpft anzeigen"

    static func modeTitle(_ mode: LinkMode) -> String {
        mode == .copy ? modeCopyTitle : modeLinkedTitle
    }

    static func modeDescription(_ mode: LinkMode) -> String {
        switch mode {
        case .copy:
            return "Eine eigenständige Kopie. Spätere Änderungen wirken nicht auf das Original (und umgekehrt)."
        case .linked:
            return "Ein einziges Item an mehreren Stellen. Änderungen sind überall sichtbar. Erledigen und Löschen können Sie später pro Stelle oder überall."
        }
    }

    /// Zweite, kleine Zeile bei "Kopie": Fälligkeit nur bei ToDo -> ToDo (UX S1).
    static func copyDetails(sourceRefType: LinkRefType, target: LinkTarget?) -> String {
        var taken = "Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner"
        if sourceRefType == .todo, target == .todos { taken += ", Fälligkeit" }
        return "Übernommen werden \(taken). Zwischenstände, Anhänge, Ergebnis und Schlafen-bis werden nicht kopiert."
    }

    /// Privat-Hinweis gdw. privates Item UND Ziel ist ein Meeting (UX S1 Punkt 4).
    static func needsPrivateConfirmation(isPrivate: Bool, target: LinkTarget?) -> Bool {
        guard isPrivate, case .meeting = target else { return false }
        return true
    }

    static func privateNotice(refType: LinkRefType, targetTitle: String) -> String {
        let word = refType == .topic ? "Thema" : "ToDo"
        return "Dieses \(word) ist privat. Im Meeting „\(targetTitle)“ ist es dann ebenfalls sichtbar (z.B. im Export). Möchten Sie es trotzdem dort anzeigen?"
    }

    /// Verlinken ist ausloesbar gdw. Ziel + Art gewaehlt, ggf. Privat bestaetigt, nicht beschaeftigt.
    static func canSubmitLink(target: LinkTarget?, mode: LinkMode?, needsPrivate: Bool,
                              privateConfirmed: Bool, loading: Bool) -> Bool {
        guard !loading, target != nil, mode != nil else { return false }
        return !needsPrivate || privateConfirmed
    }

    /// Zeilen-Beschriftung fuer VoiceOver: "Meeting B, bereits vorhanden, nicht auswählbar".
    static func targetAccessibilityLabel(_ option: LinkTargetOption) -> String {
        guard let note = option.availability.label else { return option.title }
        return "\(option.title), \(note), nicht auswählbar"
    }

    /// Legacy (alter Server ohne `supportsLinking`): Teilen-Sheet wie bisher.
    static func sheetTitle(refType: LinkRefType, supportsLinking: Bool) -> String {
        supportsLinking ? LinkLogic.linkDialogTitle(refType) : "Thema teilen"
    }

    static func sheetNavTitle(supportsLinking: Bool) -> String {
        supportsLinking ? "Verlinken" : "Thema teilen"
    }

    static func sheetSubmitLabel(supportsLinking: Bool) -> String {
        supportsLinking ? sheetSubmit : "Teilen"
    }

    // MARK: Fehlertexte

    /// Nutzertext zu einem Fehler: `LinkAPIError` -> Text per Code (K1), sonst
    /// Offline-/Transporttexte bzw. `localizedDescription` (wie bisher). `action` waehlt den Text bei Link-Fehlern.
    static func errorMessage(_ error: Error, action: LinkAction, targetName: String? = nil) -> String {
        if let e = error as? LinkAPIError {
            return LinkLogic.errorText(code: e.code, action: action, targetName: e.targetName ?? targetName)
        }
        // Offline-/Transportfehler: bestehende Offline-Texte; sonst der bisherige (bereits kuratierte)
        // Fehlertext der App - Verhalten wie vor dem Verlinkungskonzept.
        let offlineText = OfflineGating.message(for: error, fallback: "")
        return offlineText.isEmpty ? error.localizedDescription : offlineText
    }

    /// Soll nach dem Fehler neu geladen werden (K1)?
    static func shouldReload(_ error: Error) -> Bool {
        (error as? LinkAPIError)?.shouldReload ?? false
    }

    // MARK: "Auch in"-Zeile

    /// Chips: erste `limit` sichtbar, Rest hinter "+N weitere" (UX S2).
    static func visibleEntries(_ entries: [LinkAlsoInEntry], expanded: Bool,
                               limit: Int = LinkLogic.alsoInVisibleLimit) -> (visible: [LinkAlsoInEntry], hiddenCount: Int) {
        guard !expanded, entries.count > limit else { return (entries, 0) }
        return (Array(entries.prefix(limit)), entries.count - limit)
    }

    static func moreButtonLabel(hiddenCount: Int) -> String { "+\(hiddenCount) weitere" }

    /// Chip-Text: "Meeting B · erledigt" (Status als Text, nicht nur Farbe).
    static func chipText(_ e: LinkAlsoInEntry) -> String {
        e.statusText.isEmpty ? e.label : "\(e.label) · \(e.statusText)"
    }

    /// VoiceOver-Label; nicht interaktiv (Archiv-Nur-Lesen) ohne ". Öffnen".
    static func chipAccessibilityLabel(_ e: LinkAlsoInEntry, interactive: Bool) -> String {
        guard interactive else {
            return "Auch in \(e.label)" + (e.statusText.isEmpty ? "" : ", \(e.statusText)")
        }
        return e.accessibilityLabel
    }

    static func navigation(for nav: LinkNavTarget) -> LinkNavigationAction {
        guard nav.clickable else { return .none }
        if nav.archived {
            // K7: archiviert -> Archivansicht des Meetings
            if let mid = nav.meetingId, nav.openArchive { return .openArchive(meetingId: mid) }
            return .none
        }
        switch nav.location {
        case .todos: return .todos
        case .meeting:
            if let mid = nav.meetingId { return .meeting(meetingId: mid) }
            return .none
        }
    }

    static let onlyHereDoneBadgeText = "Nur hier erledigt"

    /// VoiceOver-Ansage nach Chip-Navigation (UX Story 5): "Thema geöffnet in Meeting B".
    static func navigationAnnouncement(refType: LinkRefType, label: String) -> String {
        "\(refType == .topic ? "Thema" : "ToDo") geöffnet in \(label)"
    }

    /// Dauer des Ziel-Highlights nach Navigation (UX S2: 2 s).
    static let highlightDuration: TimeInterval = 2

    // MARK: Migrations-Einmalhinweis (UX S8, Text identisch zum Web)

    static let migrationNoticeText = "Geteilte Themen und als ToDo markierte Themen sind jetzt „verknüpfte Items“. Sie erkennen sie an der Zeile „Auch in: ...“. Ihre Daten sind unverändert."
    static let migrationNoticeDismissLabel = "Hinweis schließen"

    /// UserDefaults-Flag je Benutzer (mehrere Konten auf einem Geraet).
    static func migrationNoticeKey(username: String?) -> String {
        "linkMigrationNoticeDismissed.\(username ?? "")"
    }

    static func shouldShowMigrationNotice(supportsLinking: Bool, loggedIn: Bool, dismissed: Bool) -> Bool {
        supportsLinking && loggedIn && !dismissed
    }

    /// Archivansicht (readOnly): Hinweis ohne Aktionen (UX Story 10).
    static func readOnlyNote(_ linkInfo: LinkInfo?) -> String? {
        let others = LinkLogic.alsoInEntries(linkInfo).map { $0.label }
        guard !others.isEmpty else { return nil }
        return "Stand von heute (verknüpft mit \(others.joined(separator: ", "))). Hier nicht bearbeitbar."
    }
}

// MARK: - ViewModifier

private struct LinkScopeDialogsModifier: ViewModifier {
    @Binding var request: LinkScopeRequest?
    let onScope: (LinkScopeRequest, LinkScope) -> Void
    let onUnlink: (LinkScopeRequest) -> Void
    @State private var finalDelete: LinkScopeRequest?

    func body(content: Content) -> some View {
        content
            .confirmationDialog(
                request.map { LinkUILogic.dialogContent(for: $0).title } ?? "",
                isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }),
                titleVisibility: .visible,
                presenting: request
            ) { r in
                let c = LinkUILogic.dialogContent(for: r)
                // Standardfokus nicht-destruktiv: Hier-Variante zuerst, Ueberall-/Loeschen-Variante
                // danach, destruktive Rolle nur beim Loeschen. Abbrechen = Cancel-Rolle.
                if r.kind == .unlink {
                    Button(c.everywhereLabel) { onUnlink(r) }
                } else {
                    if let here = c.hereLabel {
                        Button(here) { onScope(r, .here) }
                    }
                    if c.everywhereIsDestructive {
                        Button(c.everywhereLabel, role: .destructive) {
                            // Stufe 2 erst nach dem Schliessen von Stufe 1 praesentieren.
                            DispatchQueue.main.async { finalDelete = r }
                        }
                    } else {
                        Button(c.everywhereLabel) { onScope(r, .everywhere) }
                    }
                }
                Button(LinkLogic.cancelButton, role: .cancel) {}
            } message: { r in
                Text(LinkUILogic.dialogContent(for: r).message)
            }
            .confirmationDialog(
                LinkUILogic.deleteFinalTitle,
                isPresented: Binding(get: { finalDelete != nil }, set: { if !$0 { finalDelete = nil } }),
                titleVisibility: .visible,
                presenting: finalDelete
            ) { r in
                Button(LinkLogic.scopeButtonDeleteEverywhereFinal, role: .destructive) { onScope(r, .everywhere) }
                Button(LinkLogic.cancelButton, role: .cancel) {}
            } message: { r in
                Text(LinkUILogic.deleteFinalMessage(r))
            }
    }
}

extension View {
    /// Scope-Abfragen fuer verknuepfte Items (Erledigen/Oeffnen/Loeschen/Loesen). Der Aufrufer
    /// setzt `request` nur, wenn `LinkUILogic.*NeedsScope` wahr ist (sonst direkt ausfuehren).
    /// Offline-Gating bleibt an den ausloesenden Buttons (`.offlineGated`) - die Dialoge
    /// werden offline gar nicht erst geoeffnet.
    func linkScopeDialogs(request: Binding<LinkScopeRequest?>,
                          onScope: @escaping (LinkScopeRequest, LinkScope) -> Void,
                          onUnlink: @escaping (LinkScopeRequest) -> Void) -> some View {
        modifier(LinkScopeDialogsModifier(request: request, onScope: onScope, onUnlink: onUnlink))
    }
}
