//
//  LinkLogic.swift
//  ThreadStack
//
//  Paket I1 (Verlinkungskonzept ToDos/Themen): reine Entscheidungslogik und Texte.
//  Swift-Pendant zu public/links.js (Paket W1) - gleiche Regeln (Architektur "Daten fuer
//  die UI", K4/K6/K7) und gleiche Texte (UX "Fehlermeldungen"/Dialoge, K1/K2/K5).
//  Keine UI, kein Networking, keine Seiteneffekte.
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

// MARK: - Logik

enum LinkLogic {

    static let todosLabel = "Meine ToDos"
    /// Ab dieser Zahl an Chips wird "+N weitere" gezeigt (UX S2).
    static let alsoInVisibleLimit = 3

    // MARK: Status

    /// "Item insgesamt erledigt": aktive (nicht archivierte) Ablagen alle erledigt; gibt es keine
    /// aktive, zaehlen alle Ablagen. Leere Liste -> false.
    static func allDone(placements: [LinkPlacement]) -> Bool {
        guard !placements.isEmpty else { return false }
        let active = placements.filter { !$0.archived }
        let relevant = active.isEmpty ? placements : active
        return relevant.allSatisfy { $0.done }
    }

    // MARK: Zielauswahl

    /// Alle Zielzeilen in Anzeige-Reihenfolge: "Meine ToDos" zuerst, dann nicht archivierte
    /// Meetings in uebergebener Reihenfolge. Belegte/aktuelle Orte sind gekennzeichnet
    /// (nicht ausgeblendet). Ohne `linkInfo` wird optional `currentMeetingId`/`currentIsTodos`
    /// als aktuelle Stelle behandelt.
    static func targetOptions(linkInfo: LinkInfo?, meetings: [Meeting],
                              currentMeetingId: String? = nil, currentIsTodos: Bool = false) -> [LinkTargetOption] {
        let placements = linkInfo?.placements ?? []
        let currentPl = linkInfo?.current
        var meetingState: [String: LinkTargetAvailability] = [:]
        var todosState: LinkTargetAvailability = .available
        for p in placements {
            if p.location == .todos {
                todosState = p.isCurrent ? .current : .alreadyPlaced
            } else if let mid = p.meetingId {
                let st: LinkTargetAvailability = p.isCurrent ? .current : .alreadyPlaced
                // aktuelle Stelle hat Vorrang vor "bereits vorhanden"
                if meetingState[mid] != .current { meetingState[mid] = st }
            }
        }
        if currentPl == nil {
            if let cm = currentMeetingId { meetingState[cm] = .current }
            if currentIsTodos { todosState = .current }
        }
        var rows: [LinkTargetOption] = [
            LinkTargetOption(target: .todos, title: todosLabel, color: nil, availability: todosState)
        ]
        for m in meetings where !m.isArchived {
            rows.append(LinkTargetOption(target: .meeting(m.id), title: m.title, color: m.color,
                                         availability: meetingState[m.id] ?? .available))
        }
        return rows
    }

    /// Nur die waehlbaren Ziele. Leer => "Bereits an allen Stellen vorhanden."
    static func availableTargets(linkInfo: LinkInfo?, meetings: [Meeting],
                                 currentMeetingId: String? = nil, currentIsTodos: Bool = false) -> [LinkTargetOption] {
        let sel = targetOptions(linkInfo: linkInfo, meetings: meetings,
                                currentMeetingId: currentMeetingId, currentIsTodos: currentIsTodos).filter { $0.isSelectable }
        // Reihenfolge wie W1: Meetings, dann "Meine ToDos".
        return sel.filter { $0.target != .todos } + sel.filter { $0.target == .todos }
    }

    // MARK: Normalisierung (wie W1): "verknuepft" = linked UND >= 2 Ablagen UND aktuelle Ablage vorhanden

    /// Liefert (aktuelle Ablage, andere Ablagen) nur fuer ein gueltig verknuepftes Item,
    /// sonst nil (= wie eigenstaendig behandeln). Wirft nie.
    static func linkedParts(_ linkInfo: LinkInfo?) -> (current: LinkPlacement, others: [LinkPlacement])? {
        guard let info = linkInfo, info.linked else { return nil }
        let valid = validPlacements(info)
        guard valid.count >= 2, let cur = valid.first(where: { $0.isCurrent }) else { return nil }
        return (cur, valid.filter { $0.isCurrent == false })
    }

    /// Ablagen ohne refId werden verworfen (ungueltige `location` scheitert schon beim Decoding).
    static func validPlacements(_ info: LinkInfo) -> [LinkPlacement] {
        info.placements.filter { !$0.refId.isEmpty }
    }

    // MARK: Scope-Abfragen (K4)

    /// Erledigen: Abfrage gdw. mindestens eine ANDERE nicht archivierte Ablage offen ist.
    static func needsDoneScopePrompt(_ linkInfo: LinkInfo?) -> Bool {
        guard let parts = linkedParts(linkInfo) else { return false }
        return parts.others.contains { !$0.archived && !$0.done }
    }

    /// Oeffnen: Abfrage gdw. aktuelle Ablage erledigt UND mindestens eine ANDERE nicht
    /// archivierte Ablage erledigt ist.
    static func needsReopenScopePrompt(_ linkInfo: LinkInfo?) -> Bool {
        guard let parts = linkedParts(linkInfo), parts.current.done else { return false }
        return parts.others.contains { !$0.archived && $0.done }
    }

    /// Loeschen: "Nur hier / Ueberall" gdw. verknuepft (auch bei nur archivierten Geschwistern).
    static func needsDeleteScopePrompt(_ linkInfo: LinkInfo?) -> Bool {
        linkedParts(linkInfo) != nil
    }

    /// Verknuepfung loesen: gdw. verknuepft und aktuelle Ablage nicht archiviert.
    static func canUnlink(_ linkInfo: LinkInfo?) -> Bool {
        guard let parts = linkedParts(linkInfo) else { return false }
        return !parts.current.archived
    }

    // MARK: Darstellung

    /// "Auch in"-Chips: alle ANDEREN Ablagen; leer, wenn nicht verknuepft (Kopie/eigenstaendig).
    static func alsoInEntries(_ linkInfo: LinkInfo?) -> [LinkAlsoInEntry] {
        guard let parts = linkedParts(linkInfo) else { return [] }
        return parts.others.map { p in
            var parts: [String] = []
            if p.done { parts.append("erledigt") }
            if p.archived { parts.append("Archiv") }
            return LinkAlsoInEntry(
                label: placementLabel(p),
                statusText: parts.joined(separator: " · "),
                archived: p.archived,
                done: p.done,
                color: p.location == .meeting ? p.meetingColor : nil,
                nav: {
                    let mid = (p.meetingId?.isEmpty == false) ? p.meetingId : nil
                    let openArchive = p.archived && mid != nil
                    let clickable = p.location == .todos ? !p.refId.isEmpty : (p.archived ? openArchive : mid != nil)
                    return LinkNavTarget(refType: p.refType, refId: p.refId, location: p.location,
                                         meetingId: mid, archived: p.archived,
                                         openArchive: openArchive, clickable: clickable)
                }())
        }
    }

    /// Anzahl der Ablageorte und davon archivierte (Loeschen-Dialog).
    static func deleteDialogFacts(_ linkInfo: LinkInfo?) -> LinkDeleteFacts {
        guard let info = linkInfo, linkedParts(linkInfo) != nil else { return LinkDeleteFacts(count: 1, archivedCount: 0) }
        let valid = validPlacements(info)
        return LinkDeleteFacts(count: valid.count, archivedCount: valid.filter { $0.archived }.count)
    }

    /// K6: Badge "Nur hier erledigt" gdw. aktuelle Ablage erledigt und Item nicht insgesamt erledigt.
    static func onlyHereDone(_ linkInfo: LinkInfo?) -> Bool {
        guard let info = linkInfo, let parts = linkedParts(linkInfo) else { return false }
        return parts.current.done && !info.allDone
    }

    /// Dedupe-Schluessel fuer Benachrichtigungen: `linkInfo.id ?? "refType:refId"`.
    static func notificationKey(linkInfo: LinkInfo?, refType: LinkRefType, refId: String) -> String {
        if let info = linkInfo, linkedParts(info) != nil, let id = info.id, !id.isEmpty { return id }
        return "\(refType.rawValue):\(refId)"
    }

    static func placementLabel(_ p: LinkPlacement) -> String {
        if p.location == .todos { return todosLabel }
        if let t = p.meetingTitle, !t.isEmpty { return t }
        return "Meeting"
    }

    /// "Meeting A, Meeting B, Meine ToDos" (alle Ablagen, Server-Reihenfolge).
    static func placementNames(_ linkInfo: LinkInfo?) -> String {
        (linkInfo?.placements ?? []).map(placementLabel).joined(separator: ", ")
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

    static let offlineGateText = "Offline nicht möglich. Verlinken, Erledigen und Löschen brauchen eine Verbindung."
    static let notSyncedText = "Noch nicht synchronisiert. Verlinken ist möglich, sobald das Item hochgeladen wurde."
    static let allPlacesTakenText = "Bereits an allen Stellen vorhanden."
    static let offlineText = "Keine Verbindung. Bitte versuchen Sie es erneut, sobald Sie online sind."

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

    /// "Thema verlinken" / "ToDo verlinken".
    static func linkDialogTitle(_ refType: LinkRefType) -> String {
        refType == .topic ? "Thema verlinken" : "ToDo verlinken"
    }

    static func doneChoiceTitle() -> String { "Wo erledigen?" }
    static func doneChoiceMessage(title: String, linkInfo: LinkInfo?) -> String {
        let n = linkInfo?.placements.count ?? 1
        let here = linkInfo?.current.map(placementLabel) ?? ""
        return "„\(title)“ ist an \(n) Stellen vorhanden (\(placementNames(linkInfo))). Soll es überall oder nur hier („\(here)“) erledigt werden?"
    }

    static func reopenChoiceTitle() -> String { "Wo wieder öffnen?" }
    static func reopenChoiceMessage(title: String, linkInfo: LinkInfo?) -> String {
        let done = (linkInfo?.placements ?? []).filter { $0.done }
        let n = done.count
        return "„\(title)“ ist an \(n) Stellen erledigt (\(done.map(placementLabel).joined(separator: ", ")))."
    }

    static func deleteChoiceTitle(title: String) -> String { "„\(title)“ löschen?" }
    static func deleteChoiceMessage(refType: LinkRefType, linkInfo: LinkInfo?) -> String {
        let word = refType == .topic ? "Thema" : "ToDo"
        let facts = deleteDialogFacts(linkInfo)
        return "Dieses \(word) ist an \(facts.count) Stellen vorhanden: \(placementNames(linkInfo)). Sie können es nur hier entfernen oder überall löschen."
    }

    /// K2: nur Anzahl der Ablageorte + generischer Satz (keine API-Zaehler).
    static func deleteEverywhereConfirmMessage(title: String, linkInfo: LinkInfo?) -> String {
        let facts = deleteDialogFacts(linkInfo)
        var text = "„\(title)“ wird an allen \(facts.count) Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht."
        if facts.archivedCount > 0, let arch = (linkInfo?.placements ?? []).first(where: { $0.archived }) {
            text += " Auch die Ansicht im archivierten Meeting „\(placementLabel(arch))“ geht verloren."
        }
        text += " Das kann nicht rückgängig gemacht werden."
        return text
    }

    static func unlinkConfirmTitle() -> String { "Verknüpfung lösen?" }
    /// K5: ergaenzt "Die Kopie startet offen, ohne Ergebnis."
    static func unlinkConfirmMessage(title: String, linkInfo: LinkInfo?) -> String {
        let here = linkInfo?.current.map(placementLabel) ?? ""
        let others = (linkInfo?.others ?? []).map(placementLabel).joined(separator: ", ")
        return "„\(title)“ wird in „\(here)“ zu einer eigenen Kopie. Danach wirken Änderungen nicht mehr in den anderen Stellen (\(others)). Zwischenstände und Anhänge bleiben am bisherigen gemeinsamen Item. Die Kopie übernimmt Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner und startet offen, ohne Ergebnis."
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
}
