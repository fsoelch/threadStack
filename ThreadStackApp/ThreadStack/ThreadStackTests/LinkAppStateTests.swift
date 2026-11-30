//
//  LinkAppStateTests.swift
//  ThreadStackTests
//
//  Paket I2 (Verlinkungskonzept): AppState-Integration - Capability `linking`, linkItem/unlinkItem,
//  scope-Parameter an Erledigen/Oeffnen/Loeschen, Fehlerabbildung, Offline-/Lokal-Gating und
//  Benachrichtigungs-Dedupe (LinkLogic.notificationKey).
//

import Testing
import Foundation
import UserNotifications
@testable import ThreadStack

/// Protokolliert Requests des Mock-Servers (thread-sicher).
private final class ReqLog: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [(method: String, path: String, query: String, body: [String: Any])] = []
    func add(_ r: URLRequest) {
        lock.lock(); defer { lock.unlock() }
        items.append((r.httpMethod ?? "", r.url?.path ?? "", r.url?.query ?? "", requestBodyJSON(r)))
    }
    var all: [(method: String, path: String, query: String, body: [String: Any])] {
        lock.lock(); defer { lock.unlock() }
        return items
    }
    func calls(_ method: String, _ suffix: String) -> [(method: String, path: String, query: String, body: [String: Any])] {
        all.filter { $0.method == method && $0.path.hasSuffix(suffix) }
    }
}

private let capsNew: [String: Any] = [
    "idempotentCreate": ["version": 1],
    "linking": ["version": 1, "modes": ["copy", "linked"], "scopes": ["here", "everywhere"]],
]
private let capsOld: [String: Any] = ["idempotentCreate": ["version": 1]]

private func pl(_ ref: String, _ loc: LinkLocation = .meeting, meeting: String? = nil,
                done: Bool = false, current: Bool = false) -> [String: Any] {
    var d: [String: Any] = ["refType": loc == .todos ? "todo" : "topic", "refId": ref,
                            "location": loc.rawValue, "archived": false, "done": done, "isCurrent": current]
    if let meeting { d["meetingId"] = meeting; d["meetingTitle"] = "M-\(meeting)" }
    return d
}

private func linkInfoJSON(placements: [[String: Any]], allDone: Bool = false, id: String? = "it1") -> [String: Any] {
    ["id": id as Any, "linked": placements.count >= 2, "allDone": allDone, "placements": placements]
}

private func topicJSON(_ id: String, linkInfo: [String: Any]? = nil, snooze: String? = nil, done: Bool = false) -> [String: Any] {
    var d: [String: Any] = ["id": id, "title": "T\(id)", "description": "", "done": done, "result": "",
                            "resultDate": "", "createdAt": "2026-01-01T00:00:00.000Z"]
    if let linkInfo { d["linkInfo"] = linkInfo }
    if let snooze { d["snoozedUntil"] = snooze }
    return d
}

private func todoJSON(_ id: String, linkInfo: [String: Any]? = nil, snooze: String? = nil) -> [String: Any] {
    var d: [String: Any] = ["id": id, "title": "D\(id)", "description": "", "done": false, "result": "", "isPrivate": false,
                            "resultDate": "", "createdAt": "2026-01-01T00:00:00.000Z"]
    if let linkInfo { d["linkInfo"] = linkInfo }
    if let snooze { d["snoozedUntil"] = snooze }
    return d
}

private func meetingJSON(_ id: String, topics: [[String: Any]]) -> [String: Any] {
    ["id": id, "title": "M-\(id)", "description": "", "participants": [String](), "isRecurring": false,
     "recurrencePattern": "", "nextDate": "", "color": "#4f46e5", "createdAt": "2026-01-01T00:00:00.000Z",
     "topics": topics]
}

/// Mock-Server: Capabilities + Listen; `respond` bedient die Aktionsrouten.
/// Veraenderlicher Capabilities-Status fuer Tests mit Statuswechsel.
private final class StatusBox: @unchecked Sendable {
    private let lock = NSLock()
    private var v: Int
    init(_ v: Int) { self.v = v }
    var value: Int { get { lock.lock(); defer { lock.unlock() }; return v } set { lock.lock(); v = newValue; lock.unlock() } }
}

@MainActor
private func makeState(caps: [String: Any]? = capsNew, capsStatus: Int = 200, statusBox: StatusBox? = nil,
                       meetings: [[String: Any]] = [], todos: [[String: Any]] = [],
                       log: ReqLog,
                       respond: @escaping (URLRequest) -> (Int, Data) = { _ in (404, mockJSONData(["error": "x"])) }) -> AppState {
    let s = makeMockAppState { req in
        log.add(req)
        let path = req.url?.path ?? ""
        if path.hasSuffix("/sync/capabilities") { return (statusBox?.value ?? capsStatus, mockJSONData(caps ?? [:])) }
        if req.httpMethod == "GET", path.hasSuffix("/meetings") { return (200, mockJSONData(meetings)) }
        if req.httpMethod == "GET", path.hasSuffix("/todos") { return (200, mockJSONData(todos)) }
        return respond(req)
    }
    s.currentUser = AppUser(id: "u1", username: "a", role: "user")
    // Eigener Capability-Speicher je Test (kein Teilen von UserDefaults.standard zwischen parallelen Tests).
    s.linkingCapabilityDefaults = UserDefaults(suiteName: "link-cap-\(UUID())")!
    return s
}

@MainActor
private func decodeMeetings(_ arr: [[String: Any]]) throws -> [Meeting] {
    try JSONDecoder().decode([Meeting].self, from: mockJSONData(arr))
}

// MARK: - Capability

@MainActor
struct LinkCapabilityTests {
    @Test func defaultIsFalse() {
        let s = makeMockAppState { _ in (404, Data()) }
        s.linkingCapabilityDefaults = UserDefaults(suiteName: "link-cap-\(UUID())")!
        #expect(s.supportsLinking == false)
    }

    @Test func linkingCapabilityDecoded() async {
        let s = makeState(log: ReqLog())
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking == true)
    }

    @Test func oldServerWithoutLinkingFieldIsFalse() async {
        let s = makeState(caps: capsOld, log: ReqLog())
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking == false)
    }

    @Test func notFoundMeansUnsupported() async {
        let s = makeState(capsStatus: 404, log: ReqLog())
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking == false)
    }

    @Test func serverErrorKeepsPreviousValue() async {
        let box = StatusBox(200)
        let s = makeState(statusBox: box, log: ReqLog())
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking == true)
        box.value = 500
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking == true)   // 500 aendert nichts
        box.value = 404
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking == false)  // 404 = alter Server
    }

    @Test func malformedLinkingFieldIsFalse() {
        #expect(OfflineSyncAPI.linkingSupport(in: ["linking": "yes"]) == false)
        #expect(OfflineSyncAPI.linkingSupport(in: ["linking": ["version": "1"]]) == false)
        #expect(OfflineSyncAPI.linkingSupport(in: ["linking": ["version": 0]]) == false)
        #expect(OfflineSyncAPI.linkingSupport(in: ["linking": ["version": 1]]) == true)
    }

    @Test func withoutCurrentUserNoRequest() async {
        let log = ReqLog()
        let s = makeState(log: log)
        s.currentUser = nil
        await s.refreshLinkingCapability()
        #expect(log.all.isEmpty)
    }
}

// MARK: - linkItem / unlinkItem

@MainActor
struct LinkItemTests {
    private func placementResponse() -> Data {
        mockJSONData([
            "mode": "linked",
            "placement": ["refType": "topic", "refId": "t2", "meetingId": "m2", "data": topicJSON("t2")],
            "source": ["refType": "topic", "refId": "t1",
                       "linkInfo": linkInfoJSON(placements: [pl("t1", meeting: "m1", current: true), pl("t2", meeting: "m2")])],
        ])
    }

    @Test func linkItemSendsContractBodyAndReloads() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (201, self.placementResponse()) }
        await s.refreshLinkingCapability()
        let r = try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked,
                                     target: .meeting("m2"), confirmPrivate: true)
        #expect(r.placement.refId == "t2")
        #expect(r.source?.linkInfo?.linked == true)
        let post = log.calls("POST", "/items/topic/t1/placements")
        #expect(post.count == 1)
        let body = post[0].body
        #expect(body["mode"] as? String == "linked")
        #expect(body["confirmPrivate"] as? Bool == true)
        let target = body["target"] as? [String: Any]
        #expect(target?["type"] as? String == "meeting")
        #expect(target?["meetingId"] as? String == "m2")
        #expect((body["clientToken"] as? String)?.isEmpty == false)
        // Meetings + Todos neu geladen
        #expect(log.calls("GET", "/meetings").count == 1)
        #expect(log.calls("GET", "/todos").count == 1)
    }

    @Test func linkItemToTodosTarget() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (201, self.placementResponse()) }
        await s.refreshLinkingCapability()
        _ = try await s.linkItem(ItemRef(refType: .todo, refId: "d1"), mode: .copy, target: .todos, confirmPrivate: false)
        let post = log.calls("POST", "/items/todo/d1/placements")
        #expect((post.first?.body["target"] as? [String: Any])?["type"] as? String == "todos")
        #expect(post.first?.body["mode"] as? String == "copy")
        #expect(post.first?.body["confirmPrivate"] as? Bool == false)
    }

    @Test func linkItemMapsErrorCodes() async throws {
        let cases: [(Int, String, LinkErrorCode)] = [
            (409, "ALREADY_PLACED", .alreadyPlaced), (409, "PRIVATE_CONFIRM_REQUIRED", .privateConfirmRequired),
            (404, "TARGET_NOT_FOUND", .targetNotFound), (400, "SAME_LOCATION", .sameLocation),
            (409, "ARCHIVED_READONLY", .archivedReadonly), (429, "rate_limited", .rateLimited),
        ]
        for (status, code, expected) in cases {
            let s = makeState(log: ReqLog()) { _ in (status, mockJSONData(["error": "Text", "code": code])) }
            await s.refreshLinkingCapability()
            do {
                _ = try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked,
                                         target: .meeting("m2"), confirmPrivate: false)
                Issue.record("Fehler erwartet: \(code)")
            } catch let e as LinkAPIError {
                #expect(e.code == expected)
                #expect(e.action == .link)
                #expect(e.errorDescription?.contains(code) == false)
            }
        }
    }

    @Test func privateConfirmRequiredFlagged() async {
        let s = makeState(log: ReqLog()) { _ in (409, mockJSONData(["code": "PRIVATE_CONFIRM_REQUIRED"])) }
        await s.refreshLinkingCapability()
        do {
            _ = try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked, target: .todos, confirmPrivate: false)
            Issue.record("Fehler erwartet")
        } catch let e as LinkAPIError {
            #expect(e.requiresPrivateConfirmation)
        } catch { Issue.record("falscher Fehlertyp") }
    }

    @Test func staleErrorsTriggerReload() async {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (409, mockJSONData(["code": "ALREADY_PLACED"])) }
        await s.refreshLinkingCapability()
        _ = try? await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked, target: .meeting("m2"), confirmPrivate: false)
        #expect(log.calls("GET", "/meetings").count == 1)
        #expect(log.calls("GET", "/todos").count == 1)
    }

    @Test func unknownErrorWithoutCodeFallsBackToServerMessage() async {
        let s = makeState(log: ReqLog()) { _ in (500, mockJSONData(["error": "Kaputt"])) }
        await s.refreshLinkingCapability()
        do {
            _ = try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked, target: .todos, confirmPrivate: false)
            Issue.record("Fehler erwartet")
        } catch let e as APIError {
            #expect(e.errorDescription == "Kaputt")
        } catch { Issue.record("falscher Fehlertyp") }
    }

    @Test func localIdsNeverReachTheServer() async {
        let log = ReqLog()
        let s = makeState(log: log)
        await s.refreshLinkingCapability()
        let before = log.all.count
        for call in [
            { try await s.linkItem(ItemRef(refType: .topic, refId: "local-abc"), mode: .linked, target: .todos, confirmPrivate: false) },
            { try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked, target: .meeting("local-m"), confirmPrivate: false) },
        ] as [() async throws -> LinkPlacementResult] {
            do { _ = try await call(); Issue.record("Fehler erwartet") }
            catch let e as OfflineError { #expect(e == .pendingNotSynced) }
            catch { Issue.record("falscher Fehlertyp") }
        }
        do { try await s.unlinkItem(ItemRef(refType: .todo, refId: "local-x")); Issue.record("Fehler erwartet") }
        catch let e as OfflineError { #expect(e == .pendingNotSynced) }
        catch { Issue.record("falscher Fehlertyp") }
        #expect(log.all.count == before)
    }

    @Test func unsafeIdsAreRejectedBeforeRequest() async {
        let log = ReqLog()
        let s = makeState(log: log)
        await s.refreshLinkingCapability()
        let before = log.all.count
        do {
            _ = try await s.linkItem(ItemRef(refType: .topic, refId: "../x"), mode: .linked, target: .todos, confirmPrivate: false)
            Issue.record("Fehler erwartet")
        } catch let e as LinkAPIError { #expect(e.code == .notFound) } catch { Issue.record("falscher Fehlertyp") }
        #expect(log.all.count == before)
    }

    @Test func oldServerRejectsLinkActionsWithoutRequest() async {
        let log = ReqLog()
        let s = makeState(caps: capsOld, log: log)
        await s.refreshLinkingCapability()
        let before = log.all.count
        do {
            _ = try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked, target: .todos, confirmPrivate: false)
            Issue.record("Fehler erwartet")
        } catch is LinkAPIError {} catch { Issue.record("falscher Fehlertyp") }
        #expect(log.all.count == before)
    }

    @Test func offlineGating() async throws {
        let log = ReqLog()
        let s = makeState(log: log)
        await s.refreshLinkingCapability()
        let status = OfflineStatusStore()
        status.connection = .offline(.noNetwork)
        s.offlineStatus = status
        let before = log.all.count
        do {
            _ = try await s.linkItem(ItemRef(refType: .topic, refId: "t1"), mode: .linked, target: .todos, confirmPrivate: false)
            Issue.record("Fehler erwartet")
        } catch let e as OfflineError { #expect(e == .notAvailableOffline) } catch { Issue.record("falscher Fehlertyp") }
        #expect(log.all.count == before)
    }

    @Test func unlinkSendsPostAndReloads() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in
            (200, mockJSONData(["placement": ["refType": "topic", "refId": "t1", "meetingId": "m1", "data": topicJSON("t1")],
                                "remaining": ["refType": "topic", "refId": "t2", "linkInfo": linkInfoJSON(placements: [pl("t2", meeting: "m2", current: true)], id: nil)]]))
        }
        await s.refreshLinkingCapability()
        try await s.unlinkItem(ItemRef(refType: .topic, refId: "t1"))
        #expect(log.calls("POST", "/items/topic/t1/unlink").count == 1)
        #expect(log.calls("GET", "/meetings").count == 1)
        #expect(log.calls("GET", "/todos").count == 1)
    }

    @Test func unlinkNotLinkedMapsErrorAndReloads() async {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (409, mockJSONData(["code": "NOT_LINKED", "error": "x"])) }
        await s.refreshLinkingCapability()
        do {
            try await s.unlinkItem(ItemRef(refType: .topic, refId: "t1"))
            Issue.record("Fehler erwartet")
        } catch let e as LinkAPIError {
            #expect(e.code == .notLinked); #expect(e.action == .unlink)
        } catch { Issue.record("falscher Fehlertyp") }
        #expect(log.calls("GET", "/meetings").count == 1)
    }

    @Test func shareTopicDelegatesToLinkItemOnNewServer() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (201, self.placementResponse()) }
        await s.refreshLinkingCapability()
        try await s.shareTopic(meetingId: "m1", id: "t1", targetMeetingId: "m2")
        #expect(log.calls("POST", "/items/topic/t1/placements").count == 1)
        #expect(log.calls("POST", "/share").isEmpty)
    }

    @Test func shareTopicUsesLegacyRouteOnOldServer() async throws {
        let log = ReqLog()
        let s = makeState(caps: capsOld, log: log) { _ in (201, mockJSONData(["ok": true])) }
        await s.refreshLinkingCapability()
        try await s.shareTopic(meetingId: "m1", id: "t1", targetMeetingId: "m2")
        #expect(log.calls("POST", "/topics/t1/share").count == 1)
        #expect(log.calls("POST", "/placements").isEmpty)
    }

    @Test func toggleTopicTodoLinksIntoTodosOnNewServer() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (201, self.placementResponse()) }
        await s.refreshLinkingCapability()
        try await s.toggleTopicTodo(meetingId: "m1", id: "t1")
        let post = log.calls("POST", "/items/topic/t1/placements")
        #expect((post.first?.body["target"] as? [String: Any])?["type"] as? String == "todos")
        #expect(post.first?.body["mode"] as? String == "linked")
    }
}

// MARK: - scope

@MainActor
struct LinkScopeTests {
    private func putResponse(linkInfo: [String: Any]? = nil, momentum: Bool = false) -> Data {
        var d: [String: Any] = ["ok": true]
        if let linkInfo { d["linkInfo"] = linkInfo }
        if momentum { d["momentum"] = ["weeklyCompletedCount": 3, "milestones": [Any]()] }
        return mockJSONData(d)
    }

    private func stateWithTodos(caps: [String: Any]? = capsNew, log: ReqLog,
                                respond: @escaping (URLRequest) -> (Int, Data)) async throws -> AppState {
        let li = linkInfoJSON(placements: [pl("d1", .todos, current: true), pl("t1", meeting: "m1")])
        let s = makeState(caps: caps, log: log, respond: respond)
        s.todos = try JSONDecoder().decode([TodoItem].self, from: mockJSONData([todoJSON("d1", linkInfo: li)]))
        s.meetings = try decodeMeetings([meetingJSON("m1", topics: [topicJSON("t1", linkInfo: linkInfoJSON(placements: [pl("t1", meeting: "m1", current: true), pl("d1", .todos)]))])])
        await s.refreshLinkingCapability()
        return s
    }

    @Test func completeTodoHereSendsScopeAndPatchesLinkInfoAndSiblings() async throws {
        let log = ReqLog()
        let updated = linkInfoJSON(placements: [pl("d1", .todos, done: true, current: true), pl("t1", meeting: "m1")])
        let s = try await stateWithTodos(log: log) { _ in (200, self.putResponse(linkInfo: updated)) }
        try await s.completeTodo(id: "d1", result: "ok", resultDate: "2026-01-01")
        let put = log.calls("PUT", "/todos/d1")
        #expect(put.count == 1)
        #expect(put[0].body["scope"] as? String == "here")
        #expect(put[0].body["done"] as? Bool == true)
        #expect(s.todos[0].done == true)
        #expect(s.todos[0].linkInfo?.placements.first?.done == true)
        // Geschwister-Ablage (Topic) sieht die neue Ablage-Stati, aktuelle zuerst
        let sib = s.meetings[0].topics[0].linkInfo
        #expect(sib?.placements.first?.refId == "t1")
        #expect(sib?.placements.first?.isCurrent == true)
        #expect(sib?.placements.first(where: { $0.refId == "d1" })?.done == true)
        // kein Neuladen bei here
        #expect(log.calls("GET", "/todos").isEmpty)
    }

    @Test func completeTopicEverywhereReloadsAndShowsMomentum() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(log: log) { _ in (200, self.putResponse(momentum: true)) }
        try await s.completeTopic(meetingId: "m1", id: "t1", result: "r", resultDate: "2026-01-01", scope: .everywhere)
        let put = log.calls("PUT", "/meetings/m1/topics/t1")
        #expect(put[0].body["scope"] as? String == "everywhere")
        #expect(log.calls("GET", "/meetings").count == 1)
        #expect(log.calls("GET", "/todos").count == 1)
        #expect(s.currentToast != nil)
    }

    @Test func reopenSendsScope() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(log: log) { _ in (200, self.putResponse()) }
        try await s.reopenTodo(id: "d1", scope: .everywhere)
        #expect(log.calls("PUT", "/todos/d1")[0].body["scope"] as? String == "everywhere")
        try await s.reopenTopic(meetingId: "m1", id: "t1")
        #expect(log.calls("PUT", "/meetings/m1/topics/t1")[0].body["scope"] as? String == "here")
        #expect(log.calls("PUT", "/meetings/m1/topics/t1")[0].body["done"] as? Bool == false)
    }

    @Test func oldServerSendsNoScope() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(caps: capsOld, log: log) { _ in (200, self.putResponse()) }
        try await s.completeTodo(id: "d1", result: "", resultDate: "", scope: .everywhere)
        try await s.reopenTodo(id: "d1", scope: .everywhere)
        try await s.completeTopic(meetingId: "m1", id: "t1", result: "", resultDate: "")
        try await s.reopenTopic(meetingId: "m1", id: "t1")
        for c in log.all where c.method == "PUT" { #expect(c.body["scope"] == nil) }
        // alter Server: kein Neuladen durch scope .everywhere
        #expect(log.calls("GET", "/todos").isEmpty)
    }

    @Test func archivedReadonlyMapsOnComplete() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(log: log) { _ in (409, mockJSONData(["code": "ARCHIVED_READONLY", "error": "x"])) }
        do {
            try await s.completeTodo(id: "d1", result: "", resultDate: "")
            Issue.record("Fehler erwartet")
        } catch let e as LinkAPIError {
            #expect(e.code == .archivedReadonly); #expect(e.action == .complete)
        } catch { Issue.record("falscher Fehlertyp") }
        #expect(s.todos[0].done == false)
    }

    @Test func invalidScopeMapsOnReopen() async throws {
        let s = try await stateWithTodos(log: ReqLog()) { _ in (400, mockJSONData(["code": "INVALID_SCOPE"])) }
        do { try await s.reopenTodo(id: "d1"); Issue.record("Fehler erwartet") }
        catch let e as LinkAPIError { #expect(e.code == .invalidScope) } catch { Issue.record("falscher Fehlertyp") }
    }

    @Test func deleteTodoHereSendsQueryAndPatchesRemaining() async throws {
        let log = ReqLog()
        let remaining = linkInfoJSON(placements: [pl("t1", meeting: "m1", current: true)], id: nil)
        let s = try await stateWithTodos(log: log) { _ in
            (200, mockJSONData(["ok": true, "scope": "here", "itemDeleted": false, "removedCount": 1,
                                "remaining": ["refType": "topic", "refId": "t1", "linkInfo": remaining]]))
        }
        try await s.deleteTodo(id: "d1")
        let del = log.calls("DELETE", "/todos/d1")
        #expect(del.count == 1)
        #expect(del[0].query == "scope=here")
        #expect(s.todos.isEmpty)
        #expect(s.meetings[0].topics[0].linkInfo?.linked == false)
        #expect(s.meetings[0].topics[0].linkInfo?.id == nil)
    }

    @Test func deleteTopicEverywhereReloads() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(log: log) { _ in
            (200, mockJSONData(["ok": true, "scope": "everywhere", "itemDeleted": true, "removedCount": 2, "remaining": NSNull()]))
        }
        try await s.deleteTopic(meetingId: "m1", id: "t1", scope: .everywhere)
        #expect(log.calls("DELETE", "/meetings/m1/topics/t1")[0].query == "scope=everywhere")
        #expect(log.calls("GET", "/todos").count == 1)
        #expect(log.calls("GET", "/meetings").count >= 1)
    }

    @Test func deleteOldServerNoQueryAndPlainOkBodyDecodes() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(caps: capsOld, log: log) { _ in (200, mockJSONData(["ok": true])) }
        try await s.deleteTodo(id: "d1", scope: .everywhere)
        #expect(log.calls("DELETE", "/todos/d1")[0].query.isEmpty)
        #expect(s.todos.isEmpty)
    }

    @Test func deleteLocalEntityNeverCallsServer() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(log: log) { _ in (200, mockJSONData(["ok": true])) }
        let before = log.all.count
        do { try await s.deleteTodo(id: "local-1"); Issue.record("Fehler erwartet") }
        catch let e as OfflineError { #expect(e == .pendingNotSynced) }
        catch { Issue.record("falscher Fehlertyp") }
        #expect(log.all.count == before)
    }

    @Test func relinkedFollowsContractOrder() {
        // [A (current), todos, B] -> fuer B: [B, todos, A]
        let info = try! JSONDecoder().decode(LinkInfo.self, from: mockJSONData(
            linkInfoJSON(placements: [pl("a", meeting: "m1", current: true), pl("d", .todos), pl("b", meeting: "m2")])))
        let r = AppState.relinked(info, currentType: .topic, currentId: "b")
        #expect(r.placements.map(\.refId) == ["b", "d", "a"])
        #expect(r.placements.map(\.isCurrent) == [true, false, false])
    }

    @Test func sortedPlacementsKeepsServerOrderAndArchivedLast() {
        func p(_ id: String, archived: Bool = false) -> LinkPlacement {
            LinkPlacement(refType: .topic, refId: id, location: .meeting, meetingId: "m", archived: archived)
        }
        let cur = LinkPlacement(refType: .topic, refId: "cur", location: .meeting, meetingId: "m", isCurrent: true)
        let todo = LinkPlacement(refType: .todo, refId: "td", location: .todos)
        let sorted = LinkLogic.sortedPlacements([p("arch", archived: true), p("x"), todo, p("y"), cur])
        #expect(sorted.map(\.refId) == ["cur", "td", "x", "y", "arch"])
    }

    @Test func deleteTopicOldServerReloadsMeetings() async throws {
        let log = ReqLog()
        let s = try await stateWithTodos(caps: capsOld, log: log) { _ in (200, mockJSONData(["ok": true])) }
        try await s.deleteTopic(meetingId: "m1", id: "t1")
        let del = log.calls("DELETE", "/meetings/m1/topics/t1")
        #expect(del.count == 1 && del[0].query.isEmpty)
        #expect(log.calls("GET", "/meetings").count == 1)
        #expect(log.calls("GET", "/todos").isEmpty)
    }

    @Test func deleteTopicHereAppliesRemainingAndRemovesLocally() async throws {
        let log = ReqLog()
        let remaining = linkInfoJSON(placements: [pl("d1", .todos, current: true)], id: nil)
        let s = try await stateWithTodos(log: log) { _ in
            (200, mockJSONData(["ok": true, "scope": "here", "itemDeleted": false, "removedCount": 1,
                                "remaining": ["refType": "todo", "refId": "d1", "linkInfo": remaining]]))
        }
        try await s.deleteTopic(meetingId: "m1", id: "t1")
        #expect(log.calls("DELETE", "/meetings/m1/topics/t1")[0].query == "scope=here")
        #expect(s.meetings[0].topics.isEmpty)
        #expect(s.todos[0].linkInfo?.linked == false)
    }
}

// MARK: - Benachrichtigungs-Dedupe

struct LinkNotificationDedupeTests {
    private func cand(_ id: String, key: String, title: String = "T") -> NotificationCandidate {
        NotificationCandidate(notificationId: id, key: key, title: title, isPrivate: false,
                              fireAt: Date().addingTimeInterval(3600), isTopic: false,
                              notificationTitle: NotificationScheduler.wakeTitle)
    }

    @Test func linkedItemYieldsOneNotificationAndCancelsDuplicates() {
        let plan = NotificationScheduler.plan([
            cand("todo-d1", key: "it1"), cand("topic-m1-t1", key: "it1"), cand("topic-m2-t2", key: "it1"),
        ])
        #expect(plan.schedule.map(\.notificationId) == ["todo-d1"])
        #expect(plan.cancel == ["topic-m1-t1", "topic-m2-t2"])
    }

    @Test func standaloneItemsAreIndependent() {
        let plan = NotificationScheduler.plan([
            cand("todo-d1", key: "todo:d1"), cand("topic-m1-t1", key: "topic:t1"),
        ])
        #expect(plan.schedule.count == 2)
        #expect(plan.cancel.isEmpty)
    }

    @Test func emptyInput() {
        #expect(NotificationScheduler.plan([]) == NotificationPlan())
    }

    @Test func keyUsesLinkLogicNotificationKey() {
        let linked = LinkInfo(id: "it1", linked: true, allDone: false, placements: [
            LinkPlacement(refType: .topic, refId: "t1", location: .meeting, meetingId: "m1", isCurrent: true),
            LinkPlacement(refType: .todo, refId: "d1", location: .todos),
        ])
        #expect(LinkLogic.notificationKey(linkInfo: linked, refType: .topic, refId: "t1")
                == LinkLogic.notificationKey(linkInfo: linked, refType: .todo, refId: "d1"))
        #expect(LinkLogic.notificationKey(linkInfo: nil, refType: .todo, refId: "d1") == "todo:d1")
    }
}

// MARK: - Topic dueDate/isPrivate, Faelligkeits-Erinnerung

@MainActor
struct LinkTopicFieldsTests {
    @Test func updateTopicSendsDueDateAndPrivateOnlyWhenSet() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (200, mockJSONData(["ok": true])) }
        try await s.updateTopic(meetingId: "m1", id: "t1", title: "a", description: "", done: false, result: "",
                                resultDate: "", isTodo: false, snoozedUntil: nil)
        try await s.updateTopic(meetingId: "m1", id: "t1", title: "a", description: "", done: false, result: "",
                                resultDate: "", isTodo: false, snoozedUntil: nil, dueDate: "2026-12-01", isPrivate: true)
        let puts = log.calls("PUT", "/meetings/m1/topics/t1")
        #expect(puts.count == 2)
        #expect(puts[0].body["dueDate"] == nil && puts[0].body["isPrivate"] == nil)
        #expect(puts[1].body["dueDate"] as? String == "2026-12-01")
        #expect(puts[1].body["isPrivate"] as? Bool == true)
    }

    @Test func createTopicSendsDueDateAndPrivate() async throws {
        let log = ReqLog()
        let s = makeState(log: log) { _ in (201, mockJSONData(topicJSON("t9"))) }
        _ = try await s.createTopicReturning(meetingId: "m1", title: "x", description: "", dueDate: "2026-12-01", isPrivate: false)
        let post = log.calls("POST", "/meetings/m1/topics")
        #expect(post.first?.body["dueDate"] as? String == "2026-12-01")
        #expect(post.first?.body["isPrivate"] as? Bool == false)
    }

    @Test func reminderFirePrefersSnoozeThenTimedDueDateOfOpenItems() {
        let future = ISO8601DateFormatter().string(from: Date().addingTimeInterval(7200))
        let future2 = ISO8601DateFormatter().string(from: Date().addingTimeInterval(9000))
        #expect(AppState.reminderFire(snoozedUntil: future, dueDate: future2, done: false)?.title == NotificationScheduler.wakeTitle)
        #expect(AppState.reminderFire(snoozedUntil: nil, dueDate: future2, done: false)?.title == NotificationScheduler.reminderTitle)
        #expect(AppState.reminderFire(snoozedUntil: nil, dueDate: future2, done: true) == nil)
        #expect(AppState.reminderFire(snoozedUntil: nil, dueDate: "2099-01-01", done: false) == nil)   // nur Datum
        #expect(AppState.reminderFire(snoozedUntil: nil, dueDate: nil, done: false) == nil)
    }
}

// MARK: - Outbox-Felder, Capability-Persistenz, Benachrichtigungstext

private final class BodyBox: @unchecked Sendable {
    private let lock = NSLock()
    private var bodies: [(String, [String: Any])] = []
    func add(_ m: String, _ b: [String: Any]?) { lock.lock(); bodies.append((m, b ?? [:])); lock.unlock() }
    func last(_ m: String) -> [String: Any]? { lock.lock(); defer { lock.unlock() }; return bodies.last { $0.0 == m }?.1 }
}

@MainActor
struct LinkOutboxFieldsTests {
    @Test func oldStoredPayloadWithoutNewFieldsStillDecodes() throws {
        let old = #"{"meetingId":"m1","title":"T","descriptionHTML":"","isTodo":false}"#
        let p = try JSONDecoder().decode(PendingTopicPayload.self, from: Data(old.utf8))
        #expect(p.dueDate == nil && p.isPrivate == nil)
        let full = PendingTopicPayload(meetingId: "m1", title: "T", descriptionHTML: "", isTodo: false,
                                       snoozedUntil: nil, dueDate: "2026-12-01", isPrivate: true)
        let back = try JSONDecoder().decode(PendingTopicPayload.self, from: JSONEncoder().encode(full))
        #expect(back == full)
    }

    @Test func localTopicCarriesFields() {
        let p = PendingTopicPayload(meetingId: "m1", title: "T", descriptionHTML: "", isTodo: false,
                                    snoozedUntil: nil, dueDate: "2026-12-01", isPrivate: true)
        let c = PendingChange(id: UUID(), seq: 1, clientToken: "tok", capturedAt: Date(), payload: .topic(p),
                              state: .pending, revision: 0, followUp: .none, isTombstone: false,
                              attemptCount: 0, lastAttemptAt: nil, acknowledgedObject: nil)
        let t = c.localTopic()
        #expect(t?.dueDate == "2026-12-01")
        #expect(t?.isPrivate == true)
    }

    @Test func syncApiSendsFieldsOnlyWhenSet() async {
        let box = BodyBox()
        let http = OfflineHTTPOperations(
            send: { method, _, body, _ in
                box.add(method, body)
                let url = URL(string: "https://x.invalid")!
                return (Data(), HTTPURLResponse(url: url, statusCode: 500, httpVersion: nil, headerFields: nil)!)
            },
            progressEntriesPath: { _, _ in "" })
        let api = OfflineSyncAPI(http: http)
        let withFields = PendingTopicPayload(meetingId: "m1", title: "T", descriptionHTML: "", isTodo: false,
                                             snoozedUntil: nil, dueDate: "2026-12-01", isPrivate: true)
        _ = await api.createTopic(withFields, clientToken: "tok", capturedAt: Date())
        #expect(box.last("POST")?["dueDate"] as? String == "2026-12-01")
        #expect(box.last("POST")?["isPrivate"] as? Bool == true)
        _ = await api.updateTopic(meetingId: "m1", serverId: "t1", withFields)
        #expect(box.last("PUT")?["dueDate"] as? String == "2026-12-01")
        let plain = PendingTopicPayload(meetingId: "m1", title: "T", descriptionHTML: "", isTodo: false, snoozedUntil: nil)
        _ = await api.updateTopic(meetingId: "m1", serverId: "t1", plain)
        #expect(box.last("PUT")?["dueDate"] == nil && box.last("PUT")?["isPrivate"] == nil)
    }
}

@MainActor
struct LinkCapabilityPersistenceTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "link-cap-test-\(UUID().uuidString)")! }
    private func user(_ id: String) -> AppUser { AppUser(id: id, username: "x", role: "user") }

    /// Eigener Mock-Host je State (Requests gehen dorthin); `restore(_:asURL:)` simuliert andere/gleiche Server-URL.
    private func fresh(_ d: UserDefaults, userId: String, caps: [String: Any]? = capsNew) -> AppState {
        let s = makeState(caps: caps, log: ReqLog()) { _ in (200, mockJSONData(["ok": true])) }
        s.linkingCapabilityDefaults = d
        s.currentUser = user(userId)
        return s
    }

    private func restore(_ s: AppState, asURL url: String) {
        let own = s.serverURL
        s.serverURL = url
        s.restoreLinkingCapability()
        s.serverURL = own
    }

    @Test func persistedValueIsRestoredForSameServerAndUser() async {
        let d = defaults()
        let s = fresh(d, userId: "u1")
        await s.refreshLinkingCapability()
        #expect(s.supportsLinking)
        let s2 = fresh(d, userId: "u1", caps: capsOld)
        #expect(s2.supportsLinking == false)
        restore(s2, asURL: s.serverURL + "/")   // Normalisierung (Slash)
        #expect(s2.supportsLinking)
    }

    @Test func notRestoredForOtherUserOrServer() async {
        let d = defaults()
        let s = fresh(d, userId: "u1")
        await s.refreshLinkingCapability()
        let otherUser = fresh(d, userId: "u2")
        restore(otherUser, asURL: s.serverURL)
        #expect(otherUser.supportsLinking == false)
        let otherServer = fresh(d, userId: "u1")
        otherServer.restoreLinkingCapability()   // eigene (andere) Server-URL
        #expect(otherServer.supportsLinking == false)
    }

    @Test func onlineRefreshOverridesStoredValue() async {
        let d = defaults()
        let s = fresh(d, userId: "u1")
        await s.refreshLinkingCapability()
        let old = fresh(d, userId: "u1", caps: capsOld)
        restore(old, asURL: s.serverURL)
        #expect(old.supportsLinking)
        await old.refreshLinkingCapability()
        #expect(old.supportsLinking == false)
    }

    @Test func logoutClearsStoredValue() async throws {
        let d = defaults()
        let s = fresh(d, userId: "u1")
        await s.refreshLinkingCapability()
        #expect(d.dictionary(forKey: "linkingCapability.v1") != nil)
        try await s.logout()
        #expect(s.supportsLinking == false)
        #expect(d.dictionary(forKey: "linkingCapability.v1") == nil)
    }
}

struct LinkNotificationBodyTests {
    @Test func privateTextMatchesType() {
        #expect(NotificationScheduler.body(title: "X", isPrivate: true, isTopic: true) == "Ein privates Thema ist fällig")
        #expect(NotificationScheduler.body(title: "X", isPrivate: true, isTopic: false) == "Ein privates Todo ist fällig")
        #expect(NotificationScheduler.body(title: "X", isPrivate: false, isTopic: true) == "X")
    }
}


// MARK: - Erinnerungs-Planung (eine Logik), Restore ueber Login, Benachrichtigungen

/// Letzter bekannter Zustand je Notification-ID (geplant/storniert). Gemeinsam genutzt (Singleton-Observer):
/// Tests MUESSEN eindeutige IDs verwenden (z.B. mit UUID), sonst stoeren sich parallele Tests.
@MainActor
private final class NotifLog {
    static let shared = NotifLog()
    private var state: [String: Bool] = [:]
    func install() {
        NotificationScheduler.shared.observer = { [weak self] id, scheduled in
            MainActor.assumeIsolated { self?.state[id] = scheduled }
        }
    }
    func scheduledIds() -> Set<String> { Set(state.filter { $0.value }.keys) }
}

@MainActor
struct LinkReminderTests {
    private func future(_ seconds: TimeInterval = 7200) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(seconds))
    }

    /// Beobachtet Plan-/Storno-Aufrufe (Notification Center ist im Test ohne Berechtigung nicht lesbar).
    /// Gemeinsamer Logger; Tests filtern ueber eindeutige IDs.
    private func pendingIds() -> Set<String> {
        NotifLog.shared.install()
        return NotifLog.shared.scheduledIds()
    }

    @Test func confirmedPrivateTopicUsesNeutralTopicBody() throws {
        let t = try JSONDecoder().decode(Topic.self, from: mockJSONData(
            topicJSON("t1", snooze: future()).merging(["isPrivate": true]) { $1 }))
        let c = try #require(AppState.reminderCandidate(topic: t, meetingId: "m1"))
        #expect(c.notificationId == "topic-m1-t1")
        #expect(c.isTopic && c.isPrivate)
        #expect(c.notificationTitle == NotificationScheduler.wakeTitle)
        #expect(NotificationScheduler.body(title: c.title, isPrivate: c.isPrivate, isTopic: c.isTopic) == "Ein privates Thema ist fällig")
    }

    @Test func todoCandidateUsesDueReminderTitleAndTodoBody() throws {
        var d = todoJSON("d1")
        d["dueDate"] = future(); d["isPrivate"] = true
        let t = try JSONDecoder().decode(TodoItem.self, from: mockJSONData(d))
        let c = try #require(AppState.reminderCandidate(todo: t))
        #expect(c.notificationId == "todo-d1")
        #expect(c.notificationTitle == NotificationScheduler.reminderTitle)
        #expect(!c.isTopic)
        #expect(NotificationScheduler.body(title: c.title, isPrivate: c.isPrivate, isTopic: c.isTopic) == "Ein privates Todo ist fällig")
        #expect(AppState.reminderCandidate(todo: try JSONDecoder().decode(TodoItem.self, from: mockJSONData(todoJSON("d2")))) == nil)
    }

    @Test func linkedItemsShareNotificationKey() throws {
        let li = linkInfoJSON(placements: [pl("d1", .todos, current: true), pl("t1", meeting: "m1")], id: "itX")
        let li2 = linkInfoJSON(placements: [pl("t1", meeting: "m1", current: true), pl("d1", .todos)], id: "itX")
        let todo = try JSONDecoder().decode(TodoItem.self, from: mockJSONData(todoJSON("d1", linkInfo: li, snooze: future())))
        let topic = try JSONDecoder().decode(Topic.self, from: mockJSONData(topicJSON("t1", linkInfo: li2, snooze: future())))
        #expect(AppState.reminderCandidate(todo: todo)?.key == AppState.reminderCandidate(topic: topic, meetingId: "m1")?.key)
    }

    @Test func resyncSchedulesOnePerLinkedItemAndCancelsDuplicate() async throws {
        let id = UUID().uuidString
        let dId = "d" + id, tId = "t" + id
        let li = linkInfoJSON(placements: [pl(dId, .todos, current: true), pl(tId, meeting: "mR")], id: "it" + id)
        let li2 = linkInfoJSON(placements: [pl(tId, meeting: "mR", current: true), pl(dId, .todos)], id: "it" + id)
        let s = makeState(log: ReqLog())
        s.todos = try JSONDecoder().decode([TodoItem].self, from: mockJSONData([todoJSON(dId, linkInfo: li, snooze: future())]))
        s.meetings = try decodeMeetings([meetingJSON("mR", topics: [topicJSON(tId, linkInfo: li2, snooze: future())])])
        // Vorab ein Duplikat unter der Topic-ID einplanen (z.B. durch ein Formular)
        NotificationScheduler.shared.schedule(NotificationCandidate(
            notificationId: "topic-mR-\(tId)", key: "x", title: "T", isPrivate: false,
            fireAt: Date().addingTimeInterval(7200), isTopic: true, notificationTitle: NotificationScheduler.wakeTitle))
        _ = pendingIds()   // Logger installieren
        s.resyncSnoozeNotifications()
        let ids = pendingIds()
        #expect(ids.contains("todo-\(dId)"))
        #expect(!ids.contains("topic-mR-\(tId)"))
        NotificationScheduler.shared.cancel(id: "todo-\(dId)")
    }

    @Test func reloadCancelsNotificationsOfVanishedPlacements() async throws {
        let id = UUID().uuidString
        let dId = "d" + id
        let s = makeState(todos: [], log: ReqLog())   // Server kennt das Todo nicht mehr
        s.todos = try JSONDecoder().decode([TodoItem].self, from: mockJSONData([todoJSON(dId, snooze: future())]))
        _ = pendingIds()   // Logger installieren
        s.resyncSnoozeNotifications()
        #expect(pendingIds().contains("todo-\(dId)"))
        try await s.reloadMeetingsAndTodos()
        #expect(s.todos.isEmpty)
        #expect(!pendingIds().contains("todo-\(dId)"))
    }

    @Test func loginRestoresStoredCapability() async throws {
        let s = makeState(log: ReqLog()) { req in
            if req.url?.path.hasSuffix("/login") == true {
                return (200, mockJSONData(["id": "u1", "username": "a", "role": "user"]))
            }
            return (200, mockJSONData(["ok": true]))
        }
        s.currentUser = nil
        let scope = OfflineScope.normalize(serverURL: s.serverURL) + "|u1"
        s.linkingCapabilityDefaults.set(["scope": scope, "supported": true], forKey: "linkingCapability.v1")
        #expect(s.supportsLinking == false)
        try await s.login(username: "a", password: "pw")
        #expect(s.supportsLinking == true)
    }
}
