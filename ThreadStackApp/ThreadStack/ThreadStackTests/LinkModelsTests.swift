//
//  LinkModelsTests.swift
//  ThreadStackTests
//
//  Paket I1 (Verlinkungskonzept): Decoding von LinkInfo, Topic/TodoItem (alter Server,
//  Offline-Snapshot), Antwortformen und Fehler-Mapping.
//

import Testing
import Foundation
@testable import ThreadStack

private func dec<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

private let linkInfoJSON = """
{"id":"it1","linked":true,"allDone":false,"placements":[
 {"refType":"topic","refId":"t1","location":"meeting","meetingId":"m1","meetingTitle":"Alpha","meetingColor":"#112233","archived":false,"done":true,"isCurrent":true},
 {"refType":"todo","refId":"d1","location":"todos","meetingId":null,"meetingTitle":null,"meetingColor":null,"archived":false,"done":false,"isCurrent":false}
]}
"""

private let topicBase = """
"id":"t1","meetingId":"m1","title":"T","description":"","done":false,"result":"","resultDate":"","snoozedUntil":null,"sortOrder":1,"createdAt":"2026-01-01T00:00:00.000Z"
"""

private let todoBase = """
"id":"d1","title":"D","description":"","done":false,"result":"","resultDate":"","snoozedUntil":null,"dueDate":null,"isPrivate":false,"sortOrder":1,"createdAt":"2026-01-01T00:00:00.000Z"
"""

@MainActor
struct LinkInfoDecodingTests {
    @Test func decodesFullLinkInfo() throws {
        let i = try dec(LinkInfo.self, linkInfoJSON)
        #expect(i.id == "it1")
        #expect(i.linked)
        #expect(!i.allDone)
        #expect(i.placements.count == 2)
        #expect(LinkLogic.normalize(i).current?.refId == "t1")
        #expect(LinkLogic.normalize(i).others.first?.location == .todos)
        #expect(i.placements[0].meetingColor == "#112233")
    }

    @Test func standaloneItemWithNullId() throws {
        let i = try dec(LinkInfo.self, """
        {"id":null,"linked":false,"allDone":true,"placements":[{"refType":"todo","refId":"d1","location":"todos","archived":false,"done":true,"isCurrent":true}]}
        """)
        #expect(i.id == nil)
        #expect(!i.linked)
        #expect(i.allDone)
    }

    @Test func missingFlagsDefaultToFalseLikeW1() throws {
        let i = try dec(LinkInfo.self, """
        {"placements":[{"refType":"topic","refId":"a","location":"meeting","meetingId":"m","done":true,"isCurrent":true},
                       {"refType":"todo","refId":"b","location":"todos","done":true}]}
        """)
        #expect(!i.linked)
        #expect(!i.allDone)
        #expect(i.placements.count == 2)
    }

    @Test func lenientPlacementFields() throws {
        let i = try dec(LinkInfo.self, """
        {"id":7,"linked":"yes","placements":[{"refId":"a","location":"todos","meetingTitle":5,"meetingColor":[],"done":"x","isCurrent":true}]}
        """)
        #expect(i.id == nil)
        #expect(!i.linked)
        let p = i.placements[0]
        #expect(p.refType == .todo)
        #expect(p.meetingTitle == nil && p.meetingColor == nil)
        #expect(!p.done && !p.archived && p.isCurrent)
    }

    @Test func missingPlacementsYieldsEmpty() throws {
        let i = try dec(LinkInfo.self, #"{"id":null}"#)
        #expect(i.placements.isEmpty)
        #expect(!i.linked)
        #expect(!i.allDone)
    }

    @Test func malformedPlacementIsSkippedNotFatal() throws {
        let i = try dec(LinkInfo.self, """
        {"id":"x","linked":true,"allDone":false,"placements":[
          {"refType":"topic","refId":"z","location":"alien"},
          {"refType":"todo","refId":"b","location":"todos","isCurrent":true},
          {"refType":"topic","refId":"c","location":"meeting","meetingId":"m"}]}
        """)
        #expect(i.placements.map(\.refId) == ["b", "c"])
    }

    @Test func emptyRefIdPlacementIsDropped() throws {
        let i = try dec(LinkInfo.self, """
        {"id":"x","placements":[{"refType":"todo","refId":"","location":"todos"},{"refType":"topic","refId":"c","location":"meeting","meetingId":"m"}]}
        """)
        #expect(i.placements.map(\.refId) == ["c"])
    }

    @Test func roundTripsThroughEncoder() throws {
        let i = try dec(LinkInfo.self, linkInfoJSON)
        let back = try JSONDecoder().decode(LinkInfo.self, from: JSONEncoder().encode(i))
        #expect(back == i)
    }
}

@MainActor
struct TopicTodoLinkDecodingTests {
    @Test func oldServerTopicWithoutNewFields() throws {
        let t = try dec(Topic.self, "{\(topicBase),\"groupId\":\"g1\",\"isTodo\":true}")
        #expect(t.dueDate == nil)
        #expect(t.isPrivate == false)
        #expect(t.linkInfo == nil)
        #expect(t.groupId == "g1")
        #expect(t.isTodo)
    }

    @Test func legacyOfflineSnapshotWithoutIsTodo() throws {
        let t = try dec(Topic.self, "{\(topicBase)}")
        #expect(t.isTodo == false)
        #expect(t.groupId == nil)
    }

    @Test func newServerTopic() throws {
        let t = try dec(Topic.self, "{\(topicBase),\"groupId\":\"it1\",\"isTodo\":false,\"dueDate\":\"2026-12-01\",\"isPrivate\":true,\"linkInfo\":\(linkInfoJSON)}")
        #expect(t.dueDate == "2026-12-01")
        #expect(t.isPrivate)
        #expect(t.linkInfo?.linked == true)
    }

    @Test func topicRoundTrip() throws {
        let t = try dec(Topic.self, "{\(topicBase),\"isTodo\":false,\"dueDate\":\"2026-12-01\",\"isPrivate\":true,\"linkInfo\":\(linkInfoJSON)}")
        let back = try JSONDecoder().decode(Topic.self, from: JSONEncoder().encode(t))
        #expect(back == t)
    }

    @Test func topicRoundTripWithAllFields() throws {
        let progress = ProgressSummary(entryCount: 2, lastEntryAt: "2026-01-02", stale: false, staleDays: nil,
                                       dormant: false, dormantSince: nil, orderKey: "k", undocumented: false,
                                       nextStep: "n", badgeLabel: "b", badgeEmphasis: "normal")
        let t = Topic(id: "t1", meetingId: "m1", title: "T", description: "d", done: true, result: "r",
                      resultDate: "2026-01-01", groupId: "g", isTodo: false, snoozedUntil: "2026-02-01", sortOrder: 3,
                      createdAt: "c", progress: progress, aiSummary: AISummaryPair(progress: nil, description: nil),
                      dueDate: "2026-12-01", isPrivate: true,
                      linkInfo: try dec(LinkInfo.self, linkInfoJSON))
        let back = try JSONDecoder().decode(Topic.self, from: JSONEncoder().encode(t))
        #expect(back == t)
        #expect(back.progress != nil && back.aiSummary != nil && back.snoozedUntil == "2026-02-01" && back.sortOrder == 3)
    }

    @Test func memberwiseInitStillWorksWithoutNewArguments() {
        let t = OfflineTestSupport.serverTopic("t9", meeting: "m1")
        #expect(t.linkInfo == nil)
        #expect(t.isPrivate == false)
        #expect(t.dueDate == nil)
    }

    @Test func todoWithoutLinkInfo() throws {
        let d = try dec(TodoItem.self, "{\(todoBase)}")
        #expect(d.linkInfo == nil)
    }

    @Test func todoWithLinkInfo() throws {
        let d = try dec(TodoItem.self, "{\(todoBase),\"linkInfo\":\(linkInfoJSON)}")
        #expect(d.linkInfo?.id == "it1")
    }
}

@MainActor
struct LinkResultDecodingTests {
    @Test func placementResultTopicData() throws {
        let r = try dec(LinkPlacementResult.self, """
        {"mode":"linked","placement":{"refType":"topic","refId":"t2","meetingId":"m2","data":{\(topicBase),"isTodo":false}},
         "source":{"refType":"todo","refId":"d1","linkInfo":\(linkInfoJSON)}}
        """)
        #expect(r.mode == .linked)
        #expect(!r.idempotent)
        #expect(r.placement.meetingId == "m2")
        if case .topic(let t)? = r.placement.data { #expect(t.id == "t1") } else { Issue.record("topic data fehlt") }
        #expect(r.source?.linkInfo?.linked == true)
    }

    @Test func placementResultIdempotentTodoNullMeeting() throws {
        let r = try dec(LinkPlacementResult.self, """
        {"mode":"copy","idempotent":true,"placement":{"refType":"todo","refId":"d2","meetingId":null,"data":{"id":"d2","title":"x","description":"","done":false,"result":"","resultDate":"","isPrivate":false,"createdAt":"c"}}}
        """)
        #expect(r.idempotent)
        #expect(r.mode == .copy)
        #expect(r.placement.meetingId == nil)
        if case .todo(let d)? = r.placement.data { #expect(d.id == "d2") } else { Issue.record("todo data fehlt") }
        #expect(r.source == nil)
    }

    @Test func placementResultWithBrokenDataKeepsRefs() throws {
        let r = try dec(LinkPlacementResult.self, """
        {"mode":"linked","placement":{"refType":"topic","refId":"t2","data":{"nonsense":1}}}
        """)
        #expect(r.placement.refId == "t2")
        #expect(r.placement.data == nil)
    }

    @Test func deleteResultWithRemaining() throws {
        let r = try dec(LinkDeleteResult.self, """
        {"ok":true,"scope":"here","itemDeleted":false,"removedCount":1,"remaining":{"refType":"topic","refId":"t1","linkInfo":\(linkInfoJSON)}}
        """)
        #expect(r.scope == .here)
        #expect(!r.itemDeleted)
        #expect(r.removedCount == 1)
        #expect(r.remaining?.linkInfo?.id == "it1")
    }

    @Test func deleteResultEverywhereNullRemaining() throws {
        let r = try dec(LinkDeleteResult.self, #"{"ok":true,"scope":"everywhere","itemDeleted":true,"removedCount":3,"remaining":null}"#)
        #expect(r.itemDeleted)
        #expect(r.remaining == nil)
        #expect(r.removedCount == 3)
    }
}

@MainActor
struct LinkEnumAndErrorTests {
    @Test func rawValues() {
        #expect(LinkMode.copy.rawValue == "copy")
        #expect(LinkMode.linked.rawValue == "linked")
        #expect(LinkScope.here.rawValue == "here")
        #expect(LinkScope.everywhere.rawValue == "everywhere")
    }

    @Test func targetRequestBody() {
        let m = LinkTarget.meeting("m1").requestBody
        #expect(m["type"] as? String == "meeting")
        #expect(m["meetingId"] as? String == "m1")
        let t = LinkTarget.todos.requestBody
        #expect(t["type"] as? String == "todos")
        #expect(t["meetingId"] == nil)
    }

    @Test func codeMapping() {
        #expect(LinkErrorCode(serverCode: "TARGET_NOT_FOUND") == .targetNotFound)
        #expect(LinkErrorCode(serverCode: "ALREADY_PLACED") == .alreadyPlaced)
        #expect(LinkErrorCode(serverCode: "SAME_LOCATION") == .sameLocation)
        #expect(LinkErrorCode(serverCode: "NOT_FOUND") == .notFound)
        #expect(LinkErrorCode(serverCode: "PRIVATE_CONFIRM_REQUIRED") == .privateConfirmRequired)
        #expect(LinkErrorCode(serverCode: "NOT_LINKED") == .notLinked)
        #expect(LinkErrorCode(serverCode: "ARCHIVED_READONLY") == .archivedReadonly)
        #expect(LinkErrorCode(serverCode: "rate_limited") == .rateLimited)
        #expect(LinkErrorCode(serverCode: "INVALID_SCOPE") == .invalidScope)
        #expect(LinkErrorCode(serverCode: "INVALID_INPUT") == .invalidInput)
        #expect(LinkErrorCode(serverCode: "SOMETHING_NEW") == .unknown)
        #expect(LinkErrorCode(serverCode: "unknown") == .unknown)
        #expect(LinkErrorCode(serverCode: nil) == .unknown)
    }

    @Test func status429WithoutCodeIsRateLimited() {
        let e = LinkAPIError(status: 429, serverCode: nil, action: .link)
        #expect(e.code == .rateLimited)
    }

    @Test func reloadAndPrivateFlags() {
        #expect(LinkAPIError(code: .notFound, action: .delete).shouldReload)
        #expect(LinkAPIError(code: .alreadyPlaced, action: .link).shouldReload)
        #expect(LinkAPIError(code: .targetNotFound, action: .link).shouldReload)
        #expect(LinkAPIError(code: .notLinked, action: .unlink).shouldReload)
        #expect(!LinkAPIError(code: .archivedReadonly, action: .delete).shouldReload)
        #expect(LinkAPIError(code: .privateConfirmRequired, action: .link).requiresPrivateConfirmation)
        #expect(!LinkAPIError(code: .alreadyPlaced, action: .link).requiresPrivateConfirmation)
    }

    @Test func errorDescriptionsContainNoInternals() {
        let e = LinkAPIError(status: 500, serverCode: "INVALID_INPUT", action: .delete)
        #expect(e.errorDescription == "Löschen war nicht möglich. Es wurde nichts verändert.")
        #expect(!(e.errorDescription ?? "").contains("INVALID"))
    }
}
