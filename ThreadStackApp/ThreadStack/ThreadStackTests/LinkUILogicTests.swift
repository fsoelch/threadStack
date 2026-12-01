//
//  LinkUILogicTests.swift
//  ThreadStackTests
//
//  Paket I3 (Verlinkungskonzept): reine UI-Logik (`LinkUILogic`) - Capability-Gating,
//  Scope-Abfragen, Dialoginhalte, Verlinken-Sheet, "Auch in"-Zeile, Themen-Formular.
//  (Views selbst werden nicht gerendert; Entscheidungen/Texte sind hier abgesichert.)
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

private func info(_ ps: [LinkPlacement], id: String? = "it1", allDone: Bool = false) -> LinkInfo {
    LinkInfo(id: id, linked: ps.count >= 2, allDone: allDone, placements: ps)
}

/// A (aktuell, offen) + B (offen) + Meine ToDos (offen).
private let threeOpen = info([
    pl("t1", meeting: "mA", title: "Meeting A", current: true),
    pl("t2", meeting: "mB", title: "Meeting B"),
    pl("d1", .todos),
])

/// Topic per JSON (verknuepft mit `other`, wenn gesetzt).
private func decodeTopic(id: String, meeting: String, other: String?, otherMeeting: String?,
                         currentArchived: Bool = false) throws -> Topic {
    var link = ""
    if let other, let otherMeeting {
        link = """
        ,"linkInfo":{"id":"it1","linked":true,"allDone":false,"placements":[
          {"refType":"topic","refId":"\(id)","location":"meeting","meetingId":"\(meeting)","archived":\(currentArchived),"isCurrent":true},
          {"refType":"topic","refId":"\(other)","location":"meeting","meetingId":"\(otherMeeting)","isCurrent":false}]}
        """
    }
    let json = """
    {"id":"\(id)","title":"T","description":"","done":false,"result":"","resultDate":"","createdAt":"2026-01-01"\(link)}
    """
    return try JSONDecoder().decode(Topic.self, from: Data(json.utf8))
}

private func request(_ kind: LinkScopeRequest.Kind, _ i: LinkInfo?, title: String = "Budget",
                     refType: LinkRefType = .topic) -> LinkScopeRequest {
    LinkScopeRequest(kind: kind, ref: ItemRef(refType: refType, refId: "r1"),
                     meetingId: refType == .topic ? "mA" : nil, title: title, linkInfo: i)
}

@MainActor
struct LinkCapabilityGatingTests {
    @Test func oldServerIgnoresLinkInfoCompletely() {
        #expect(LinkUILogic.effectiveLinkInfo(threeOpen, supportsLinking: false) == nil)
        #expect(LinkUILogic.effectiveLinkInfo(threeOpen, supportsLinking: true) == threeOpen)
        #expect(!LinkUILogic.completeNeedsScope(threeOpen, supportsLinking: false))
        #expect(!LinkUILogic.deleteNeedsScope(threeOpen, supportsLinking: false))
        #expect(!LinkUILogic.reopenNeedsScope(threeOpen, supportsLinking: false))
        #expect(!LinkUILogic.showsUnlink(threeOpen, supportsLinking: false, isReadOnly: false))
        #expect(!LinkUILogic.showsLinkAction(supportsLinking: false, isReadOnly: false))
    }

    @Test func readOnlyArchiveOffersNoActions() {
        #expect(!LinkUILogic.showsLinkAction(supportsLinking: true, isReadOnly: true))
        #expect(!LinkUILogic.showsUnlink(threeOpen, supportsLinking: true, isReadOnly: true))
        #expect(LinkUILogic.showsLinkAction(supportsLinking: true, isReadOnly: false))
        #expect(LinkUILogic.showsUnlink(threeOpen, supportsLinking: true, isReadOnly: false))
    }

    @Test func standaloneAndNilInfoNeverAsksScope() {
        let single = info([pl("t1", meeting: "mA", current: true)])
        for i in [single, nil] {
            #expect(!LinkUILogic.completeNeedsScope(i, supportsLinking: true))
            #expect(!LinkUILogic.reopenNeedsScope(i, supportsLinking: true))
            #expect(!LinkUILogic.deleteNeedsScope(i, supportsLinking: true))
            #expect(!LinkUILogic.showsUnlink(i, supportsLinking: true, isReadOnly: false))
        }
    }

    @Test func scopeRulesFollowK4() {
        #expect(LinkUILogic.completeNeedsScope(threeOpen, supportsLinking: true))
        #expect(LinkUILogic.deleteNeedsScope(threeOpen, supportsLinking: true))
        // Erledigen: nur archivierte Geschwister offen -> keine Abfrage; Loeschen trotzdem (K4).
        let onlyArchivedOpen = info([pl("t1", meeting: "mA", current: true), pl("t2", meeting: "mX", archived: true)])
        #expect(!LinkUILogic.completeNeedsScope(onlyArchivedOpen, supportsLinking: true))
        #expect(LinkUILogic.deleteNeedsScope(onlyArchivedOpen, supportsLinking: true))
        // Oeffnen: aktuelle erledigt + andere aktive erledigt.
        let bothDone = info([pl("t1", meeting: "mA", done: true, current: true), pl("t2", meeting: "mB", done: true)], allDone: true)
        #expect(LinkUILogic.reopenNeedsScope(bothDone, supportsLinking: true))
        let onlyHereDone = info([pl("t1", meeting: "mA", done: true, current: true), pl("t2", meeting: "mB")])
        #expect(!LinkUILogic.reopenNeedsScope(onlyHereDone, supportsLinking: true))
    }
}

@MainActor
struct LinkDialogContentTests {
    @Test func doneDialogUsesLinkLogicTextsAndNonDestructive() {
        let c = LinkUILogic.dialogContent(for: request(.done, threeOpen))
        #expect(c.title == "Wo erledigen?")
        #expect(c.hereLabel == "Nur hier erledigen")
        #expect(c.everywhereLabel == "Überall erledigen")
        #expect(!c.everywhereIsDestructive)
        #expect(c.message == LinkLogic.doneChoiceMessage(title: "Budget", linkInfo: threeOpen))
        #expect(c.message.contains("Meeting A, Meeting B, Meine ToDos"))
    }

    @Test func reopenDialog() {
        let both = info([pl("t1", meeting: "mA", done: true, current: true), pl("t2", meeting: "mB", done: true)], allDone: true)
        let c = LinkUILogic.dialogContent(for: request(.reopen, both))
        #expect(c.title == "Wo wieder öffnen?")
        #expect(c.hereLabel == "Nur hier öffnen")
        #expect(c.everywhereLabel == "Überall öffnen")
        #expect(!c.everywhereIsDestructive)
    }

    @Test func deleteDialogIsDestructiveAndNamesKind() {
        let c = LinkUILogic.dialogContent(for: request(.delete, threeOpen, refType: .todo))
        #expect(c.title == "„Budget“ löschen?")
        #expect(c.hereLabel == "Nur hier entfernen")
        #expect(c.everywhereLabel == "Überall löschen")
        #expect(c.everywhereIsDestructive)
        #expect(c.message.hasPrefix("Dieses ToDo ist an 3 Stellen vorhanden"))
        let topic = LinkUILogic.dialogContent(for: request(.delete, threeOpen))
        #expect(topic.message.hasPrefix("Dieses Thema ist an 3 Stellen vorhanden"))
    }

    @Test func unlinkDialogHasSingleNonDestructiveAction() {
        let c = LinkUILogic.dialogContent(for: request(.unlink, threeOpen))
        #expect(c.title == "Verknüpfung lösen?")
        #expect(c.hereLabel == nil)
        #expect(c.everywhereLabel == "Verknüpfung lösen")
        #expect(!c.everywhereIsDestructive)
        #expect(c.message.contains("Die Kopie startet offen, ohne Ergebnis."))
    }

    @Test func deleteFinalConfirmationMentionsCountAndArchive() {
        let withArchive = info([
            pl("t1", meeting: "mA", title: "Meeting A", current: true),
            pl("t2", meeting: "mX", title: "Altes Meeting", archived: true),
        ])
        let msg = LinkUILogic.deleteFinalMessage(request(.delete, withArchive))
        #expect(msg.contains("an allen 2 Stellen gelöscht"))
        #expect(msg.contains("archivierten Meeting „Altes Meeting“"))
        #expect(msg.hasSuffix("Das kann nicht rückgängig gemacht werden."))
        // Titel der zweiten Stufe wie Web: deleteChoiceTitle(T), kein eigener Titel.
        #expect(LinkUILogic.deleteFinalTitle(request(.delete, withArchive)) == "„Budget“ löschen?")
        #expect(LinkLogic.scopeButtonDeleteEverywhereFinal == "Endgültig überall löschen")
    }
}

@MainActor
struct LinkScopeContextTests {
    @Test func contextLineEverywhereAndHere() {
        #expect(LinkUILogic.scopeContextLine(scope: .everywhere, linkInfo: threeOpen) == "Gilt für: überall (3 Stellen)")
        #expect(LinkUILogic.scopeContextLine(scope: .here, linkInfo: threeOpen) == "Gilt für: nur „Meeting A“")
    }

    @Test func everywhereCountsOnlyActivePlacements() {
        let withArchive = info([
            pl("t1", meeting: "mA", title: "A", current: true),
            pl("t2", meeting: "mB", title: "B"),
            pl("t3", meeting: "mX", title: "Alt", archived: true),
        ])
        #expect(LinkLogic.activePlacementCount(withArchive) == 2)
        #expect(LinkUILogic.scopeContextLine(scope: .everywhere, linkInfo: withArchive) == "Gilt für: überall (2 Stellen)")
        #expect(LinkLogic.activePlacementCount(nil) == 0)
    }

    @Test func noContextForStandaloneOrMissingInfo() {
        let single = info([pl("t1", meeting: "mA", current: true)])
        #expect(LinkUILogic.scopeContextLine(scope: .here, linkInfo: single) == nil)
        #expect(LinkUILogic.scopeContextLine(scope: .everywhere, linkInfo: nil) == nil)
        #expect(LinkUILogic.everywhereResultHint(scope: .everywhere, linkInfo: single) == nil)
        #expect(LinkUILogic.everywhereResultHint(scope: .here, linkInfo: threeOpen) == nil)
        #expect(LinkUILogic.everywhereResultHint(scope: .everywhere, linkInfo: threeOpen)
                == "Dieses Ergebnis wird an allen Stellen eingetragen.")
    }

    @Test func unlinkToast() {
        #expect(LinkLogic.toastUnlinked(title: "Budget")
                == "Verknüpfung gelöst. „Budget“ ist hier jetzt eine eigene Kopie.")
    }
}

@MainActor
struct LinkSheetLogicTests {
    @Test func submitNeedsTargetAndMode() {
        #expect(!LinkUILogic.canSubmitLink(target: nil, mode: .copy, needsPrivate: false, privateConfirmed: false, loading: false))
        #expect(!LinkUILogic.canSubmitLink(target: .todos, mode: nil, needsPrivate: false, privateConfirmed: false, loading: false))
        #expect(LinkUILogic.canSubmitLink(target: .todos, mode: .linked, needsPrivate: false, privateConfirmed: false, loading: false))
    }

    @Test func submitBlockedWhileLoadingAgainstDoubleTap() {
        #expect(!LinkUILogic.canSubmitLink(target: .todos, mode: .copy, needsPrivate: false, privateConfirmed: false, loading: true))
    }

    @Test func privateConfirmationRequiredOnlyForMeetingTargets() {
        #expect(LinkUILogic.needsPrivateConfirmation(isPrivate: true, target: .meeting("m1")))
        #expect(!LinkUILogic.needsPrivateConfirmation(isPrivate: true, target: .todos))
        #expect(!LinkUILogic.needsPrivateConfirmation(isPrivate: true, target: nil))
        #expect(!LinkUILogic.needsPrivateConfirmation(isPrivate: false, target: .meeting("m1")))
        #expect(!LinkUILogic.canSubmitLink(target: .meeting("m1"), mode: .linked, needsPrivate: true, privateConfirmed: false, loading: false))
        #expect(LinkUILogic.canSubmitLink(target: .meeting("m1"), mode: .linked, needsPrivate: true, privateConfirmed: true, loading: false))
    }

    @Test func privateNoticeNamesObjectAndTarget() {
        #expect(LinkUILogic.privateNotice(refType: .todo, targetTitle: "Meeting B")
                == "Dieses ToDo ist privat. Im Meeting „Meeting B“ ist es dann ebenfalls sichtbar (z. B. im Export). Möchten Sie es trotzdem dort anzeigen?")
        #expect(LinkUILogic.privateNotice(refType: .topic, targetTitle: "X").hasPrefix("Dieses Thema ist privat."))
    }

    @Test func copyDetailsAreBindingText() {
        #expect(LinkUILogic.copyDetails == "Übernommen werden Titel, Beschreibung, Topic-Zuweisungen, Ansprechpartner und Fälligkeit. Zwischenstände, Anhänge, Ergebnis und Schlafen-bis werden nicht kopiert.")
    }

    @Test func titlesAndLegacyFallback() {
        #expect(LinkUILogic.sheetTitle(refType: .topic, supportsLinking: true) == "Thema verlinken")
        #expect(LinkUILogic.sheetTitle(refType: .todo, supportsLinking: true) == "ToDo verlinken")
        #expect(LinkUILogic.sheetTitle(refType: .topic, supportsLinking: false) == "Thema teilen")
        #expect(LinkUILogic.sheetIntro(title: "Budget") == "„Budget“ an einer weiteren Stelle anzeigen.")
        #expect(LinkUILogic.menuLink == "Verlinken …")
        #expect(LinkUILogic.menuUnlink == "Verknüpfung lösen …")
        #expect(LinkUILogic.moreAccessibilityLabel(hiddenCount: 2) == "2 weitere Stellen anzeigen")
        #expect(LinkUILogic.sheetSubmitLabel(supportsLinking: true) == "Verlinken")
        #expect(LinkUILogic.sheetSubmitLabel(supportsLinking: false) == "Teilen")
        #expect(LinkUILogic.modeTitle(.copy) == "Als Kopie anlegen")
        #expect(LinkUILogic.modeTitle(.linked) == "Verknüpft anzeigen")
    }

    @Test func linkAndCopyToastsHaveTrailingPeriod() {
        #expect(LinkUILogic.linkSuccessToast(refType: .topic, mode: .linked, targetTitle: "B")
                == "Thema verlinkt: erscheint jetzt auch in „B“.")
        #expect(LinkUILogic.linkSuccessToast(refType: .todo, mode: .linked, targetTitle: "B")
                == "ToDo verlinkt: erscheint jetzt auch in „B“.")
        #expect(LinkUILogic.linkSuccessToast(refType: .topic, mode: .copy, targetTitle: "B")
                == "Kopie in „B“ angelegt.")
    }

    @Test func momentumToastHasPrecedence() {
        #expect(LinkUILogic.showsLinkToast(toastCountBefore: 0, toastCountAfter: 0))
        #expect(!LinkUILogic.showsLinkToast(toastCountBefore: 0, toastCountAfter: 1))
    }

    @Test func disabledRowsExplainThemselvesInVoiceOver() {
        let meetings = [OfflineTestSupport.meeting("mA", title: "Meeting A"),
                        OfflineTestSupport.meeting("mB", title: "Meeting B")]
        let i = info([pl("t1", meeting: "mA", title: "Meeting A", current: true), pl("t2", meeting: "mB", title: "Meeting B")])
        let rows = LinkLogic.targetOptions(linkInfo: i, meetings: meetings)
        let a = rows.first { $0.target == .meeting("mA") }!
        let b = rows.first { $0.target == .meeting("mB") }!
        let todos = rows.first { $0.target == .todos }!
        #expect(LinkUILogic.targetAccessibilityLabel(a) == "Meeting A, aktuelle Stelle, nicht auswählbar")
        #expect(LinkUILogic.targetAccessibilityLabel(b) == "Meeting B, bereits vorhanden, nicht auswählbar")
        #expect(LinkUILogic.targetAccessibilityLabel(todos) == "Meine ToDos")
    }

    @Test func allPlacesTakenYieldsNoSelectableRow() {
        let meetings = [OfflineTestSupport.meeting("mA", title: "A")]
        let i = info([pl("t1", meeting: "mA", current: true), pl("d", .todos)])
        #expect(!LinkLogic.targetOptions(linkInfo: i, meetings: meetings).contains { $0.isSelectable })
        #expect(LinkLogic.allPlacesTakenText == "Bereits an allen Stellen vorhanden.")
    }
}

@MainActor
struct LinkErrorMessageTests {
    @Test func linkApiErrorsMapToBindingTexts() {
        #expect(LinkUILogic.errorMessage(LinkAPIError(code: .alreadyPlaced, action: .link), action: .link)
                == "Dieses Item ist dort bereits vorhanden.")
        #expect(LinkUILogic.errorMessage(LinkAPIError(code: .archivedReadonly, action: .delete), action: .delete)
                == "Im Archiv kann nichts verändert werden.")
        #expect(LinkUILogic.errorMessage(LinkAPIError(code: .rateLimited, action: .link), action: .link)
                == "Zu viele Aktionen in kurzer Zeit. Bitte warten Sie einen Moment.")
        #expect(LinkUILogic.errorMessage(LinkAPIError(code: .invalidScope, action: .complete), action: .complete)
                == "Erledigen war nicht möglich. Bitte versuchen Sie es erneut.")
    }

    @Test func targetNotFoundUsesFallbackNameFromSheet() {
        let msg = LinkUILogic.errorMessage(LinkAPIError(code: .targetNotFound, action: .link), action: .link, targetName: "Meeting B")
        #expect(msg == "Das Ziel „Meeting B“ ist nicht mehr verfügbar. Bitte wählen Sie ein anderes Meeting.")
        let own = LinkUILogic.errorMessage(LinkAPIError(code: .targetNotFound, action: .link, targetName: "Eigener"), action: .link, targetName: "Meeting B")
        #expect(own.contains("„Eigener“"))
    }

    @Test func reloadOnlyForStaleStateErrors() {
        #expect(LinkUILogic.shouldReload(LinkAPIError(code: .notFound, action: .delete)))
        #expect(LinkUILogic.shouldReload(LinkAPIError(code: .notLinked, action: .unlink)))
        #expect(!LinkUILogic.shouldReload(LinkAPIError(code: .rateLimited, action: .link)))
        #expect(!LinkUILogic.shouldReload(URLError(.notConnectedToInternet)))
    }

    @Test func offlinePendingErrorKeepsOwnText() {
        let msg = LinkUILogic.errorMessage(OfflineError.pendingNotSynced, action: .link)
        #expect(msg == OfflineError.pendingNotSynced.errorDescription)
    }

    @Test func genericErrorsDoNotLeakDetailsOfLinkErrors() {
        let e = LinkAPIError(code: .unknown, action: .delete, status: 500)
        let msg = LinkUILogic.errorMessage(e, action: .delete)
        #expect(msg == "Löschen war nicht möglich. Es wurde nichts verändert.")
        #expect(!msg.contains("500"))
    }
}

@MainActor
struct LinkedPlacementsHintLogicTests {
    @Test func entriesListOnlyOtherPlacementsWithStatusText() {
        let i = info([
            pl("t1", meeting: "mA", title: "Meeting A", current: true),
            pl("t2", meeting: "mB", title: "Meeting B", done: true),
            pl("d", .todos),
            pl("t3", meeting: "mX", title: "Alt", done: true, archived: true),
        ])
        let e = LinkLogic.alsoInEntries(i)
        #expect(e.map(\.label) == ["Meeting B", "Meine ToDos", "Alt"])
        #expect(LinkUILogic.chipText(e[0]) == "Meeting B · erledigt")
        #expect(LinkUILogic.chipText(e[1]) == "Meine ToDos")
        #expect(LinkUILogic.chipText(e[2]) == "Alt · erledigt · Archiv")
    }

    @Test func noEntriesForStandalone() {
        #expect(LinkLogic.alsoInEntries(info([pl("t1", meeting: "mA", current: true)])).isEmpty)
        #expect(LinkLogic.alsoInEntries(nil).isEmpty)
    }

    @Test func moreButtonAfterThreeChips() {
        let mk = { (n: Int) -> [LinkAlsoInEntry] in
            LinkLogic.alsoInEntries(info([pl("c", meeting: "m0", current: true)] +
                (1...n).map { pl("t\($0)", meeting: "m\($0)", title: "M\($0)") }))
        }
        let four = mk(4)
        let collapsed = LinkUILogic.visibleEntries(four, expanded: false)
        #expect(collapsed.visible.count == 3 && collapsed.hiddenCount == 1)
        #expect(LinkUILogic.moreButtonLabel(hiddenCount: 1) == "+1 weitere")
        let expanded = LinkUILogic.visibleEntries(four, expanded: true)
        #expect(expanded.visible.count == 4 && expanded.hiddenCount == 0)
        let three = LinkUILogic.visibleEntries(mk(3), expanded: false)
        #expect(three.visible.count == 3 && three.hiddenCount == 0)
    }

    @Test func accessibilityLabelsComeFromLinkLogic() {
        let i = info([pl("t1", meeting: "mA", current: true), pl("t2", meeting: "mB", title: "Meeting B", done: true)])
        let e = LinkLogic.alsoInEntries(i)[0]
        #expect(LinkUILogic.chipAccessibilityLabel(e, interactive: true) == "Auch in Meeting B, erledigt. Öffnen")
        #expect(LinkUILogic.chipAccessibilityLabel(e, interactive: false) == "Auch in Meeting B, erledigt")
    }

    @Test func navigationTargets() {
        let i = info([
            pl("t1", meeting: "mA", current: true),
            pl("t2", meeting: "mB", title: "B"),
            pl("d", .todos),
            pl("t3", meeting: "mX", title: "Alt", archived: true),
        ])
        let nav = LinkLogic.alsoInEntries(i).map { LinkUILogic.navigation(for: $0.nav) }
        #expect(nav == [.meeting(meetingId: "mB"), .todos, .openArchive(meetingId: "mX")])
        // Nicht klickbar: Meeting ohne meetingId.
        let broken = LinkNavTarget(refType: .topic, refId: "r", location: .meeting, meetingId: nil,
                                   archived: false, openArchive: false, clickable: false)
        #expect(LinkUILogic.navigation(for: broken) == .none)
    }

    @Test func readOnlyNote() {
        let i = info([pl("t1", meeting: "mA", archived: true, current: true), pl("t2", meeting: "mB", title: "Meeting B")])
        #expect(LinkUILogic.readOnlyNote(i) == "Stand von heute (verknüpft mit Meeting B). Hier nicht bearbeitbar.")
        #expect(LinkUILogic.readOnlyNote(nil) == nil)
    }

    @Test func onlyHereDoneBadgeRule() {
        let partial = info([pl("t1", meeting: "mA", done: true, current: true), pl("t2", meeting: "mB")])
        #expect(LinkLogic.onlyHereDone(partial))
        #expect(LinkUILogic.onlyHereDoneBadgeText == "Nur hier erledigt")
        let all = info([pl("t1", meeting: "mA", done: true, current: true), pl("t2", meeting: "mB", done: true)], allDone: true)
        #expect(!LinkLogic.onlyHereDone(all))
    }
}

@MainActor
struct TopicFormDueLogicTests {
    @Test func valueRoundTripsDateOnlyAndReminder() {
        let dateOnly = DueAndPrivateValue(dueString: "2026-12-01", isPrivate: true)
        #expect(dateOnly.hasDueDate && !dateOnly.reminderEnabled && dateOnly.isPrivate)
        #expect(dateOnly.dueString == "2026-12-01")
        let withTime = DueAndPrivateValue(dueString: "2026-12-01T09:30:00Z", isPrivate: false)
        #expect(withTime.hasDueDate && withTime.reminderEnabled)
        #expect(withTime.dueString?.count ?? 0 > 10)
    }

    @Test func emptyOrMissingDueMeansNoDueDate() {
        #expect(!DueAndPrivateValue(dueString: nil, isPrivate: false).hasDueDate)
        #expect(!DueAndPrivateValue(dueString: "", isPrivate: false).hasDueDate)
        #expect(DueAndPrivateValue().dueString == nil)
    }

    @Test func clearingExistingDueSendsEmptyString() {
        let none = DueAndPrivateValue()
        #expect(none.dueStringForUpdate(hadDueDate: true) == "")
        #expect(none.dueStringForUpdate(hadDueDate: false) == nil)
        var set = DueAndPrivateValue(); set.hasDueDate = true
        #expect(set.dueStringForUpdate(hadDueDate: true) == set.dueString)
    }

    @Test func detailsSummaryIncludesDueAndPrivate() {
        #expect(TopicFormDetailsSummary.summaryText(hasSnooze: false, snoozeDateText: "") == nil)
        #expect(TopicFormDetailsSummary.summaryText(hasSnooze: false, snoozeDateText: "", hasDueDate: true,
                                                    dueDateText: "12.9.", isPrivate: true) == "Fällig am 12.9., Privat")
        #expect(TopicFormDetailsSummary.summaryText(hasSnooze: true, snoozeDateText: "1.1.") == "Schlafen bis 1.1.")
        #expect(TopicFormDetailsSummary.isExpandedByDefault(hasSnooze: false, hasDueDate: true))
        #expect(TopicFormDetailsSummary.isExpandedByDefault(hasSnooze: false, isPrivate: true))
        #expect(!TopicFormDetailsSummary.isExpandedByDefault(hasSnooze: false))
    }
}

@MainActor
struct DueBadgeAndNoticeLogicTests {
    @Test func dueStatusRelativeToToday() {
        #expect(dueStatus(for: nil) == .none)
        #expect(dueStatus(for: "", today: "2026-05-05") == .none)
        #expect(dueStatus(for: "2026-05-04", today: "2026-05-05") == .overdue)
        #expect(dueStatus(for: "2026-05-05T10:00:00Z", today: "2026-05-05") == .today)
        #expect(dueStatus(for: "2026-05-06", today: "2026-05-05") == .future)
        #expect(dueDateFormatted(nil) == nil)
        #expect(dueDateFormatted("") == nil)
        #expect(dueDateFormatted("2026-05-06") != nil)
    }

    @Test func dueLabels() {
        #expect(DueBadgeView.label(status: .overdue, text: "1.5.") == "Überfällig: 1.5.")
        #expect(DueBadgeView.label(status: .today, text: "1.5.") == "Heute: 1.5.")
        #expect(DueBadgeView.label(status: .future, text: "1.5.") == "Fällig: 1.5.")
    }

    @Test func dateOnlyFormatRoundTrips() {
        let d = DateOnlyFormat.parse("2026-12-01T09:30:00Z")
        #expect(d != nil)
        #expect(DateOnlyFormat.format(d!) == "2026-12-01")
        #expect(DateOnlyFormat.parse("kaputt") == nil)
    }

    @Test func navigationAnnouncement() {
        #expect(LinkUILogic.navigationAnnouncement(refType: .topic, label: "Meeting B") == "Thema geöffnet in „Meeting B“")
        #expect(LinkUILogic.navigationAnnouncement(refType: .todo, label: "Meine ToDos") == "ToDo geöffnet in „Meine ToDos“")
        #expect(LinkUILogic.highlightDuration == 2)
    }

    @Test func migrationNoticeShownOnlyOnceWithCapabilityAndLinkedItem() {
        func show(_ s: Bool, _ l: Bool, _ d: Bool, _ h: Bool) -> Bool {
            LinkUILogic.shouldShowMigrationNotice(supportsLinking: s, loggedIn: l, dismissed: d, hasLinkedItem: h)
        }
        #expect(show(true, true, false, true))
        #expect(!show(true, true, true, true))
        #expect(!show(false, true, false, true))
        #expect(!show(true, false, false, true))
        #expect(!show(true, true, false, false))
        #expect(LinkUILogic.migrationNoticeKey(username: "a") == "linkMigrationNoticeDismissed.a")
        #expect(LinkUILogic.migrationNoticeText.contains("„verknüpfte Items“"))
    }

    @Test func hasLinkedItemDetectsTopicsAndTodos() throws {
        let linked = try decodeTopic(id: "t1", meeting: "m1", other: "t2", otherMeeting: "m2")
        let plain = try decodeTopic(id: "p1", meeting: "m1", other: nil, otherMeeting: nil)
        let m = OfflineTestSupport.meeting("m1", topics: [plain])
        #expect(!LinkUILogic.hasLinkedItem(meetings: [m], todos: []))
        let m2 = OfflineTestSupport.meeting("m1", topics: [plain, linked])
        #expect(LinkUILogic.hasLinkedItem(meetings: [m2], todos: []))
    }

    @Test func linkedTopicsAreDedupedByLinkIdWithActiveRepresentative() throws {
        let a = try decodeTopic(id: "t1", meeting: "m1", other: "t2", otherMeeting: "m2")
        let b = try decodeTopic(id: "t2", meeting: "m2", other: "t1", otherMeeting: "m1")
        let plain = try decodeTopic(id: "p1", meeting: "m1", other: nil, otherMeeting: nil)
        let out = LinkUILogic.dedupeLinkedTopics([(a, "m1"), (b, "m2"), (plain, "m1")])
        #expect(out.map(\.topic.id) == ["t1", "p1"])
        // Erste Ablage archiviert -> aktive Ablage wird Repraesentant.
        let archivedFirst = try decodeTopic(id: "t1", meeting: "m1", other: "t2", otherMeeting: "m2", currentArchived: true)
        let out2 = LinkUILogic.dedupeLinkedTopics([(archivedFirst, "m1"), (b, "m2")])
        #expect(out2.map(\.topic.id) == ["t2"])
    }

    @Test func reminderCandidateDedupesLinkedItemsByLinkId() throws {
        let wake = "2099-01-01T09:00:00.000Z"
        func topic(_ id: String, _ meeting: String) throws -> Topic {
            let json = """
            {"id":"\(id)","title":"T","description":"","done":false,"result":"","resultDate":"",
             "createdAt":"2026-01-01","snoozedUntil":"\(wake)",
             "linkInfo":{"id":"it1","linked":true,"allDone":false,"placements":[
               {"refType":"topic","refId":"t1","location":"meeting","meetingId":"m1","isCurrent":\(id == "t1")},
               {"refType":"topic","refId":"t2","location":"meeting","meetingId":"m2","isCurrent":\(id == "t2")}]}}
            """
            return try JSONDecoder().decode(Topic.self, from: Data(json.utf8))
        }
        let c1 = try #require(AppState.reminderCandidate(topic: topic("t1", "m1"), meetingId: "m1"))
        let c2 = try #require(AppState.reminderCandidate(topic: topic("t2", "m2"), meetingId: "m2"))
        #expect(c1.key == "it1" && c2.key == "it1")
        #expect(c1.notificationId == "topic-m1-t1" && c2.notificationId == "topic-m2-t2")
        let plan = NotificationScheduler.plan([c1, c2])
        #expect(plan.schedule.map(\.notificationId) == ["topic-m1-t1"])
        #expect(plan.cancel == ["topic-m2-t2"])
        #expect(NotificationScheduler.reminderTitle == "ThreadStack — Erinnerung")
    }
}

@MainActor
struct LinkToastTextTests {
    private let i = info([
        pl("t1", meeting: "mA", title: "Meeting A", current: true),
        pl("t2", meeting: "mB", title: "Meeting B"),
        pl("d", .todos),
    ])

    @Test func doneToasts() {
        #expect(LinkLogic.doneToast(scope: .everywhere, linkInfo: i) == "Überall erledigt.")
        #expect(LinkLogic.doneToast(scope: .here, linkInfo: i)
                == "In „Meeting A“ erledigt. Weiterhin offen in: Meeting B, Meine ToDos.")
        let lastOpen = info([pl("t1", meeting: "mA", title: "Meeting A", current: true),
                             pl("t2", meeting: "mB", title: "Meeting B", done: true)])
        #expect(LinkLogic.doneToast(scope: .here, linkInfo: lastOpen)
                == "Erledigt. Damit ist das Item an allen Stellen erledigt.")
        let archivedOpen = info([pl("t1", meeting: "mA", title: "A", current: true),
                                 pl("t2", meeting: "mX", title: "Alt", archived: true)])
        #expect(LinkLogic.doneToast(scope: .here, linkInfo: archivedOpen)
                == "Erledigt. Damit ist das Item an allen Stellen erledigt.")
        #expect(LinkLogic.doneToast(scope: .here, linkInfo: nil) == nil)
    }

    @Test func deleteToasts() {
        #expect(LinkLogic.deleteToast(scope: .here, title: "Budget", linkInfo: i)
                == "Aus „Meeting A“ entfernt. Weiterhin vorhanden in: Meeting B, Meine ToDos.")
        #expect(LinkLogic.deleteToast(scope: .everywhere, title: "Budget", linkInfo: i)
                == "„Budget“ wurde an allen Stellen gelöscht.")
        let single = info([pl("t1", meeting: "mA", current: true)])
        #expect(LinkLogic.deleteToast(scope: .here, title: "x", linkInfo: single) == nil)
    }

    @Test func linkedAndCopiedToastsAreInLinkLogic() {
        #expect(LinkLogic.toastLinked(refType: .topic, target: "B") == "Thema verlinkt: erscheint jetzt auch in „B“.")
        #expect(LinkLogic.toastCopied(target: "B") == "Kopie in „B“ angelegt.")
    }
}
