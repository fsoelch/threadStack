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

private func request(_ kind: LinkScopeRequest.Kind, _ i: LinkInfo?, title: String = "Budget",
                     refType: LinkRefType = .topic) -> LinkScopeRequest {
    LinkScopeRequest(kind: kind, refType: refType, title: title, linkInfo: i)
}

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
        #expect(LinkUILogic.deleteFinalTitle == "Endgültig überall löschen?")
        #expect(LinkLogic.scopeButtonDeleteEverywhereFinal == "Endgültig überall löschen")
    }
}

struct LinkScopeContextTests {
    @Test func contextLineEverywhereAndHere() {
        #expect(LinkUILogic.scopeContextLine(scope: .everywhere, linkInfo: threeOpen) == "Gilt für: überall (3 Stellen)")
        #expect(LinkUILogic.scopeContextLine(scope: .here, linkInfo: threeOpen) == "Gilt für: nur „Meeting A“")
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
        #expect(LinkUILogic.unlinkSuccessToast(title: "Budget")
                == "Verknüpfung gelöst. „Budget“ ist hier jetzt eine eigene Kopie.")
    }
}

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
                .hasPrefix("Dieses ToDo ist privat. Im Meeting „Meeting B“"))
        #expect(LinkUILogic.privateNotice(refType: .topic, targetTitle: "X").hasPrefix("Dieses Thema ist privat."))
    }

    @Test func copyDetailsMentionDueOnlyForTodoToTodos() {
        #expect(LinkUILogic.copyDetails(sourceRefType: .todo, target: .todos).contains("Fälligkeit"))
        #expect(!LinkUILogic.copyDetails(sourceRefType: .todo, target: .meeting("m")).contains("Fälligkeit"))
        #expect(!LinkUILogic.copyDetails(sourceRefType: .topic, target: .todos).contains("Fälligkeit"))
        #expect(LinkUILogic.copyDetails(sourceRefType: .topic, target: nil).contains("Zwischenstände, Anhänge, Ergebnis und Schlafen-bis werden nicht kopiert."))
    }

    @Test func titlesAndLegacyFallback() {
        #expect(LinkUILogic.sheetTitle(refType: .topic, supportsLinking: true) == "Thema verlinken")
        #expect(LinkUILogic.sheetTitle(refType: .todo, supportsLinking: true) == "ToDo verlinken")
        #expect(LinkUILogic.sheetTitle(refType: .topic, supportsLinking: false) == "Thema teilen")
        #expect(LinkUILogic.sheetSubmitLabel(supportsLinking: true) == "Verlinken")
        #expect(LinkUILogic.sheetSubmitLabel(supportsLinking: false) == "Teilen")
        #expect(LinkUILogic.modeTitle(.copy) == "Als Kopie anlegen")
        #expect(LinkUILogic.modeTitle(.linked) == "Verknüpft anzeigen")
    }

    @Test func successToasts() {
        #expect(LinkUILogic.linkSuccessToast(refType: .topic, mode: .linked, targetTitle: "B")
                == "Thema verlinkt: erscheint jetzt auch in „B“")
        #expect(LinkUILogic.linkSuccessToast(refType: .todo, mode: .linked, targetTitle: "B")
                == "ToDo verlinkt: erscheint jetzt auch in „B“")
        #expect(LinkUILogic.linkSuccessToast(refType: .topic, mode: .copy, targetTitle: "B")
                == "Kopie in „B“ angelegt")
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

struct DueBadgeAndNoticeLogicTests {
    @Test func dueStatusRelativeToToday() {
        #expect(DueBadgeView.status(dueDate: nil) == .none)
        #expect(DueBadgeView.status(dueDate: "", today: "2026-05-05") == .none)
        #expect(DueBadgeView.status(dueDate: "2026-05-04", today: "2026-05-05") == .overdue)
        #expect(DueBadgeView.status(dueDate: "2026-05-05T10:00:00Z", today: "2026-05-05") == .today)
        #expect(DueBadgeView.status(dueDate: "2026-05-06", today: "2026-05-05") == .future)
        #expect(DueBadgeView.formatted(dueDate: nil) == nil)
    }

    @Test func dueLabels() {
        #expect(DueBadgeView.label(status: .overdue, text: "1.5.") == "Überfällig: 1.5.")
        #expect(DueBadgeView.label(status: .today, text: "1.5.") == "Heute: 1.5.")
        #expect(DueBadgeView.label(status: .future, text: "1.5.") == "Fällig: 1.5.")
    }

    @Test func navigationAnnouncement() {
        #expect(LinkUILogic.navigationAnnouncement(refType: .topic, label: "Meeting B") == "Thema geöffnet in Meeting B")
        #expect(LinkUILogic.navigationAnnouncement(refType: .todo, label: "Meine ToDos") == "ToDo geöffnet in Meine ToDos")
        #expect(LinkUILogic.highlightDuration == 2)
    }

    @Test func migrationNoticeShownOnlyOnceAndWithCapability() {
        #expect(LinkUILogic.shouldShowMigrationNotice(supportsLinking: true, loggedIn: true, dismissed: false))
        #expect(!LinkUILogic.shouldShowMigrationNotice(supportsLinking: true, loggedIn: true, dismissed: true))
        #expect(!LinkUILogic.shouldShowMigrationNotice(supportsLinking: false, loggedIn: true, dismissed: false))
        #expect(!LinkUILogic.shouldShowMigrationNotice(supportsLinking: true, loggedIn: false, dismissed: false))
        #expect(LinkUILogic.migrationNoticeKey(username: "a") != LinkUILogic.migrationNoticeKey(username: "b"))
        #expect(LinkUILogic.migrationNoticeText.contains("„verknüpfte Items“"))
    }

    @MainActor @Test func reminderCandidateDedupesLinkedItemsByLinkId() {
        let li = LinkInfo(id: "it1", linked: true, allDone: false, placements: [
            LinkPlacement(refType: .topic, refId: "t1", location: .meeting, meetingId: "m1", isCurrent: true),
            LinkPlacement(refType: .topic, refId: "t2", location: .meeting, meetingId: "m2"),
        ])
        #expect(LinkLogic.notificationKey(linkInfo: li, refType: .topic, refId: "t1") == "it1")
        #expect(LinkLogic.notificationKey(linkInfo: nil, refType: .todo, refId: "x") == "todo:x")
        #expect(NotificationScheduler.reminderTitle == "ThreadStack — Erinnerung")
    }
}
