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

private func info(_ ps: [LinkPlacement], id: String? = "it1") -> LinkInfo {
    LinkInfo(id: id, linked: ps.count >= 2, allDone: LinkLogic.allDone(placements: ps), placements: ps)
}

private func meeting(_ id: String, _ title: String, archived: Bool = false) -> Meeting {
    OfflineTestSupport.meeting(id, title: title, archived: archived ? true : nil)
}

struct AllDoneTests {
    @Test func standalone() {
        #expect(LinkLogic.allDone(placements: [pl("a", done: true, current: true)]))
        #expect(!LinkLogic.allDone(placements: [pl("a", current: true)]))
    }
    @Test func activeAllDoneIgnoresOpenArchived() {
        let ps = [pl("a", meeting: "m1", done: true, current: true), pl("b", meeting: "m2", archived: true)]
        #expect(LinkLogic.allDone(placements: ps))
    }
    @Test func openActiveMeansNotDone() {
        let ps = [pl("a", meeting: "m1", done: true, current: true), pl("b", .todos)]
        #expect(!LinkLogic.allDone(placements: ps))
    }
    @Test func allArchivedRequiresAllDone() {
        #expect(LinkLogic.allDone(placements: [pl("a", meeting: "m1", done: true, archived: true, current: true),
                                               pl("b", meeting: "m2", done: true, archived: true)]))
        #expect(!LinkLogic.allDone(placements: [pl("a", meeting: "m1", done: true, archived: true, current: true),
                                                pl("b", meeting: "m2", archived: true)]))
    }
    @Test func emptyIsFalse() { #expect(!LinkLogic.allDone(placements: [])) }
}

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

    @Test func withoutLinkInfoUsesFallbackCurrent() {
        let t = LinkLogic.availableTargets(linkInfo: nil, meetings: meetings, currentMeetingId: "m2")
        #expect(t.map(\.target) == [.meeting("m1"), .meeting("m3"), .todos])
        let t2 = LinkLogic.availableTargets(linkInfo: nil, meetings: meetings, currentIsTodos: true)
        #expect(!t2.contains { $0.target == .todos })
    }
}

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
    @Test func fixedTexts() {
        #expect(LinkLogic.offlineGateText == "Offline nicht möglich. Verlinken, Erledigen und Löschen brauchen eine Verbindung.")
        #expect(LinkLogic.notSyncedText == "Noch nicht synchronisiert. Verlinken ist möglich, sobald das Item hochgeladen wurde.")
        #expect(LinkLogic.allPlacesTakenText == "Bereits an allen Stellen vorhanden.")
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

struct TextTests {
    @Test func errorTextsPerCode() {
        func t(_ c: LinkErrorCode, _ a: LinkAction, _ n: String? = nil) -> String {
            LinkLogic.errorText(code: c, action: a, targetName: n)
        }
        #expect(t(.targetNotFound, .link, "Beta") == "Das Ziel „Beta“ ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.")
        #expect(t(.targetNotFound, .link) == "Das Ziel ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.")
        #expect(t(.alreadyPlaced, .link) == "Dieses Item ist dort bereits vorhanden.")
        #expect(t(.sameLocation, .link) == "Das Element liegt bereits hier.")
        #expect(t(.notFound, .delete).hasPrefix("Dieses Item existiert nicht mehr."))
        #expect(t(.privateConfirmRequired, .link).contains("privat"))
        #expect(t(.notLinked, .unlink).hasPrefix("Dieses Element ist nicht verknüpft."))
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
        #expect(LinkLogic.doneChoiceMessage(title: "T", linkInfo: i).contains("3 Stellen"))
        #expect(LinkLogic.deleteChoiceMessage(refType: .topic, linkInfo: i).contains("Alpha, Meine ToDos, Alt"))
        let ev = LinkLogic.deleteEverywhereConfirmMessage(title: "T", linkInfo: i)
        #expect(ev.contains("allen 3 Stellen"))
        #expect(ev.contains("archivierten Meeting „Alt“"))
        #expect(LinkLogic.unlinkConfirmMessage(title: "T", linkInfo: i).contains("startet offen, ohne Ergebnis."))
        let ev2 = LinkLogic.deleteEverywhereConfirmMessage(title: "T", linkInfo: info([pl("a", current: true), pl("b", .todos)]))
        #expect(!ev2.contains("archivierten"))
        let ri = info([pl("a", meeting: "m", title: "A", done: true, current: true), pl("b", .todos, done: true), pl("c", meeting: "n", title: "C")])
        #expect(LinkLogic.reopenChoiceMessage(title: "T", linkInfo: ri).contains("2 Stellen erledigt (A, Meine ToDos)"))
    }
}
