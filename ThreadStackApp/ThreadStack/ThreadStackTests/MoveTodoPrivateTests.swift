//
//  MoveTodoPrivateTests.swift
//  ThreadStackTests
//
//  Security-Nachbesserung Verlinkungskonzept (N1): privates ToDo -> Meeting verschieben braucht
//  Pflicht-Bestaetigung (confirmPrivate), Server-409 wird als LinkAPIError abgebildet.
//

import Testing
import Foundation
@testable import ThreadStack

private final class MoveLog: @unchecked Sendable {
    private let lock = NSLock()
    private var bodies: [[String: Any]] = []
    func add(_ r: URLRequest) { lock.lock(); bodies.append(requestBodyJSON(r)); lock.unlock() }
    var all: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return bodies }
}

@MainActor
struct MoveTodoPrivateTests {
    @Test func logicNeedsPrivateOnlyWithMeetingTarget() {
        #expect(MoveItemLogic.needsPrivateConfirmation(isPrivate: true, selectedMeetingId: "m1"))
        #expect(!MoveItemLogic.needsPrivateConfirmation(isPrivate: true, selectedMeetingId: ""))
        #expect(!MoveItemLogic.needsPrivateConfirmation(isPrivate: false, selectedMeetingId: "m1"))
    }

    @Test func logicCanSubmitRequiresConfirmationForPrivate() {
        #expect(!MoveItemLogic.canSubmit(loading: false, needsTarget: true, selectedMeetingId: "m1",
                                         needsPrivate: true, privateConfirmed: false))
        #expect(MoveItemLogic.canSubmit(loading: false, needsTarget: true, selectedMeetingId: "m1",
                                        needsPrivate: true, privateConfirmed: true))
        #expect(MoveItemLogic.canSubmit(loading: false, needsTarget: true, selectedMeetingId: "m1",
                                        needsPrivate: false, privateConfirmed: false))
        #expect(!MoveItemLogic.canSubmit(loading: true, needsTarget: true, selectedMeetingId: "m1",
                                         needsPrivate: false, privateConfirmed: false))
        #expect(!MoveItemLogic.canSubmit(loading: false, needsTarget: true, selectedMeetingId: "",
                                         needsPrivate: false, privateConfirmed: false))
        #expect(MoveItemLogic.canSubmit(loading: false, needsTarget: false, selectedMeetingId: "",
                                        needsPrivate: false, privateConfirmed: false))
    }

    @Test func moveTodoSendsConfirmPrivateFlag() async throws {
        let log = MoveLog()
        let s = makeMockAppState { req in
            if req.httpMethod == "POST", (req.url?.path ?? "").hasSuffix("/todos/d1/move") {
                log.add(req)
                return (200, mockJSONData(["ok": true]))
            }
            return (200, mockJSONData([[String: Any]]()))
        }
        s.currentUser = AppUser(id: "u1", username: "a", role: "user")
        try await s.moveTodo(id: "d1", targetMeetingId: "m1", confirmPrivate: true)
        try await s.moveTodo(id: "d1", targetMeetingId: "m1")
        #expect(log.all.count == 2)
        #expect(log.all[0]["confirmPrivate"] as? Bool == true)
        #expect(log.all[0]["targetMeetingId"] as? String == "m1")
        #expect(log.all[1]["confirmPrivate"] as? Bool == false)
    }

    @Test func moveTodoMapsPrivateConfirmRequired() async {
        let s = makeMockAppState { req in
            if req.httpMethod == "POST" {
                return (409, mockJSONData(["error": "Dieses Element ist privat.", "code": "PRIVATE_CONFIRM_REQUIRED"]))
            }
            return (200, mockJSONData([[String: Any]]()))
        }
        s.currentUser = AppUser(id: "u1", username: "a", role: "user")
        do {
            try await s.moveTodo(id: "d1", targetMeetingId: "m1")
            Issue.record("Fehler erwartet")
        } catch let e as LinkAPIError {
            #expect(e.requiresPrivateConfirmation)
        } catch { Issue.record("falscher Fehlertyp") }
    }

    @Test func moveTodoLocalIdNeverReachesServer() async {
        let s = makeMockAppState { _ in
            Issue.record("kein Request erwartet")
            return (500, Data())
        }
        await #expect(throws: OfflineError.pendingNotSynced) {
            try await s.moveTodo(id: "local-abc", targetMeetingId: "m1", confirmPrivate: true)
        }
    }
}
