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
/// Traegt alles, was zur Ausfuehrung noetig ist (Ablage + Meeting), damit Listen- und Zeilen-Aktionen
/// denselben Ausfuehrungspfad (`LinkItemExecutor`) nutzen.
struct LinkScopeRequest: Identifiable, Equatable {
    enum Kind: Equatable { case done, reopen, delete, unlink }

    let id = UUID()
    let kind: Kind
    let ref: ItemRef
    /// Meeting der Ablage (nur Themen noetig).
    let meetingId: String?
    let title: String
    let linkInfo: LinkInfo?

    var refType: LinkRefType { ref.refType }
    var refId: String { ref.refId }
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

    /// Erzeugt die Scope-Abfrage; `nil` = keine Abfrage noetig (Aktion direkt mit `here` ausfuehren).
    /// `.unlink` liefert immer eine Anfrage (Bestaetigung).
    static func scopeRequest(_ kind: LinkScopeRequest.Kind, ref: ItemRef, meetingId: String?, title: String,
                             linkInfo: LinkInfo?, supportsLinking: Bool) -> LinkScopeRequest? {
        let needs: Bool
        switch kind {
        case .done:   needs = completeNeedsScope(linkInfo, supportsLinking: supportsLinking)
        case .reopen: needs = reopenNeedsScope(linkInfo, supportsLinking: supportsLinking)
        case .delete: needs = deleteNeedsScope(linkInfo, supportsLinking: supportsLinking)
        case .unlink: needs = true
        }
        guard needs else { return nil }
        return LinkScopeRequest(kind: kind, ref: ref, meetingId: meetingId, title: title, linkInfo: linkInfo)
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

    /// Stufe 2 von "Ueberall loeschen": Titel wie Web (`LinkLogic.deleteChoiceTitle`).
    static func deleteFinalTitle(_ r: LinkScopeRequest) -> String { LinkLogic.deleteChoiceTitle(title: r.title) }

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
            return "Gilt für: überall (\(LinkLogic.activePlacementCount(linkInfo)) Stellen)"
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

    static func linkSuccessToast(refType: LinkRefType, mode: LinkMode, targetTitle: String) -> String {
        switch mode {
        case .linked: return LinkLogic.toastLinked(refType: refType, target: targetTitle)
        case .copy:   return LinkLogic.toastCopied(target: targetTitle)
        }
    }

    /// Momentum-Toast hat Vorrang: kam waehrend der Aktion ein Toast hinzu (Server lieferte `momentum`),
    /// entfaellt der Link-Toast (Web und iOS gleich).
    static func showsLinkToast(toastCountBefore: Int, toastCountAfter: Int) -> Bool {
        toastCountAfter <= toastCountBefore
    }

    // MARK: Verlinken-Sheet

    // View-Literale als Konstanten (kein Text direkt in Views).
    static func sheetIntro(title: String) -> String { "„\(title)“ an einer weiteren Stelle anzeigen." }
    static let menuLink = "Verlinken …"
    static var menuUnlink: String { LinkLogic.scopeButtonUnlink + " …" }
    static let accessibilityActionLink = "Verlinken"
    static let alsoInLabel = "Auch in:"
    static func moreAccessibilityLabel(hiddenCount: Int) -> String { "\(hiddenCount) weitere Stellen anzeigen" }
    static let accessibilityHintSelect = "Doppeltippen zum Auswählen"
    static let closeLabel = "Schließen"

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

    /// Zweite, kleine Zeile bei "Kopie" (immer, F4/A-ARCH-6; bindende Textliste).
    static let copyDetails = "Übernommen werden Titel, Beschreibung, Topic-Zuweisungen, Ansprechpartner und Fälligkeit. Zwischenstände, Anhänge, Ergebnis und Schlafen-bis werden nicht kopiert."

    /// Privat-Hinweis gdw. privates Item UND Ziel ist ein Meeting (UX S1 Punkt 4).
    static func needsPrivateConfirmation(isPrivate: Bool, target: LinkTarget?) -> Bool {
        guard isPrivate, case .meeting = target else { return false }
        return true
    }

    static func privateNotice(refType: LinkRefType, targetTitle: String) -> String {
        "Dieses \(LinkLogic.typeWord(refType)) ist privat. Im Meeting „\(targetTitle)“ ist es dann ebenfalls sichtbar (z. B. im Export). Möchten Sie es trotzdem dort anzeigen?"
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
        "\(LinkLogic.typeWord(refType)) geöffnet in „\(label)“"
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

    static func shouldShowMigrationNotice(supportsLinking: Bool, loggedIn: Bool, dismissed: Bool,
                                          hasLinkedItem: Bool) -> Bool {
        supportsLinking && loggedIn && !dismissed && hasLinkedItem
    }

    /// Gibt es mindestens ein verknuepftes Item (Themen oder ToDos)?
    static func hasLinkedItem(meetings: [Meeting], todos: [TodoItem]) -> Bool {
        meetings.contains { $0.topics.contains { LinkLogic.normalize($0.linkInfo).linked } }
            || todos.contains { LinkLogic.normalize($0.linkInfo).linked }
    }

    // MARK: Themen-Detail: verknuepfte Items nur einmal

    /// Gruppiert verknuepfte Themen ueber `linkInfo.id`; Repraesentant = erste NICHT archivierte Ablage
    /// (sonst die erste). Nicht verknuepfte Themen bleiben unveraendert; Reihenfolge = erstes Vorkommen.
    static func dedupeLinkedTopics(_ items: [(topic: Topic, meetingId: String)]) -> [(topic: Topic, meetingId: String)] {
        var result: [(topic: Topic, meetingId: String)] = []
        var indexByKey: [String: Int] = [:]
        for item in items {
            let n = LinkLogic.normalize(item.topic.linkInfo)
            guard n.linked, let key = n.id else { result.append(item); continue }
            if let i = indexByKey[key] {
                let existingArchived = LinkLogic.normalize(result[i].topic.linkInfo).current?.archived ?? false
                let newArchived = n.current?.archived ?? false
                if existingArchived && !newArchived { result[i] = item }
            } else {
                indexByKey[key] = result.count
                result.append(item)
            }
        }
        return result
    }

    /// Archivansicht (readOnly): Hinweis ohne Aktionen (UX Story 10).
    static func readOnlyNote(_ linkInfo: LinkInfo?) -> String? {
        let others = LinkLogic.alsoInEntries(linkInfo).map { $0.label }
        guard !others.isEmpty else { return nil }
        return "Stand von heute (verknüpft mit \(others.joined(separator: ", "))). Hier nicht bearbeitbar."
    }
}

// MARK: - Ausfuehrung (EIN Pfad fuer Zeilen- und Listen-Aktionen)

/// Fuehrt Link-Aktionen gegen `AppState` aus (`switch` ueber `refType`) und kennt EINE Fehlerpolitik:
/// bei veraltetem Zustand (K1) neu laden, Nutzertext ueber `LinkUILogic.errorMessage`.
@MainActor
enum LinkItemExecutor {

    /// Gemeinsame Fehlerbehandlung aller Link-Aktionen (inkl. Verlinken-Sheet).
    static func handle(_ error: Error, action: LinkAction, targetName: String? = nil,
                       state: AppState, onError: (String) -> Void) {
        if LinkUILogic.shouldReload(error) { Task { await state.refreshAll(showSpinner: false) } }
        onError(LinkUILogic.errorMessage(error, action: action, targetName: targetName))
    }

    /// Wiederoeffnen/Loeschen mit Scope.
    static func run(_ r: LinkScopeRequest, scope: LinkScope, state: AppState, onError: @escaping (String) -> Void) {
        switch r.kind {
        case .reopen:
            Task {
                do {
                    switch r.refType {
                    case .topic:
                        guard let m = r.meetingId else { return }
                        try await state.reopenTopic(meetingId: m, id: r.refId, scope: scope)
                    case .todo:
                        try await state.reopenTodo(id: r.refId, scope: scope)
                    }
                } catch { handle(error, action: .reopen, state: state, onError: onError) }
            }
        case .delete:
            Task {
                do {
                    switch r.refType {
                    case .topic:
                        guard let m = r.meetingId else { return }
                        try await state.deleteTopic(meetingId: m, id: r.refId, scope: scope)
                    case .todo:
                        try await state.deleteTodo(id: r.refId, scope: scope)
                    }
                    if state.supportsLinking,
                       let toast = LinkLogic.deleteToast(scope: scope, title: r.title, linkInfo: r.linkInfo) {
                        state.showToast(toast)
                    }
                } catch { handle(error, action: .delete, state: state, onError: onError) }
            }
        case .done, .unlink:
            break   // Erledigen oeffnet das Ergebnis-Sheet (Aufrufer), Loesen siehe `unlink`
        }
    }

    static func unlink(_ r: LinkScopeRequest, state: AppState, onError: @escaping (String) -> Void) {
        let title = r.title
        Task {
            do {
                try await state.unlinkItem(r.ref)
                state.showToast(LinkLogic.toastUnlinked(title: title))
            } catch { handle(error, action: .unlink, state: state, onError: onError) }
        }
    }
}

/// Aktionen EINER Zeile (Thema/ToDo): buendelt Kontext und Abfrage-Binding, damit Zeilen-Views nur
/// `requestComplete/Reopen/Delete/Unlink` aufrufen.
@MainActor
struct LinkItemActions {
    let state: AppState
    let ref: ItemRef
    let meetingId: String?
    let title: String
    /// Rohes `linkInfo` des Items (die Capability-Pruefung passiert in `LinkUILogic`).
    let linkInfo: LinkInfo?
    let scopeRequest: Binding<LinkScopeRequest?>
    let onError: (String) -> Void

    private func request(_ kind: LinkScopeRequest.Kind) -> LinkScopeRequest? {
        LinkUILogic.scopeRequest(kind, ref: ref, meetingId: meetingId, title: title, linkInfo: linkInfo,
                                 supportsLinking: state.supportsLinking)
    }

    private func plain(_ kind: LinkScopeRequest.Kind) -> LinkScopeRequest {
        LinkScopeRequest(kind: kind, ref: ref, meetingId: meetingId, title: title, linkInfo: linkInfo)
    }

    /// Erledigen: bei Abfrage-Bedarf Dialog, sonst `direct` (oeffnet das Ergebnis-Sheet mit `here`).
    func requestComplete(direct: () -> Void) {
        if let r = request(.done) { scopeRequest.wrappedValue = r } else { direct() }
    }

    func requestReopen() {
        if let r = request(.reopen) { scopeRequest.wrappedValue = r }
        else { LinkItemExecutor.run(plain(.reopen), scope: .here, state: state, onError: onError) }
    }

    /// Loeschen eines SERVER-Items: bei verknuepftem Item Dialog, sonst direkt.
    func requestDelete() {
        if let r = request(.delete) { scopeRequest.wrappedValue = r }
        else { LinkItemExecutor.run(plain(.delete), scope: .here, state: state, onError: onError) }
    }

    func requestUnlink() {
        scopeRequest.wrappedValue = plain(.unlink)
    }
}

// MARK: - ViewModifier

private struct LinkScopeDialogsModifier: ViewModifier {
    @Binding var request: LinkScopeRequest?
    let onScope: (LinkScopeRequest, LinkScope) -> Void
    let onUnlink: ((LinkScopeRequest) -> Void)?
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
                    if let onUnlink { Button(c.everywhereLabel) { onUnlink(r) } }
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
                finalDelete.map { LinkUILogic.deleteFinalTitle($0) } ?? "",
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

private struct LinkItemDialogsModifier: ViewModifier {
    @Binding var request: LinkScopeRequest?
    let onComplete: (LinkScope) -> Void
    let onError: (String) -> Void
    @EnvironmentObject private var state: AppState

    func body(content: Content) -> some View {
        content.modifier(LinkScopeDialogsModifier(
            request: $request,
            onScope: { r, scope in
                if r.kind == .done { onComplete(scope) }
                else { LinkItemExecutor.run(r, scope: scope, state: state, onError: onError) }
            },
            onUnlink: { r in LinkItemExecutor.unlink(r, state: state, onError: onError) }))
    }
}

extension View {
    /// Scope-Abfragen fuer verknuepfte Items (Erledigen/Oeffnen/Loeschen/Loesen) samt Ausfuehrung.
    /// Aufrufer setzen `request` ueber `LinkItemActions`. Offline-Gating bleibt an den ausloesenden
    /// Buttons (`.offlineGated`) - die Dialoge werden offline gar nicht erst geoeffnet.
    func linkItemDialogs(request: Binding<LinkScopeRequest?>,
                         onComplete: @escaping (LinkScope) -> Void = { _ in },
                         onError: @escaping (String) -> Void) -> some View {
        modifier(LinkItemDialogsModifier(request: request, onComplete: onComplete, onError: onError))
    }
}
