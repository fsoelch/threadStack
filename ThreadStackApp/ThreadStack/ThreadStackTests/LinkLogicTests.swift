//
//  LinkLogicTests.swift
//  ThreadStackTests
//
//  Paket I1 (Verlinkungskonzept): Entscheidungslogik (K4/K6/K7) und Texte (K1/K2/K5).
//

import Testing
import Foundation
@testable import ThreadStack

private func pl(_ ref: String, _ loc: LinkLocation = .meeting, meeting: String? = nil, title: String? = nil,
                done: Bool = false, archived: Bool = false, current: Bool = false) -> LinkPlacement {
    LinkPlacement(refType: loc == .todos ? .todo : .topic, refId: ref, location: loc,
                  meetingId: meeting, meetingTitle: title, meetingColor: meeting == nil ? nil : "#abcdef",
                  archived: archived, done: done, isCurrent: current)
}

/// allDone wird explizit gesetzt (Serverwert); Default: alle aktiven Ablagen erledigt (nur Testkomfort).
private func info(_ ps: [LinkPlacement], id: String? = "it1", allDone: Bool? = nil) -> LinkInfo {
    let active = ps.filter { !$0.archived }
    let derived = !ps.isEmpty && (active.isEmpty ? ps : active).allSatisfy { $0.done }
    return LinkInfo(id: id, linked: ps.count >= 2, allDone: allDone ?? derived, placements: ps)
}

private func meeting(_ id: String, _ title: String, archived: Bool = false) -> Meeting {
    OfflineTestSupport.meeting(id, title: title, archived: archived ? true : nil)
}

@MainActor
struct TargetTests {
    let meetings = [meeting("m1", "Alpha"), meeting("m2", "Beta"), meeting("m3", "Gamma"), meeting("m4", "Alt", archived: true)]

    @Test func excludesCurrentPlacedAndArchived() {
        let i = info([pl("t", meeting: "m1", title: "Alpha", current: true), pl("u", meeting: "m2", title: "Beta")])
        let t = LinkLogic.availableTargets(linkInfo: i, meetings: meetings)
        #expect(t.map(\.target) == [.meeting("m3"), .todos])
    }

    @Test func todosExcludedWhenPlacementExists() {
        let i = info([pl("t", meeting: "m1", current: true), pl("d", .todos)])
        let t = LinkLogic.availableTargets(linkInfo: i, meetings: meetings)
        #expect(!t.contains { $0.target == .todos })
        #expect(t.map(\.target) == [.meeting("m2"), .meeting("m3")])
    }

    @Test func currentTodosIsNotSelectable() {
        let i = info([pl("d", .todos, current: true)])
        let rows = LinkLogic.targetOptions(linkInfo: i, meetings: meetings)
        #expect(rows[0].availability == .current)
        #expect(rows[0].availability.label == "aktuelle Stelle")
        #expect(rows.count == 4)  // todos + 3 aktive Meetings
    }

    @Test func rowsKeepDisabledWithReason() {
        let i = info([pl("t", meeting: "m1", current: true), pl("u", meeting: "m2")])
        let rows = LinkLogic.targetOptions(linkInfo: i, meetings: meetings)
        #expect(rows.first { $0.target == .meeting("m1") }?.availability == .current)
        #expect(rows.first { $0.target == .meeting("m2") }?.availability == .alreadyPlaced)
        #expect(rows.first { $0.target == .meeting("m2") }?.availability.label == "bereits vorhanden")
    }

    @Test func emptyWhenEverythingTaken() {
        let ms = [meeting("m1", "Alpha")]
        let i = info([pl("t", meeting: "m1", current: true), pl("d", .todos)])
        #expect(LinkLogic.availableTargets(linkInfo: i, meetings: ms).isEmpty)
    }

    @Test func withoutLinkInfoAllActiveMeetingsAndTodos() {
        let t = LinkLogic.availableTargets(linkInfo: nil, meetings: meetings)
        #expect(t.map(\.target) == [.meeting("m1"), .meeting("m2"), .meeting("m3"), .todos])
    }

    @Test func emptyTitleFallsBackToMeeting() {
        let rows = LinkLogic.targetOptions(linkInfo: nil, meetings: [meeting("m1", "")])
        #expect(rows[1].title == "Meeting")
    }
}

@MainActor
struct ScopePromptTests {
    @Test func doneNilOrStandalone() {
        #expect(!LinkLogic.needsDoneScopePrompt(nil))
        #expect(!LinkLogic.needsDoneScopePrompt(info([pl("a", current: true)])))
    }
    @Test func doneAsksIfOtherActiveOpen() {
        #expect(LinkLogic.needsDoneScopePrompt(info([pl("a", meeting: "m1", current: true), pl("b", .todos)])))
    }
    @Test func doneNoPromptIfOthersDoneOrArchived() {
        #expect(!LinkLogic.needsDoneScopePrompt(info([pl("a", meeting: "m1", current: true), pl("b", .todos, done: true)])))
        #expect(!LinkLogic.needsDoneScopePrompt(info([pl("a", meeting: "m1", current: true), pl("b", meeting: "m2", archived: true)])))
    }
    @Test func reopenNeedsCurrentDoneAndOtherActiveDone() {
        #expect(LinkLogic.needsReopenScopePrompt(info([pl("a", meeting: "m1", done: true, current: true), pl("b", .todos, done: true)])))
    }
    @Test func reopenNoPromptWhenOnlyHereDone() {
        #expect(!LinkLogic.needsReopenScopePrompt(info([pl("a", meeting: "m1", done: true, current: true), pl("b", .todos)])))
    }
    @Test func reopenNoPromptWhenCurrentOpenOrOnlyArchivedDone() {
        #expect(!LinkLogic.needsReopenScopePrompt(info([pl("a", meeting: "m1", current: true), pl("b", .todos, done: true)])))
        #expect(!LinkLogic.needsReopenScopePrompt(info([pl("a", meeting: "m1", done: true, current: true), pl("b", meeting: "m2", done: true, archived: true)])))
        #expect(!LinkLogic.needsReopenScopePrompt(nil))
    }
    @Test func deletePromptIffLinked() {
        #expect(!LinkLogic.needsDeleteScopePrompt(nil))
        #expect(!LinkLogic.needsDeleteScopePrompt(info([pl("a", current: true)])))
        #expect(LinkLogic.needsDeleteScopePrompt(info([pl("a", meeting: "m1", current: true), pl("b", meeting: "m2", archived: true)])))
    }
    @Test func canUnlink() {
        #expect(LinkLogic.canUnlink(info([pl("a", meeting: "m1", current: true), pl("b", .todos)])))
        #expect(!LinkLogic.canUnlink(info([pl("a", current: true)])))
        #expect(!LinkLogic.canUnlink(info([pl("a", meeting: "m1", archived: true, current: true), pl("b", .todos)])))
        #expect(!LinkLogic.canUnlink(nil))
        #expect(!LinkLogic.canUnlink(info([pl("a", meeting: "m1"), pl("b", .todos)])))  // keine aktuelle Ablage
    }
}

@MainActor
struct PresentationTests {
    @Test func alsoInEntriesBasics() {
        let i = info([pl("a", meeting: "m1", title: "Alpha", current: true),
                      pl("b", .todos, done: true),
                      pl("c", meeting: "m3", title: "Gamma", archived: true),
                      pl("d", meeting: "m4", title: "Delta", done: true, archived: true)])
        let e = LinkLogic.alsoInEntries(i)
        #expect(e.map(\.label) == ["Meine ToDos", "Gamma", "Delta"])
        #expect(e.map(\.statusText) == ["erledigt", "Archiv", "erledigt · Archiv"])
        #expect(e[2].archived)
        #expect(e[0].nav.location == .todos)
        #expect(e[1].nav.meetingId == "m3")
        #expect(e[1].nav.archived)
        #expect(e[1].nav.openArchive)   // K7: Navigation in Archivansicht
        #expect(e[0].nav.clickable)
        #expect(e[0].color == nil)
        #expect(e[1].color == "#abcdef")
    }
    @Test func alsoInEmptyWhenNotLinked() {
        #expect(LinkLogic.alsoInEntries(nil).isEmpty)
        #expect(LinkLogic.alsoInEntries(info([pl("a", current: true)])).isEmpty)
    }
    @Test func openEntryHasNoStatusAndAccessibility() {
        let e = LinkLogic.alsoInEntries(info([pl("a", meeting: "m1", current: true), pl("b", meeting: "m2", title: "Beta")]))
        #expect(e[0].statusText == "")
        #expect(e[0].accessibilityLabel == "Auch in Beta. Öffnen")
    }
    @Test func accessibilityLabelWithStatus() {
        let e = LinkLogic.alsoInEntries(info([pl("a", current: true), pl("b", meeting: "m2", title: "Beta", done: true, archived: true)]))
        #expect(e[0].accessibilityLabel == "Auch in Beta, erledigt · Archiv. Öffnen")
    }
    @Test func missingMeetingTitleFallsBack() {
        let e = LinkLogic.alsoInEntries(info([pl("a", current: true), pl("b", meeting: "m2")]))
        #expect(e[0].label == "Meeting")
    }
    @Test func twoCurrentPlacementsFirstWins() {
        let i = info([pl("a", meeting: "m1", title: "A", current: true), pl("b", .todos, current: true), pl("c", meeting: "m3", title: "C")])
        let n = LinkLogic.normalize(i)
        #expect(n.linked)
        #expect(n.current?.refId == "a")
        #expect(n.others.map(\.refId) == ["b", "c"])
        #expect(LinkLogic.alsoInEntries(i).count == 2)
    }
    @Test func normalizeNilAndUnlinked() {
        let n = LinkLogic.normalize(nil)
        #expect(!n.linked && n.current == nil && n.others.isEmpty && n.placements.isEmpty && n.id == nil)
        let u = LinkLogic.normalize(info([pl("a", current: true)]))
        #expect(!u.linked && u.current?.refId == "a" && u.others.isEmpty && u.id == nil)
    }
    @Test func invalidLinkInfoTreatedAsStandalone() {
        // linked=true, aber keine aktuelle Ablage -> eigenstaendig, nie werfen
        let noCurrent = LinkInfo(id: "x", linked: true, allDone: false, placements: [pl("a", meeting: "m1"), pl("b", .todos)])
        #expect(!LinkLogic.canUnlink(noCurrent))
        #expect(!LinkLogic.needsDeleteScopePrompt(noCurrent))
        #expect(!LinkLogic.needsDoneScopePrompt(noCurrent))
        #expect(LinkLogic.alsoInEntries(noCurrent).isEmpty)
        #expect(LinkLogic.deleteDialogFacts(noCurrent) == LinkDeleteFacts(count: 1, archivedCount: 0))
        // linked=true, aber nur eine Ablage
        let one = LinkInfo(id: "x", linked: true, allDone: false, placements: [pl("a", current: true)])
        #expect(!LinkLogic.needsDeleteScopePrompt(one))
        // notificationKey nur bei linked
        let unl = LinkInfo(id: "x", linked: false, allDone: false, placements: [pl("a", current: true)])
        #expect(LinkLogic.notificationKey(linkInfo: unl, refType: .topic, refId: "a") == "topic:a")
    }
    @Test func emptyRefIdPlacementsDoNotCount() {
        let i = LinkInfo(id: "x", linked: true, allDone: false, placements: [pl("a", current: true), pl("", .todos)])
        #expect(!LinkLogic.needsDeleteScopePrompt(i))
        #expect(LinkLogic.deleteDialogFacts(i).count == 1)
        let j = LinkInfo(id: "x", linked: true, allDone: false, placements: [pl("a", current: true), pl("", .todos), pl("b", meeting: "m")])
        #expect(LinkLogic.deleteDialogFacts(j).count == 2)
        // notificationKey: linked=true ohne gueltige Ablagen -> Fallback
        let k = LinkInfo(id: "X", linked: true, allDone: false, placements: [])
        #expect(LinkLogic.notificationKey(linkInfo: k, refType: .topic, refId: "t") == "topic:t")
    }
    @Test func nonClickableEntry() {
        let e = LinkLogic.alsoInEntries(info([pl("a", current: true), pl("b", meeting: nil)]))
        #expect(!e[0].nav.clickable)
        #expect(e[0].accessibilityLabel == "Auch in Meeting")
    }
    @Test func deleteFacts() {
        let i = info([pl("a", current: true), pl("b", .todos), pl("c", meeting: "m", archived: true)])
        #expect(LinkLogic.deleteDialogFacts(i) == LinkDeleteFacts(count: 3, archivedCount: 1))
        #expect(LinkLogic.deleteDialogFacts(nil) == LinkDeleteFacts(count: 1, archivedCount: 0))
    }
    @Test func onlyHereDoneBadge() {
        #expect(LinkLogic.onlyHereDone(info([pl("a", done: true, current: true), pl("b", .todos)])))
        #expect(!LinkLogic.onlyHereDone(info([pl("a", done: true, current: true), pl("b", .todos, done: true)])))
        #expect(!LinkLogic.onlyHereDone(info([pl("a", current: true), pl("b", .todos, done: true)])))
        #expect(!LinkLogic.onlyHereDone(nil))
    }
    @Test func notificationKey() {
        let linked = info([pl("a", current: true), pl("b", .todos)], id: "it1")
        #expect(LinkLogic.notificationKey(linkInfo: linked, refType: .topic, refId: "a") == "it1")
        #expect(LinkLogic.notificationKey(linkInfo: nil, refType: .todo, refId: "d1") == "todo:d1")
        #expect(LinkLogic.notificationKey(linkInfo: info([pl("a", current: true)], id: nil), refType: .topic, refId: "a") == "topic:a")
        #expect(LinkLogic.notificationKey(linkInfo: info([pl("a", current: true)], id: ""), refType: .topic, refId: "a") == "topic:a")
    }
}

@MainActor
struct TextTests {
    @Test func errorTextsPerCode() {
        func t(_ c: LinkErrorCode, _ a: LinkAction, _ n: String? = nil) -> String {
            LinkLogic.errorText(code: c, action: a, targetName: n)
        }
        #expect(t(.targetNotFound, .link, "Beta") == "Das Ziel „Beta“ ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.")
        #expect(t(.targetNotFound, .link) == "Das Ziel ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.")
        #expect(t(.alreadyPlaced, .link) == "Dieses Item ist dort bereits vorhanden.")
        #expect(t(.sameLocation, .link) == "Das Element liegt bereits hier.")
        #expect(t(.notFound, .delete) == "Dieses Item existiert nicht mehr. Die Ansicht wird aktualisiert.")
        #expect(t(.privateConfirmRequired, .link) == "Dieses Element ist privat. Bitte bestätigen, dass es im Meeting sichtbar sein soll.")
        #expect(t(.notLinked, .unlink) == "Dieses Element ist nicht verknüpft. Die Ansicht wird aktualisiert.")
        #expect(t(.archivedReadonly, .complete) == "Im Archiv kann nichts verändert werden.")
        #expect(t(.rateLimited, .link) == "Zu viele Aktionen in kurzer Zeit. Bitte warten Sie einen Moment.")
    }
    @Test func generalTextsPerAction() {
        #expect(LinkLogic.errorText(code: .invalidInput, action: .link) == "Verlinken war nicht möglich. Bitte versuchen Sie es erneut.")
        #expect(LinkLogic.errorText(code: .invalidScope, action: .complete) == "Erledigen war nicht möglich. Bitte versuchen Sie es erneut.")
        #expect(LinkLogic.errorText(code: .unknown, action: .reopen) == "Wieder öffnen war nicht möglich. Bitte versuchen Sie es erneut.")
        #expect(LinkLogic.errorText(code: .invalidClientToken, action: .delete) == "Löschen war nicht möglich. Es wurde nichts verändert.")
        #expect(LinkLogic.errorText(code: .unknown, action: .unlink) == "Die Verknüpfung konnte nicht gelöst werden. Es wurde nichts verändert.")
    }
    @Test func dialogTexts() {
        let i = info([pl("a", meeting: "m1", title: "Alpha", current: true), pl("b", .todos),
                      pl("c", meeting: "m3", title: "Alt", archived: true)])
        #expect(LinkLogic.linkDialogTitle(.topic) == "Thema verlinken")
        #expect(LinkLogic.linkDialogTitle(.todo) == "ToDo verlinken")
        #expect(LinkLogic.doneChoiceTitle == "Wo erledigen?")
        #expect(LinkLogic.reopenChoiceTitle == "Wo wieder öffnen?")
        #expect(LinkLogic.unlinkConfirmTitle == "Verknüpfung lösen?")
        #expect(LinkLogic.deleteChoiceTitle(title: "T") == "„T“ löschen?")
        #expect(LinkLogic.doneChoiceMessage(title: "T", linkInfo: i) ==
                "„T“ ist an 3 Stellen vorhanden (Alpha, Meine ToDos, Alt). Soll es überall oder nur hier („Alpha“) erledigt werden?")
        #expect(LinkLogic.deleteChoiceMessage(refType: .topic, linkInfo: i) ==
                "Dieses Thema ist an 3 Stellen vorhanden: Alpha, Meine ToDos, Alt. Sie können es nur hier entfernen oder überall löschen.")
        #expect(LinkLogic.deleteChoiceMessage(refType: .todo, linkInfo: i).hasPrefix("Dieses ToDo ist an 3 Stellen"))
        #expect(LinkLogic.deleteEverywhereConfirmMessage(title: "T", linkInfo: i) ==
                "„T“ wird an allen 3 Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht. Auch die Ansicht im archivierten Meeting „Alt“ geht verloren. Das kann nicht rückgängig gemacht werden.")
        let plain = info([pl("a", current: true), pl("b", .todos)])
        #expect(LinkLogic.deleteEverywhereConfirmMessage(title: "T", linkInfo: plain) ==
                "„T“ wird an allen 2 Stellen gelöscht. Zwischenstände, Anhänge, Ansprechpartner-Zuordnungen und KI-Zusammenfassungen werden mitgelöscht. Das kann nicht rückgängig gemacht werden.")
        #expect(LinkLogic.unlinkConfirmMessage(title: "T", linkInfo: i) ==
                "„T“ wird in „Alpha“ zu einer eigenen Kopie. Danach wirken Änderungen nicht mehr in den anderen Stellen (Meine ToDos, Alt). Zwischenstände und Anhänge bleiben am bisherigen gemeinsamen Item; die neue Kopie startet ohne sie. Die Kopie übernimmt Titel, Beschreibung, Topic-Zuweisungen und Ansprechpartner. Die Kopie startet offen, ohne Ergebnis.")
        let ri = info([pl("a", meeting: "m", title: "A", done: true, current: true), pl("b", .todos, done: true),
                       pl("c", meeting: "n", title: "C"), pl("d", meeting: "o", title: "D", done: true, archived: true)])
        #expect(LinkLogic.reopenChoiceMessage(title: "T", linkInfo: ri) == "„T“ ist an 2 Stellen erledigt (A, Meine ToDos).")
    }
    @Test func buttonLabels() {
        #expect(LinkLogic.scopeButtonDoneHere == "Nur hier erledigen")
        #expect(LinkLogic.scopeButtonDoneEverywhere == "Überall erledigen")
        #expect(LinkLogic.scopeButtonReopenHere == "Nur hier öffnen")
        #expect(LinkLogic.scopeButtonReopenEverywhere == "Überall öffnen")
        #expect(LinkLogic.scopeButtonDeleteHere == "Nur hier entfernen")
        #expect(LinkLogic.scopeButtonDeleteEverywhere == "Überall löschen")
        #expect(LinkLogic.scopeButtonDeleteEverywhereFinal == "Endgültig überall löschen")
        #expect(LinkLogic.scopeButtonUnlink == "Verknüpfung lösen")
        #expect(LinkLogic.cancelButton == "Abbrechen")
        #expect(LinkLogic.allPlacesTakenText == "Bereits an allen Stellen vorhanden.")
    }
}
