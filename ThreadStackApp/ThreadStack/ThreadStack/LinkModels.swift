//
//  LinkModels.swift
//  ThreadStack
//
//  Paket I1 (Verlinkungskonzept ToDos/Themen): reine Datenmodelle fuer Schnittstelle 1
//  (LinkInfo) und die Antwortformen der Schnittstellen 2-5. Kein Networking, keine UI.
//
//  Decoding ist bewusst tolerant (alter Server, Offline-Snapshots): fehlende Felder
//  fuehren nie zu einem Decode-Fehler der umgebenden Meeting-/Todo-Liste.
//

import Foundation

// MARK: - Grundtypen

/// Typ einer Ablage-Zeile (`refType` der API).
enum LinkRefType: String, Codable, Equatable, Hashable {
    case topic
    case todo
}

/// Adressiert eine Ablage-Zeile (Quelle einer Verlinken-/Loesen-Aktion).
struct ItemRef: Equatable, Hashable {
    let refType: LinkRefType
    let refId: String
}

/// `mode` von POST /api/items/:refType/:refId/placements.
enum LinkMode: String, Codable, Equatable {
    case copy
    case linked
}

/// `scope` fuer Erledigen/Oeffnen (PUT) und Loeschen (DELETE ?scope=).
enum LinkScope: String, Codable, Equatable {
    case here
    case everywhere
}

/// Ziel einer Verlinken-Aktion.
enum LinkTarget: Equatable, Hashable {
    case meeting(String)
    case todos

    /// Ziel-Meeting-ID (nil bei "Meine ToDos").
    var meetingId: String? {
        if case .meeting(let id) = self { return id }
        return nil
    }

    /// JSON-Body-Fragment `target` des Vertrags.
    var requestBody: [String: Any] {
        switch self {
        case .meeting(let id): return ["type": "meeting", "meetingId": id]
        case .todos: return ["type": "todos"]
        }
    }
}

// MARK: - LinkInfo

/// Ort einer Ablage.
enum LinkLocation: String, Codable, Equatable {
    case meeting
    case todos
}

/// Eine Ablage eines Items (inkl. der aktuellen).
struct LinkPlacement: Codable, Equatable {
    var refType: LinkRefType
    var refId: String
    var location: LinkLocation
    var meetingId: String?
    var meetingTitle: String?
    var meetingColor: String?
    var archived: Bool
    var done: Bool
    var isCurrent: Bool

    init(refType: LinkRefType, refId: String, location: LinkLocation,
         meetingId: String? = nil, meetingTitle: String? = nil, meetingColor: String? = nil,
         archived: Bool = false, done: Bool = false, isCurrent: Bool = false) {
        self.refType = refType; self.refId = refId; self.location = location
        self.meetingId = meetingId; self.meetingTitle = meetingTitle; self.meetingColor = meetingColor
        self.archived = archived; self.done = done; self.isCurrent = isCurrent
    }

    enum CodingKeys: String, CodingKey {
        case refType, refId, location, meetingId, meetingTitle, meetingColor, archived, done, isCurrent
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // Wie W1 (normPlacement): nur ungueltige `location`/fehlende `refId` verwerfen die Ablage;
        // fehlendes/unbekanntes refType -> Default aus location; falsch typisierte
        // Textfelder -> nil, Flags -> false.
        let loc = try c.decode(LinkLocation.self, forKey: .location)
        let rid = try c.decode(String.self, forKey: .refId)
        guard !rid.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .refId, in: c, debugDescription: "refId leer")
        }
        location = loc
        refId = rid
        refType = (try? c.decodeIfPresent(LinkRefType.self, forKey: .refType)) ?? (loc == .todos ? .todo : .topic)
        let mid = (try? c.decodeIfPresent(String.self, forKey: .meetingId)) ?? nil
        meetingId = (mid?.isEmpty == false) ? mid : nil
        meetingTitle = (try? c.decodeIfPresent(String.self, forKey: .meetingTitle)) ?? nil
        meetingColor = (try? c.decodeIfPresent(String.self, forKey: .meetingColor)) ?? nil
        archived = ((try? c.decodeIfPresent(Bool.self, forKey: .archived)) ?? nil) ?? false
        done = ((try? c.decodeIfPresent(Bool.self, forKey: .done)) ?? nil) ?? false
        isCurrent = ((try? c.decodeIfPresent(Bool.self, forKey: .isCurrent)) ?? nil) ?? false
    }
}

/// Schnittstelle 1: `linkInfo` an jedem Topic/Todo.
struct LinkInfo: Codable, Equatable {
    /// Item-ID; nil = eigenstaendig.
    var id: String?
    /// placements.count >= 2.
    var linked: Bool
    /// Item insgesamt erledigt (Regel "allDone" der Architektur).
    var allDone: Bool
    /// ALLE Ablagen inkl. der aktuellen, in Server-Reihenfolge (isCurrent zuerst).
    var placements: [LinkPlacement]

    init(id: String?, linked: Bool, allDone: Bool, placements: [LinkPlacement]) {
        self.id = id; self.linked = linked; self.allDone = allDone; self.placements = placements
    }

    enum CodingKeys: String, CodingKey { case id, linked, allDone, placements }

    /// Tolerant (wie W1): unbekannte/defekte Ablagen werden uebersprungen; fehlendes oder
    /// falsch typisiertes `linked`/`allDone` ist false, `id` dann nil. Die Interpretation
    /// ("verknuepft") liegt ausschliesslich in `LinkLogic.normalize`.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? nil
        var list: [LinkPlacement] = []
        if var arr = try? c.nestedUnkeyedContainer(forKey: .placements) {
            while !arr.isAtEnd {
                if let p = try? arr.decode(LinkPlacement.self) {
                    list.append(p)
                } else {
                    _ = try? arr.decode(LenientSkip.self)   // Element ueberspringen, Index weiterschieben
                }
            }
        }
        placements = list
        linked = ((try? c.decodeIfPresent(Bool.self, forKey: .linked)) ?? nil) ?? false
        allDone = ((try? c.decodeIfPresent(Bool.self, forKey: .allDone)) ?? nil) ?? false
    }
}

/// Konsumiert ein beliebiges JSON-Element (Hilfe fuers Ueberspringen defekter Array-Eintraege).
private struct LenientSkip: Decodable {
    init(from decoder: Decoder) throws {}
}

// MARK: - Antwortformen (Schnittstellen 2, 4)

/// Daten der neuen Ablage (Topic- bzw. Todo-JSON exakt wie in den GET-Listen).
enum LinkPlacementData: Equatable {
    case topic(Topic)
    case todo(TodoItem)
}

/// Antwort von POST /api/items/:refType/:refId/placements (201 bzw. 200 + idempotent).
struct LinkPlacementResult: Decodable, Equatable {
    struct Placement: Decodable, Equatable {
        var refType: LinkRefType
        var refId: String
        var meetingId: String?
        var data: LinkPlacementData?

        enum CodingKeys: String, CodingKey { case refType, refId, meetingId, data }

        init(refType: LinkRefType, refId: String, meetingId: String? = nil, data: LinkPlacementData? = nil) {
            self.refType = refType; self.refId = refId; self.meetingId = meetingId; self.data = data
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            refType = try c.decode(LinkRefType.self, forKey: .refType)
            refId = try c.decode(String.self, forKey: .refId)
            meetingId = try c.decodeIfPresent(String.self, forKey: .meetingId)
            switch refType {
            case .topic: data = (try? c.decodeIfPresent(Topic.self, forKey: .data)).map(LinkPlacementData.topic)
            case .todo:  data = (try? c.decodeIfPresent(TodoItem.self, forKey: .data)).map(LinkPlacementData.todo)
            }
        }
    }

    struct Source: Decodable, Equatable {
        var refType: LinkRefType
        var refId: String
        var linkInfo: LinkInfo?
    }

    var mode: LinkMode
    var placement: Placement
    var source: Source?
    /// true bei Token-Replay (200).
    var idempotent: Bool

    enum CodingKeys: String, CodingKey { case mode, placement, source, idempotent }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = try c.decode(LinkMode.self, forKey: .mode)
        placement = try c.decode(Placement.self, forKey: .placement)
        source = try c.decodeIfPresent(Source.self, forKey: .source)
        idempotent = try c.decodeIfPresent(Bool.self, forKey: .idempotent) ?? false
    }
}

/// Antwort von DELETE .../topics/:tid|todos/:id?scope=...
struct LinkDeleteResult: Decodable, Equatable {
    struct Remaining: Decodable, Equatable {
        var refType: LinkRefType
        var refId: String
        var linkInfo: LinkInfo?
    }

    var ok: Bool
    var scope: LinkScope
    var itemDeleted: Bool
    var removedCount: Int
    var remaining: Remaining?

    enum CodingKeys: String, CodingKey { case ok, scope, itemDeleted, removedCount, remaining }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? true
        scope = try c.decodeIfPresent(LinkScope.self, forKey: .scope) ?? .here
        itemDeleted = try c.decodeIfPresent(Bool.self, forKey: .itemDeleted) ?? false
        removedCount = try c.decodeIfPresent(Int.self, forKey: .removedCount) ?? 0
        remaining = try c.decodeIfPresent(Remaining.self, forKey: .remaining)
    }
}

// MARK: - Fehler

/// Aktion, in deren Kontext ein Fehler auftrat (waehlt den allgemeinen Fehlertext).
enum LinkAction: Equatable {
    case link, complete, reopen, delete, unlink
}

/// Maschinenlesbare Fehlercodes der Schnittstellen 2-5 (K1).
enum LinkErrorCode: String, Equatable {
    case targetNotFound = "TARGET_NOT_FOUND"
    case alreadyPlaced = "ALREADY_PLACED"
    case sameLocation = "SAME_LOCATION"
    case notFound = "NOT_FOUND"
    case privateConfirmRequired = "PRIVATE_CONFIRM_REQUIRED"
    case notLinked = "NOT_LINKED"
    case archivedReadonly = "ARCHIVED_READONLY"
    case rateLimited = "rate_limited"
    case invalidScope = "INVALID_SCOPE"
    case invalidInput = "INVALID_INPUT"
    case invalidClientToken = "INVALID_CLIENT_TOKEN"
    case unknown

    /// Unbekannter/fehlender Code -> `.unknown` (allgemeiner Text der Aktion).
    init(serverCode: String?) {
        guard let serverCode, let c = LinkErrorCode(rawValue: serverCode), c != .unknown else {
            self = .unknown
            return
        }
        self = c
    }
}

/// Fehler einer Verlinkungs-Aktion. `errorDescription` enthaelt nur Nutzertexte (K1),
/// keine Codes/IDs/Serverdetails.
struct LinkAPIError: LocalizedError, Equatable {
    let code: LinkErrorCode
    let action: LinkAction
    let status: Int?
    /// Name des Ziels fuer TARGET_NOT_FOUND ("Das Ziel „{Name}“ ...").
    let targetName: String?

    init(code: LinkErrorCode, action: LinkAction, status: Int? = nil, targetName: String? = nil) {
        self.code = code; self.action = action; self.status = status; self.targetName = targetName
    }

    /// Mapping von HTTP-Status + Server-`code`. Ein 429 ohne code gilt als `rate_limited`.
    init(status: Int?, serverCode: String?, action: LinkAction, targetName: String? = nil) {
        var c = LinkErrorCode(serverCode: serverCode)
        if c == .unknown, status == 429 { c = .rateLimited }
        self.init(code: c, action: action, status: status, targetName: targetName)
    }

    var errorDescription: String? {
        LinkLogic.errorText(code: code, action: action, targetName: targetName)
    }

    /// Client soll Meetings + Todos neu laden (K1: NOT_FOUND, NOT_LINKED; zusaetzlich
    /// ALREADY_PLACED/TARGET_NOT_FOUND, weil die Zielliste veraltet ist).
    var shouldReload: Bool {
        switch code {
        case .notFound, .notLinked, .alreadyPlaced, .targetNotFound: return true
        default: return false
        }
    }

    /// Server verlangt die Privat-Bestaetigung (Hinweis erneut zeigen).
    var requiresPrivateConfirmation: Bool { code == .privateConfirmRequired }
}
