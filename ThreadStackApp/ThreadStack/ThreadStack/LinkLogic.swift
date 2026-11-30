//
//  LinkLogic.swift
//  ThreadStack
//
//  Paket I1 (Verlinkungskonzept ToDos/Themen): reine Entscheidungslogik und Texte.
//  Swift-Pendant zu public/links.js (Paket W1) - gleiche Regeln (Architektur "Daten fuer
//  die UI", K4/K6/K7) und gleiche Texte (UX "Fehlermeldungen"/Dialoge, K1/K2/K5).
//  Keine UI, kein Networking, keine Seiteneffekte.
//
//  Die gesamte Interpretation von `LinkInfo` laeuft ueber EINE Normalisierung
//  (`LinkLogic.normalize`, Pendant zu W1 normalize()). Offline-Hinweistexte kommen
//  NICHT von hier, sondern aus OfflineGating/OfflineError (Wiederverwendung).
//

import Foundation

// MARK: - Ergebnistypen

/// Waehlbarkeit einer Zielzeile im Verlinken-Dialog.
enum LinkTargetAvailability: Equatable {
    case available
    case current          // "(aktuelle Stelle)"
    case alreadyPlaced    // "(bereits vorhanden)"

    var label: String? {
        switch self {
        case .available: return nil
        case .current: return "aktuelle Stelle"
        case .alreadyPlaced: return "bereits vorhanden"
        }
    }
}

/// Eine Zielzeile ("Meine ToDos" bzw. ein nicht archiviertes Meeting).
struct LinkTargetOption: Equatable {
    let target: LinkTarget
    let title: String
    let color: String?
    let availability: LinkTargetAvailability
    var isSelectable: Bool { availability == .available }
}

/// Navigationsziel eines "Auch in"-Chips (K7: archiviert -> Archivansicht des Meetings).
struct LinkNavTarget: Equatable {
    let refType: LinkRefType
    let refId: String
    let location: LinkLocation
    let meetingId: String?
    let archived: Bool
    /// archiviert UND Meeting bekannt -> Klick oeffnet die Archivansicht (K7).
    let openArchive: Bool
    /// Meine-ToDos-Eintrag gdw. refId vorhanden, Meeting-Eintrag gdw. meetingId vorhanden.
    let clickable: Bool
}

/// Ein "Auch in"-Chip.
struct LinkAlsoInEntry: Equatable {
    let label: String
    /// "" (offen), "erledigt", "Archiv" oder "erledigt · Archiv".
    let statusText: String
    let archived: Bool
    let done: Bool
    let color: String?
    let nav: LinkNavTarget

    /// VoiceOver-Label (identisch zu W1 ariaLabel), z.B. "Auch in Meeting B, erledigt. Öffnen".
    var accessibilityLabel: String {
        "Auch in \(label)" + (statusText.isEmpty ? "" : ", \(statusText)") + (nav.clickable ? ". Öffnen" : "")
    }
}

struct LinkDeleteFacts: Equatable {
    let count: Int
    let archivedCount: Int
}

/// Ergebnis von `LinkLogic.normalize` (Pendant zu W1 normalize()).
struct LinkNormalized: Equatable {
    /// linked == true UND >= 2 gueltige Ablagen UND eine aktuelle Ablage.
    let linked: Bool
    /// `linkInfo.id`, nur wenn `linked` und nicht leer.
    let id: String?
    let allDone: Bool
    /// Gueltige Ablagen (mit refId), in Server-Reihenfolge.
    let placements: [LinkPlacement]
    /// Gewaehlte aktuelle Ablage = ERSTE mit isCurrent (auch bei nicht verknuepftem Item gesetzt).
    let current: LinkPlacement?
    /// Alle gueltigen Ablagen ausser der gewaehlten `current` (leer, wenn nicht `linked`).
    let others: [LinkPlacement]
}

// MARK: - Logik

enum LinkLogic {

    static let todosLabel = "Meine ToDos"
    /// Ab mehr als dieser Zahl an Chips zeigt die UI "+N weitere" (UX S2: erste 3 + Rest).
    static let alsoInVisibleLimit = 3

    // MARK: Normalisierung

    /// Einzige Interpretation von `LinkInfo`; wirft nie. Ungueltiges/fehlendes linkInfo ->
    /// wie eigenstaendiges Item (linked == false, others leer).
    static func normalize(_ linkInfo: LinkInfo?) -> LinkNormalized {
        guard let info = linkInfo else {
            return LinkNormalized(linked: false, id: nil, allDone: false, placements: [], current: nil, others: [])
        }
        let valid = info.placements.filter { !$0.refId.isEmpty }
        let currentIndex = valid.firstIndex(where: { $0.isCurrent })
        let linked = info.linked && valid.count >= 2 && currentIndex != nil
        var others: [LinkPlacement] = []
        if linked, let ci = currentIndex {
            others = valid.enumerated().filter { $0.offset != ci }.map { $0.element }
        }
        let id: String? = (linked && info.id?.isEmpty == false) ? info.id : nil
        return LinkNormalized(linked: linked, id: id, allDone: info.allDone, placements: valid,
                              current: currentIndex.map { valid[$0] }, others: others)
    }

    /// Vertragsreihenfolge der Ablagen (Schnittstelle 1): `isCurrent` zuerst, dann "Meine ToDos", dann
    /// nicht archivierte Meetings, archivierte zuletzt; innerhalb einer Gruppe bleibt die uebergebene
    /// (Server-)Reihenfolge erhalten (stabil).
    nonisolated static func sortedPlacements(_ placements: [LinkPlacement]) -> [LinkPlacement] {
        func rank(_ p: LinkPlacement) -> Int {
            if p.isCurrent { return 0 }
            if p.location == .todos { return 1 }
            return p.archived ? 3 : 2
        }
        return placements.enumerated()
            .sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }
            .map { $0.element }
    }

    // MARK: Zielauswahl

    /// Alle Zielzeilen in Anzeige-Reihenfolge: "Meine ToDos" zuerst, dann nicht archivierte
    /// Meetings in uebergebener Reihenfolge. Belegte/aktuelle Orte sind gekennzeichnet
    /// (nicht ausgeblendet).
    static func targetOptions(linkInfo: LinkInfo?, meetings: [Meeting]) -> [LinkTargetOption] {
        let n = normalize(linkInfo)
        var meetingState: [String: LinkTargetAvailability] = [:]
        var todosState: LinkTargetAvailability = .available
        for p in n.placements {
            let state: LinkTargetAvailability = (p == n.current) ? .current : .alreadyPlaced
            if p.location == .todos {
                if todosState != .current { todosState = state }
            } else if let mid = p.meetingId {
                // aktuelle Stelle hat Vorrang vor "bereits vorhanden"
                if meetingState[mid] != .current { meetingState[mid] = state }
            }
        }
        var rows: [LinkTargetOption] = [
            LinkTargetOption(target: .todos, title: todosLabel, color: nil, availability: todosState)
        ]
        for m in meetings where !m.isArchived {
            rows.append(LinkTargetOption(target: .meeting(m.id), title: m.title.isEmpty ? "Meeting" : m.title,
                                         color: m.color, availability: meetingState[m.id] ?? .available))
        }
        return rows
    }

    /// Nur die waehlbaren Ziele, Reihenfolge wie W1: Meetings, dann "Meine ToDos".
    /// Leer => `allPlacesTakenText`.
    static func availableTargets(linkInfo: LinkInfo?, meetings: [Meeting]) -> [LinkTargetOption] {
        let sel = targetOptions(linkInfo: linkInfo, meetings: meetings).filter { $0.isSelectable }
        return sel.filter { $0.target != .todos } + sel.filter { $0.target == .todos }
    }

    // MARK: Scope-Abfragen (K4)

    /// Erledigen: Abfrage gdw. mindestens eine ANDERE nicht archivierte Ablage offen ist.
    static func needsDoneScopePrompt(_ linkInfo: LinkInfo?) -> Bool {
        let n = normalize(linkInfo)
        guard n.linked else { return false }
        return n.others.contains { !$0.archived && !$0.done }
    }

    /// Oeffnen: Abfrage gdw. aktuelle Ablage erledigt UND mindestens eine ANDERE nicht
    /// archivierte Ablage erledigt ist.
    static func needsReopenScopePrompt(_ linkInfo: LinkInfo?) -> Bool {
        let n = normalize(linkInfo)
        guard n.linked, n.current?.done == true else { return false }
        return n.others.contains { !$0.archived && $0.done }
    }

    /// Loeschen: "Nur hier / Ueberall" gdw. verknuepft (auch bei nur archivierten Geschwistern).
    static func needsDeleteScopePrompt(_ linkInfo: LinkInfo?) -> Bool {
        normalize(linkInfo).linked
    }

    /// Verknuepfung loesen: gdw. verknuepft und aktuelle Ablage nicht archiviert.
    static func canUnlink(_ linkInfo: LinkInfo?) -> Bool {
        let n = normalize(linkInfo)
        guard n.linked, let cur = n.current else { return false }
        return !cur.archived
    }

    // MARK: Darstellung

    private static func statusText(of p: LinkPlacement) -> String {
        var parts: [String] = []
        if p.done { parts.append("erledigt") }
        if p.archived { parts.append("Archiv") }
        return parts.joined(separator: " · ")
    }

    /// "Auch in"-Chips: alle ANDEREN Ablagen; leer, wenn nicht verknuepft (Kopie/eigenstaendig).
    static func alsoInEntries(_ linkInfo: LinkInfo?) -> [LinkAlsoInEntry] {
        let n = normalize(linkInfo)
        guard n.linked else { return [] }
        return n.others.map { p in
            let isTodos = p.location == .todos
            let openArchive = p.archived && p.meetingId != nil
            let nav = LinkNavTarget(refType: p.refType, refId: p.refId, location: p.location,
                                    meetingId: p.meetingId, archived: p.archived, openArchive: openArchive,
                                    clickable: isTodos ? !p.refId.isEmpty : p.meetingId != nil)
            return LinkAlsoInEntry(label: placementLabel(p), statusText: statusText(of: p), archived: p.archived,
                                   done: p.done, color: isTodos ? nil : p.meetingColor, nav: nav)
        }
    }

    /// Anzahl der gueltigen Ablageorte und davon archivierte (Loeschen-Dialog); eigenstaendig: 1/0.
    static func deleteDialogFacts(_ linkInfo: LinkInfo?) -> LinkDeleteFacts {
        let n = normalize(linkInfo)
        guard n.linked else { return LinkDeleteFacts(count: 1, archivedCount: 0) }
        return LinkDeleteFacts(count: n.placements.count, archivedCount: n.placements.filter { $0.archived }.count)
    }

    /// Anzahl der NICHT archivierten Stellen eines verknuepften Items (Kontextzeile "Gilt fuer:
    /// ueberall (N Stellen)" - wie Web zaehlt "ueberall" nur aktive Stellen); 0 wenn nicht verknuepft.
    static func activePlacementCount(_ linkInfo: LinkInfo?) -> Int {
        let n = normalize(linkInfo)
        guard n.linked else { return 0 }
        return n.placements.filter { !$0.archived }.count
    }

    /// K6: Badge "Nur hier erledigt" gdw. verknuepft, aktuelle Ablage erledigt und Item nicht insgesamt erledigt.
    static func onlyHereDone(_ linkInfo: LinkInfo?) -> Bool {
        let n = normalize(linkInfo)
        return n.linked && n.current?.done == true && !n.allDone
    }

    /// Dedupe-Schluessel fuer Benachrichtigungen: normalisierte `linkInfo.id` (nur bei verknuepftem
    /// Item) sonst "refType:refId".
    static func notificationKey(linkInfo: LinkInfo?, refType: LinkRefType, refId: String) -> String {
        if let id = normalize(linkInfo).id { return id }
        return "\(refType.rawValue):\(refId)"
    }

    static func placementLabel(_ p: LinkPlacement) -> String {
        if p.location == .todos { return todosLabel }
        if let t = p.meetingTitle, !t.isEmpty { return t }
        return "Meeting"
    }

    /// "Meeting A, Meeting B, Meine ToDos" (alle gueltigen Ablagen, Server-Reihenfolge).
    static func placementNames(_ linkInfo: LinkInfo?) -> String {
        normalize(linkInfo).placements.map { placementLabel($0) }.joined(separator: ", ")
    }

    // MARK: Fehlertexte (K1)

    static func generalErrorText(_ action: LinkAction) -> String {
        switch action {
        case .link: return "Verlinken war nicht möglich. Bitte versuchen Sie es erneut."
        case .complete: return "Erledigen war nicht möglich. Bitte versuchen Sie es erneut."
        case .reopen: return "Wieder öffnen war nicht möglich. Bitte versuchen Sie es erneut."
        case .delete: return "Löschen war nicht möglich. Es wurde nichts verändert."
        case .unlink: return "Die Verknüpfung konnte nicht gelöst werden. Es wurde nichts verändert."
        }
    }

    static let allPlacesTakenText = "Bereits an allen Stellen vorhanden."

    static func errorText(code: LinkErrorCode, action: LinkAction, targetName: String? = nil) -> String {
        switch code {
        case .targetNotFound:
            if let n = targetName, !n.isEmpty {
                return "Das Ziel „\(n)“ ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting."
            }
            return "Das Ziel ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting."
        case .alreadyPlaced: return "Dieses Item ist dort bereits vorhanden."
        case .sameLocation: return "Das Element liegt bereits hier."
        case .notFound: return "Dieses Item existiert nicht mehr. Die Ansicht wird aktualisiert."
        case .privateConfirmRequired:
            return "Dieses Element ist privat. Bitte bestätigen, dass es im Meeting sichtbar sein soll."
        case .notLinked: return "Dieses Element ist nicht verknüpft. Die Ansicht wird aktualisiert."
        case .archivedReadonly: return "Im Archiv kann nichts verändert werden."
        case .rateLimited: return "Zu viele Aktionen in kurzer Zeit. Bitte warten Sie einen Moment."
        case .invalidScope, .invalidInput, .invalidClientToken, .unknown: return generalErrorText(action)
        }
    }

    // MARK: Dialogtexte (UX S4-S7, K2, K5)

    static let doneChoiceTitle = "Wo erledigen?"
    static let reopenChoiceTitle = "Wo wieder öffnen?"
    static let unlinkConfirmTitle = "Verknüpfung lösen?"

    /// "Thema verlinken" / "ToDo verlinken".
    static func linkDialogTitle(_ refType: LinkRefType) -> String {
        refType == .topic ? "Thema verlinken" : "ToDo verlinken"
    }

    static func doneChoiceMessage(title: String, linkInfo: LinkInfo?) -> String {
        let n = normalize(linkInfo)
        let here = n.current.map { placementLabel($0) } ?? ""
        return "„\(title)“ ist an \(n.placements.count) Stellen vorhanden (\(placementNames(linkInfo))). Soll es überall oder nur hier („\(here)“) erledigt werden?"
    }

    /// Zaehlt nur NICHT archivierte erledigte Stellen (UX Story 7).
    static func reopenChoiceMessage(title: String, linkInfo: LinkInfo?) -> String {
        let done = normalize(linkInfo).placements.filter { $0.done && !$0.archived }
        return "„\(title)“ ist an \(done.count) Stellen erledigt (\(done.map { placementLabel($0) }.joined(separator: ", ")))."
    }

    static func deleteChoiceTitle(title: String) -> String { "„\(title)“ löschen?" }

    static func deleteChoiceMessage(refType: LinkRefType, linkInfo: LinkInfo?) -> String {
        let word = refType == .topic ? "Thema" : "ToDo"
        let facts = deleteDialogFacts(linkInfo)
        return "Dieses \(word) ist an \(facts.count) Stellen vorhanden: \(placementNames(linkInfo)). Sie können es nur hier entfernen oder überall löschen."
    }

    /// K2: nur Anzahl der Ablageorte + generischer Satz (keine API-Zaehler).
    static func deleteEverywhereConfirmMessage(title: String, linkInfo: LinkInfo?) -> String {
        let n = normalize(linkInfo)
        let facts = deleteDialogFacts(linkInfo)
        var text = "„\(title)“ wird an allen \(facts.count) Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht."
        if facts.archivedCount > 0, let arch = n.placements.first(where: { $0.archived }) {
            text += " Auch die Ansicht im archivierten Meeting „\(placementLabel(arch))“ geht verloren."
        }
        text += " Das kann nicht rückgängig gemacht werden."
        return text
    }

    /// UX S7 + K5.
    static func unlinkConfirmMessage(title: String, linkInfo: LinkInfo?) -> String {
        let n = normalize(linkInfo)
        let here = n.current.map { placementLabel($0) } ?? ""
        let others = n.others.map { placementLabel($0) }.joined(separator: ", ")
        return "„\(title)“ wird in „\(here)“ zu einer eigenen Kopie. Danach wirken Änderungen nicht mehr in den anderen Stellen (\(others)). Zwischenstände und Anhänge bleiben am bisherigen gemeinsamen Item; die neue Kopie startet ohne sie. Die Kopie übernimmt Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner. Die Kopie startet offen, ohne Ergebnis."
    }

    static let scopeButtonDoneHere = "Nur hier erledigen"
    static let scopeButtonDoneEverywhere = "Überall erledigen"
    static let scopeButtonReopenHere = "Nur hier öffnen"
    static let scopeButtonReopenEverywhere = "Überall öffnen"
    static let scopeButtonDeleteHere = "Nur hier entfernen"
    static let scopeButtonDeleteEverywhere = "Überall löschen"
    static let scopeButtonDeleteEverywhereFinal = "Endgültig überall löschen"
    static let scopeButtonUnlink = "Verknüpfung lösen"
    static let cancelButton = "Abbrechen"

    // MARK: Toasts (bindende Textliste ERWEITERUNG, identisch zu Web)

    static func typeWord(_ refType: LinkRefType) -> String { refType == .topic ? "Thema" : "ToDo" }

    static func toastLinked(refType: LinkRefType, target: String) -> String {
        "\(typeWord(refType)) verlinkt: erscheint jetzt auch in „\(target)“."
    }

    static func toastCopied(target: String) -> String { "Kopie in „\(target)“ angelegt." }

    static let toastDoneEverywhere = "Überall erledigt."
    static let toastDoneHereLast = "Erledigt. Damit ist das Item an allen Stellen erledigt."

    static func toastDoneHere(current: String, openNames: String) -> String {
        "In „\(current)“ erledigt. Weiterhin offen in: \(openNames)."
    }

    static func toastDeleteHere(current: String, remainingNames: String) -> String {
        "Aus „\(current)“ entfernt. Weiterhin vorhanden in: \(remainingNames)."
    }

    static func toastDeleteEverywhere(title: String) -> String { "„\(title)“ wurde an allen Stellen gelöscht." }

    static func toastUnlinked(title: String) -> String {
        "Verknüpfung gelöst. „\(title)“ ist hier jetzt eine eigene Kopie."
    }

    /// Toast nach "Erledigen" eines VERKNUEPFTEN Items (`linkInfo` = Zustand VOR der Aktion);
    /// `nil` bei nicht verknuepftem Item. "Offen" = andere nicht archivierte, offene Stellen.
    static func doneToast(scope: LinkScope, linkInfo: LinkInfo?) -> String? {
        let n = normalize(linkInfo)
        guard n.linked, let cur = n.current else { return nil }
        if scope == .everywhere { return toastDoneEverywhere }
        let open = n.others.filter { !$0.archived && !$0.done }
        if open.isEmpty { return toastDoneHereLast }
        return toastDoneHere(current: placementLabel(cur), openNames: open.map { placementLabel($0) }.joined(separator: ", "))
    }

    /// Toast nach Loeschen eines VERKNUEPFTEN Items (Zustand VOR der Aktion); `nil` bei eigenstaendigem Item.
    static func deleteToast(scope: LinkScope, title: String, linkInfo: LinkInfo?) -> String? {
        let n = normalize(linkInfo)
        guard n.linked, let cur = n.current else { return nil }
        if scope == .everywhere { return toastDeleteEverywhere(title: title) }
        return toastDeleteHere(current: placementLabel(cur),
                               remainingNames: n.others.map { placementLabel($0) }.joined(separator: ", "))
    }
}
