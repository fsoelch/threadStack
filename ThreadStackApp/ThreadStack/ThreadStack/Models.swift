import Foundation

// MARK: - Meeting

struct Meeting: Identifiable, Codable, Equatable {
    let id: String
    var title: String
    var description: String
    var participants: [String]
    var isRecurring: Bool
    var recurrencePattern: String
    var nextDate: String
    var color: String
    var sortOrder: Int?
    var createdAt: String
    var topics: [Topic]
    // v2.2: Archiv (Paket B1-B3, Server bereits gemergt). Beide Felder optional für
    // Abwärtskompatibilität mit älteren Server-Ständen — nil == nicht archiviert.
    var archived: Bool?
    var archivedAt: String?

    var openTopicsCount: Int { topics.filter { !$0.done && !$0.isSnoozed }.count }

    /// Bequemlichkeits-Accessor — `archived` selbst bleibt nil-fähig (Vertrag),
    /// dieser Getter kapselt nur das `?? false`-Muster für Aufrufer.
    var isArchived: Bool { archived ?? false }

    var nextDateParsed: Date? { parseFlexDate(nextDate) }
    var isPast: Bool { nextDateParsed.map { $0 < Date() } ?? false }

    var nextDateFormatted: String? {
        guard let d = nextDateParsed else { return nil }
        let f = DateFormatter()
        f.dateStyle = .medium; f.timeStyle = .short; f.locale = Locale(identifier: "de_DE")
        return f.string(from: d)
    }
}

// MARK: - Topic

// ACHTUNG: Das Decoding von Topic ist handgeschrieben (Extension unten). Neue Felder
// muessen in CodingKeys UND in init(from:) ergaenzt werden, sonst gehen sie beim
// Decodieren stillschweigend verloren (Encoding bleibt synthetisiert).
struct Topic: Identifiable, Codable, Equatable {
    let id: String
    var meetingId: String?
    var title: String
    var description: String
    var done: Bool
    var result: String
    var resultDate: String
    var groupId: String?
    var isTodo: Bool
    var snoozedUntil: String?
    var sortOrder: Int?
    var createdAt: String

    var isSnoozed: Bool {
        guard let s = snoozedUntil, !s.isEmpty else { return false }
        if s.count > 10, let d = parseFlexDate(s) { return d > Date() }
        return s.prefix(10) > todayString()
    }

    var snoozeWakeFormatted: String? {
        guard isSnoozed, let s = snoozedUntil else { return nil }
        if s.count > 10, let d = parseFlexDate(s) {
            let f = DateFormatter(); f.dateStyle = .medium; f.timeStyle = .short; f.locale = Locale(identifier: "de_DE")
            return f.string(from: d)
        }
        return formatDateOnly(String(s.prefix(10)))
    }

    var resultDateParsed: Date? { parseFlexDate(resultDate) }

    // Arbeitspaket A3: additiv, vom Server optional in GET /api/meetings eingebettet
    // (siehe ProgressModels.swift). Fehlt das Feld (altes Server-Verhalten bzw. andere
    // Endpoints), dekodiert `init(from:)` unten per decodeIfPresent zu nil.
    var progress: ProgressSummary?

    // Redesign Todo/Task-Übersicht (Arbeitspaket A1): additiv, vom Server optional
    // eingebettet (siehe SummaryModels.swift, Schnittstelle 12). Ältere Server liefern
    // dieses Feld nicht — `init(from:)` unten dekodiert es per decodeIfPresent zu nil.
    var aiSummary: AISummaryPair?

    // Verlinkungskonzept (Paket I1, Schnittstelle 1): additiv. Fälligkeit und Privat-Flag
    // liegen jetzt auch an Themen; `linkInfo` beschreibt alle Ablageorte des Items.
    // Alte Server / Offline-Snapshots ohne diese Felder: dueDate/linkInfo = nil,
    // isPrivate = false (siehe `init(from:)` unten).
    // Legacy: `groupId` = linkInfo.linked ? linkInfo.id : nil, `isTodo` = immer false;
    // beide bleiben nur decodierbar und werden von neuer UI nicht mehr verwendet.
    var dueDate: String?
    var isPrivate: Bool = false
    var linkInfo: LinkInfo?
}

extension Topic {
    enum CodingKeys: String, CodingKey {
        case id, meetingId, title, description, done, result, resultDate, groupId, isTodo
        case snoozedUntil, sortOrder, createdAt, progress, aiSummary, dueDate, isPrivate, linkInfo
    }

    /// Tolerantes Decoding: `isTodo` und `isPrivate` dürfen fehlen (altes Server-Verhalten,
    /// ältere Offline-Snapshots), neue Felder sind optional.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        meetingId = try c.decodeIfPresent(String.self, forKey: .meetingId)
        title = try c.decode(String.self, forKey: .title)
        description = try c.decode(String.self, forKey: .description)
        done = try c.decode(Bool.self, forKey: .done)
        result = try c.decode(String.self, forKey: .result)
        resultDate = try c.decode(String.self, forKey: .resultDate)
        groupId = try c.decodeIfPresent(String.self, forKey: .groupId)
        isTodo = try c.decodeIfPresent(Bool.self, forKey: .isTodo) ?? false
        snoozedUntil = try c.decodeIfPresent(String.self, forKey: .snoozedUntil)
        sortOrder = try c.decodeIfPresent(Int.self, forKey: .sortOrder)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        progress = try c.decodeIfPresent(ProgressSummary.self, forKey: .progress)
        aiSummary = try c.decodeIfPresent(AISummaryPair.self, forKey: .aiSummary)
        dueDate = try c.decodeIfPresent(String.self, forKey: .dueDate)
        isPrivate = try c.decodeIfPresent(Bool.self, forKey: .isPrivate) ?? false
        linkInfo = try c.decodeIfPresent(LinkInfo.self, forKey: .linkInfo)
    }
}

// MARK: - TodoItem

struct TodoItem: Identifiable, Codable, Equatable {
    let id: String
    var title: String
    var description: String
    var done: Bool
    var result: String
    var resultDate: String
    var snoozedUntil: String?
    var dueDate: String?
    var isPrivate: Bool = false
    var sortOrder: Int?
    var createdAt: String
    // Nur gesetzt bei GET /themes/:id/todos?includeDescendants= — zeigt Herkunfts-Unter-Topic
    var originThemeId: String?
    var originThemeTitle: String?

    var isSnoozed: Bool {
        guard let s = snoozedUntil, !s.isEmpty else { return false }
        if s.count > 10, let d = parseFlexDate(s) { return d > Date() }
        return s.prefix(10) > todayString()
    }

    var snoozeWakeFormatted: String? {
        guard isSnoozed, let s = snoozedUntil else { return nil }
        if s.count > 10, let d = parseFlexDate(s) {
            let f = DateFormatter(); f.dateStyle = .medium; f.timeStyle = .short; f.locale = Locale(identifier: "de_DE")
            return f.string(from: d)
        }
        return formatDateOnly(String(s.prefix(10)))
    }

    /// Sortier-Schlüssel: Fälligkeitsdatum oder "9999..." damit Todos ohne dueDate ans Ende rutschen
    var dueSortKey: String {
        if let d = dueDate, !d.isEmpty { return String(d.prefix(10)) }
        return "9999-12-31"
    }

    /// Delegiert an die freie Funktion (gleiche Regel fuer Todos und Themen).
    var dueDateFormatted: String? { ThreadStack.dueDateFormatted(dueDate) }

    /// nil = kein Datum, true = überfällig, false = fällig oder zukünftig
    var dueStatus: DueStatus { ThreadStack.dueStatus(for: dueDate) }

    // Arbeitspaket A3: additiv, vom Server optional in GET /api/todos eingebettet
    // (siehe ProgressModels.swift). Synthesized Codable dekodiert ein optionales
    // Feld automatisch per decodeIfPresent — fehlt es im JSON (altes Server-Verhalten
    // bzw. andere Endpoints), bleibt progress einfach nil statt eines Decode-Fehlers.
    var progress: ProgressSummary?

    // Redesign Todo/Task-Übersicht (Arbeitspaket A1): additiv, vom Server optional
    // eingebettet (siehe SummaryModels.swift, Schnittstelle 12). Ältere Server liefern
    // dieses Feld nicht — synthesized Codable dekodiert es per decodeIfPresent, bleibt
    // dann einfach nil statt eines Decode-Fehlers.
    var aiSummary: AISummaryPair?

    // Verlinkungskonzept (Paket I1, Schnittstelle 1): additiv, optional. Fehlt das Feld
    // (alter Server, Offline-Snapshot), dekodiert synthesized Codable es als nil.
    var linkInfo: LinkInfo?
}

enum DueStatus { case none, overdue, today, future }

/// Faelligkeit relativ zu "heute" (`yyyy-MM-dd`-Praefix); fuer Todos UND Themen.
func dueStatus(for dueDate: String?, today: String = String(todayString())) -> DueStatus {
    guard let d = dueDate, !d.isEmpty else { return .none }
    let due = String(d.prefix(10))
    if due < today { return .overdue }
    if due == today { return .today }
    return .future
}

/// Lesbares Datum der Faelligkeit, `nil` ohne Faelligkeit.
func dueDateFormatted(_ dueDate: String?) -> String? {
    guard let d = dueDate, !d.isEmpty else { return nil }
    return formatDateOnly(String(d.prefix(10)))
}

// MARK: - Theme

struct Theme: Identifiable, Codable, Equatable {
    let id: String
    var title: String
    var description: String
    var parentId: String?
    var sortOrder: Int?
    var createdAt: String
    var links: [ThemeLink]
}

struct ThemeLink: Identifiable, Codable, Equatable {
    let id: String
    var refType: String
    var refId: String
}

struct ThemeDeletePreview: Codable {
    let subTopicCount: Int
    let knowledgePageCount: Int
}

// MARK: - Knowledge (Wissensseiten)
// originThemeId/originThemeTitle sind nur bei den themenbezogenen Endpoints
// (GET /themes/:id/knowledge?includeDescendants=) gesetzt — zeigen, aus welchem
// Unter-Topic ein vererbter Eintrag stammt.
struct KnowledgePage: Identifiable, Codable, Equatable {
    let id: String
    var title: String
    var content: String
    var sortOrder: Int?
    var createdAt: String
    var updatedAt: String
    var themeIds: [String]
    var originThemeId: String?
    var originThemeTitle: String?
    /// IDs anderer Wissensseiten, die mit dieser (ungerichtet) verknüpft sind.
    /// Rückwärtskompatibel dekodiert: ältere Endpoints (z.B. GET /themes/:id/knowledge)
    /// liefern dieses Feld nicht — dann leeres Array statt Decode-Fehler.
    var relatedPageIds: [String]

    enum CodingKeys: String, CodingKey {
        case id, title, content, sortOrder, createdAt, updatedAt, themeIds
        case originThemeId, originThemeTitle, relatedPageIds
    }

    init(id: String, title: String, content: String, sortOrder: Int?, createdAt: String,
         updatedAt: String, themeIds: [String], originThemeId: String? = nil,
         originThemeTitle: String? = nil, relatedPageIds: [String] = []) {
        self.id = id; self.title = title; self.content = content; self.sortOrder = sortOrder
        self.createdAt = createdAt; self.updatedAt = updatedAt; self.themeIds = themeIds
        self.originThemeId = originThemeId; self.originThemeTitle = originThemeTitle
        self.relatedPageIds = relatedPageIds
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        content = try c.decode(String.self, forKey: .content)
        sortOrder = try c.decodeIfPresent(Int.self, forKey: .sortOrder)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        updatedAt = try c.decode(String.self, forKey: .updatedAt)
        themeIds = try c.decodeIfPresent([String].self, forKey: .themeIds) ?? []
        originThemeId = try c.decodeIfPresent(String.self, forKey: .originThemeId)
        originThemeTitle = try c.decodeIfPresent(String.self, forKey: .originThemeTitle)
        relatedPageIds = try c.decodeIfPresent([String].self, forKey: .relatedPageIds) ?? []
    }
}

// MARK: - Contact (Ansprechpartner)

struct Contact: Identifiable, Codable, Equatable {
    let id: String
    var name: String
    var role: String
    var email: String
    var description: String
    var sortOrder: Int?
    var createdAt: String
    var updatedAt: String?
    // Arbeitspaket A1 ("Erweiterung Ansprechpartner-Konzept"): additiv, vom
    // Server optional in GET/POST/PUT /api/contacts[/:id] eingebettet (siehe
    // Vertrag). Alle drei Felder bleiben optional, damit ein älterer
    // Server-Stand (der diese Felder noch nicht liefert) die Dekodierung
    // dieses gesamten Objekts nicht zum Absturz bringt — synthesized
    // `Codable` nutzt für optionale Properties automatisch `decodeIfPresent`.
    /// Rubriken dieses Kontakts INKLUSIVE Server-Sortierung — steuert die
    /// Gruppierungs-Reihenfolge der Infoblöcke in `ContactDetailView` (dort
    /// bewusst NICHT selbst neu sortiert, siehe Vertrag).
    var categories: [ContactCategory]?
    /// Aktuell in keiner View gelesen (Stand Code-Review) — bleibt trotzdem
    /// Teil des dekodierten Server-Vertrags (additiv-optional, siehe oben),
    /// damit ein künftiger UI-Bedarf (z.B. eine Kurzanzeige "N Infoblöcke" in
    /// `ContactsView`) ohne erneute Server-/Modell-Änderung auskommt.
    var infoBlockCount: Int?
    var snippet: String?
}

// MARK: - Contact-Rubriken (frei erweiterbare Kategorien für Infoblöcke)

struct ContactCategory: Identifiable, Codable, Equatable {
    let id: String
    var label: String
    var isDefault: Bool?
    var sortOrder: Int?
    var usageCount: Int?
}

// MARK: - Contact-Infoblöcke (benannte Rich-Text-Zusatzinformationen)

struct ContactInfoBlock: Identifiable, Codable, Equatable {
    let id: String
    var contactId: String
    var categoryId: String
    var categoryLabel: String
    var bodyHtml: String
    var excerpt: String
    var sortOrder: Int
    /// Aktuell in keiner View gelesen (Stand Code-Review) — Teil des
    /// Server-Vertrags: markiert einen Infoblock, der aus der Migration der
    /// alten, freitextigen `Contact.description` entstanden ist (z.B. für
    /// eine spätere "automatisch übernommen"-Kennzeichnung in der UI).
    var isLegacyDescription: Bool?
    var createdAt: String
    var updatedAt: String
}

// MARK: - Zuständigkeit (Kontakt <-> Todo/Topic)

/// Ein einem Todo/Thema zugeordneter Ansprechpartner (Sicht "von der
/// Vorhabenseite aus" — `GET/PUT /api/assignments/:refType/:refId`).
struct AssignedContact: Codable, Equatable, Identifiable {
    var id: String { contactId }
    let contactId: String
    var name: String
    var role: String
    var email: String
    var assignedAt: String
}

/// Ein Vorhaben (Todo/Thema), für das ein Kontakt zuständig ist (Sicht "von
/// der Kontaktseite aus" — `GET /api/contacts/:contactId/assignments`).
struct AssignmentTarget: Codable, Equatable, Identifiable {
    var id: String { refType + ":" + refId }
    let refType: String
    let refId: String
    var title: String
    var done: Bool
    var meetingId: String?
    var meetingTitle: String?
    var assignedAt: String
}

// MARK: - Contact-API Envelopes (Nachbesserung Security-Review 2026-09-06)
//
// Der reale Server (`lib/contacts/routes.js`/`lib/contacts/assignments/router.js`)
// verpackt fast alle Contact-bezogenen Listen-/Objekt-Antworten in ein
// Envelope-Objekt statt sie flach zu liefern (verifiziert per Lesen des
// Server-Codes, NICHT nur laut Vertragsdokument). `AppState` dekodiert bei den
// betroffenen Endpunkten jeweils den passenden Envelope-Typ hier und entpackt
// das eigentliche Feld — siehe dortige Kommentare für die 1:1-Zuordnung
// Endpunkt -> Envelope.

/// `GET /api/contact-categories` -> `{categories: [...]}`.
nonisolated struct ContactCategoriesResponse: Codable { let categories: [ContactCategory] }

/// `POST/PUT /api/contact-categories[/:id]` (Erfolgsfall) -> `{category: {...}}`.
nonisolated struct ContactCategoryResponse: Codable { let category: ContactCategory }

/// `GET /api/contacts/:contactId/info-blocks` -> `{blocks: [...], categories: [...]}`.
struct ContactInfoBlocksResponse: Codable { let blocks: [ContactInfoBlock]; let categories: [ContactCategory] }

/// `POST/PUT /api/contacts/:contactId/info-blocks[/:blockId]` (Erfolgsfall) -> `{block: {...}}`.
struct ContactInfoBlockResponse: Codable { let block: ContactInfoBlock }

/// Themen-Verknüpfung eines Kontakts, wie sie `GET /api/contacts/:contactId`
/// unter `themeLinks` liefert (`{linkId, themeId, themeTitle}`).
struct ContactThemeLinkSummary: Codable, Equatable {
    let linkId: String
    let themeId: String
    let themeTitle: String
}

/// `GET /api/contacts/:contactId` -> `{contact, infoBlocks, categories, themeLinks}`.
struct ContactDetailResponse: Codable {
    let contact: Contact
    let infoBlocks: [ContactInfoBlock]
    let categories: [ContactCategory]
    let themeLinks: [ContactThemeLinkSummary]
}

/// `GET /api/assignments/:refType/:refId` -> `{contacts: [...], limit}` UND
/// `PUT /api/assignments/:refType/:refId` -> `{contacts: [...]}` (ohne `limit`,
/// daher optional statt non-optional, damit beide Endpunkte denselben
/// Envelope-Typ nutzen können).
struct AssignmentsResponse: Codable {
    let contacts: [AssignedContact]
    let limit: Int?
}

/// Paginierungs-Metadaten aus `GET /api/contacts/:contactId/assignments`.
struct AssignmentPage: Codable, Equatable {
    let limit: Int
    let offset: Int
    let total: Int
    let hasMore: Bool
}

/// Kennzahlen (offen/erledigt) aus `GET /api/contacts/:contactId/assignments`.
struct AssignmentCounts: Codable, Equatable {
    let open: Int
    let done: Int
}

/// `GET /api/contacts/:contactId/assignments` -> `{items, page, counts}`.
struct ContactAssignmentsResponse: Codable {
    let items: [AssignmentTarget]
    let page: AssignmentPage
    let counts: AssignmentCounts
}

// MARK: - Users

struct AppUser: Codable, Equatable {
    let id: String
    let username: String
    let role: String
    var isAdmin: Bool { role == "admin" }
}

struct AdminUser: Identifiable, Codable {
    let id: String
    let username: String
    let role: String
    let created_at: String
    var isAdmin: Bool { role == "admin" }
}

// MARK: - Date helpers

func todayString() -> Substring { ISO8601DateFormatter().string(from: Date()).prefix(10) }

func parseFlexDate(_ s: String) -> Date? {
    guard !s.isEmpty else { return nil }
    for fmt in ["yyyy-MM-dd'T'HH:mm:ss.SSSZ", "yyyy-MM-dd'T'HH:mm:ssZ",
                "yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd"] {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = fmt
        if let d = f.date(from: s) { return d }
    }
    return nil
}

func formatDateOnly(_ s: String) -> String {
    let parts = s.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return s }
    guard let d = Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    else { return s }
    let f = DateFormatter(); f.dateStyle = .medium; f.locale = Locale(identifier: "de_DE")
    return f.string(from: d)
}

func toAPIDate(_ date: Date, dateOnly: Bool = false) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.dateFormat = dateOnly ? "yyyy-MM-dd" : "yyyy-MM-dd'T'HH:mm"
    return f.string(from: date)
}

struct OKResponse: Codable { let ok: Bool? }

// MARK: - v1.1 Phase 2: Stack-Layer

struct StackFrame: Identifiable, Codable, Equatable {
    let id: String
    let ref_type: String
    let ref_id: String
    let title: String
    let ref_exists: Bool?
    let next_step_note: String
    let pushed_at: String
    let popped_at: String?
    let parent_frame_id: String?
    let pop_resolution: String?
    let age_seconds: Int

    var ageFormatted: String {
        let s = age_seconds
        if s < 60 { return "\(s)s" }
        let m = s / 60
        if m < 60 { return "\(m) min" }
        let h = m / 60, rm = m % 60
        return rm > 0 ? "\(h)h \(rm)min" : "\(h)h"
    }
}

struct StackResponse:        Codable { let frames: [StackFrame]; let depth: Int }
struct StackPushResponse:    Codable { let frame: StackFrame; let depth: Int; let depth_warning: Bool }
struct StackPopAppliedFlags: Codable {
    let topicDone: Bool?; let todoDone: Bool?
    let snoozedUntil: String?; let resultSaved: Bool?
}
struct StackPopResponse: Codable {
    let frame: StackFrame; let next_active: StackFrame?
    let applied: StackPopAppliedFlags?; let drift_warning: Bool
}
struct StackHistoryResponse: Codable { let frames: [StackFrame]; let count: Int }

// MARK: - v1.1: AI Settings

struct AIFeatures: Codable, Equatable {
    var brief: Bool; var capture: Bool; var result_draft: Bool; var reentry: Bool
    var theme_tagging: Bool; var digest: Bool; var cross_meeting: Bool; var drift: Bool
    // Optional (nicht non-optional!): ältere Server-Stände kennen dieses Feld noch nicht —
    // ein non-optionales Feld würde die Dekodierung der gesamten AISettings-Response brechen.
    var link_summary: Bool?
    var linkSummaryOn: Bool { link_summary ?? false }
    // Redesign Todo/Task-Übersicht (Arbeitspaket A1): KI-Zusammenfassungen für
    // Fortschritt/Beschreibung, siehe Vertrag ("ai_settings.features_enabled bekommt
    // zwei neue optionale Boolean-Schlüssel ... Default aus"). Ebenfalls optional
    // (gleiches Muster wie `link_summary`), damit ältere Server-Stände ohne diese
    // Schlüssel die Dekodierung nicht brechen.
    var progress_summary: Bool?
    var description_summary: Bool?
    var next_step_proposal: Bool? = nil
    var progressSummaryOn: Bool { progress_summary ?? false }
    var descriptionSummaryOn: Bool { description_summary ?? false }
    var nextStepProposalOn: Bool { next_step_proposal ?? false }
    static let defaults = AIFeatures(brief: true, capture: true, result_draft: true,
                                     reentry: true, theme_tagging: false, digest: false,
                                     cross_meeting: false, drift: false, link_summary: false,
                                     progress_summary: false, description_summary: false)
}

struct AISettings: Codable, Equatable {
    var provider: String; var model: String
    var api_key_last4: String
    var azure_endpoint: String; var azure_api_version: String
    var features_enabled: AIFeatures
    var max_monthly_cost_cents: Int
    var confirm_threshold_cents: Int
    var globally_disabled: Bool
    var drift_days: Int?
    var theme_tag_threshold: Double?
    var weekly_digest_enabled: Bool?
    var weekly_digest_dow: Int?
    var weekly_digest_hour: Int?
    var configured: Bool

    var isActive: Bool { configured && !globally_disabled }
}

// MARK: - v1.1: AI feature payloads

struct BriefContent: Codable, Equatable {
    let talking_points: [String]
    let open_issues: [String]
    let history: String
}
struct BriefResponse: Codable { let artifact_id: String; let content: BriefContent; let cost_cents: Int }

struct CaptureNewTopic: Codable, Equatable, Identifiable {
    var id: String { title + "|" + (description ?? "") }
    let title: String; let description: String?
    let suggested_meeting_id: String?
}
struct CaptureTopicResult: Codable, Equatable, Identifiable {
    var id: String { topic_id }
    let topic_id: String; let result: String
}
struct CaptureNewTodo: Codable, Equatable, Identifiable {
    var id: String { title + "|" + (description ?? "") }
    let title: String; let description: String?
}
struct CaptureThemeLink: Codable, Equatable {
    let ref_type: String; let ref_id: String; let theme_id: String
}
struct CaptureSuggestions: Codable, Equatable {
    var new_topics: [CaptureNewTopic]
    var topic_results: [CaptureTopicResult]
    var new_todos: [CaptureNewTodo]
    var theme_links: [CaptureThemeLink]
}
struct CaptureResponse: Codable { let suggestions: CaptureSuggestions; let cost_cents: Int }

struct ResultDraftResponse: Codable { let draft: String; let cost_cents: Int }

struct ReentryContent: Codable { let summary: String }
struct ReentryResponse: Codable {
    let artifact_id: String; let content: ReentryContent; let cost_cents: Int
}

struct ThemeSuggestion: Codable, Equatable, Identifiable {
    var id: String { theme_id }
    let theme_id: String; let theme_title: String
    let confidence: Double; let existing: Bool?
}
struct ThemeSuggestionsResponse: Codable {
    let suggestions: [ThemeSuggestion]; let cost_cents: Int?; let note: String?
}

struct DigestContent: Codable, Equatable {
    let summary: String; let highlights: [String]?; let focus_next: [String]?
}
struct DigestResponse: Codable {
    let artifact_id: String?; let content: DigestContent
    let week: String?; let cached: Bool?; let cost_cents: Int?
}
struct DigestArchiveEntry: Codable, Identifiable {
    var id: String { artifact_id }
    let artifact_id: String; let week: String
    let model: String?; let created_at: String; let content: DigestContent
}
struct DigestArchiveResponse: Codable { let entries: [DigestArchiveEntry] }

struct CMIMatch: Codable, Equatable, Identifiable {
    var id: String { this_topic_id + "|" + other_topic_id }
    let this_topic_id: String; let this_topic_title: String
    let other_topic_id: String; let other_topic_title: String
    let other_meeting: String
    let confidence: Double; let reason: String
}
struct CMIContent:  Codable, Equatable { let matches: [CMIMatch] }
struct CMIResponse: Codable {
    let artifact_id: String?; let content: CMIContent; let cost_cents: Int?
}

struct DriftItem: Codable, Equatable, Identifiable {
    var id: String { topic_id }
    let topic_id: String; let title: String
    let meeting_id: String; let meeting_title: String
    let days_idle: Int
}
struct DriftResponse: Codable { let drifted: [DriftItem]; let drift_days: Int }

struct AIUsageEntry: Codable, Identifiable {
    var id: String { feature }
    let feature: String; let cost_cents: Int; let tokens: Int; let calls: Int
}
struct AIUsageResponse: Codable {
    let period: String; let since: String?
    let total_cost_cents: Int; let entries: [AIUsageEntry]
}

// MARK: - v1.1: AI link summary

struct LinkFetchResponse: Codable {
    let page_token: String
    let title: String?
    let final_url: String
    let lang: String?
    let text_chars: Int?
    let truncated: Bool?
}
struct LinkSummaryResponse: Codable {
    let summary: String
    let length: String
    let truncated: Bool
    let cost_cents: Int
}

struct AIErrorDetail: Codable {
    let estimated_cost_cents: Int?; let threshold_cents: Int?
    let spent_cents: Int?; let limit_cents: Int?; let estimated_cents: Int?
}
struct AIErrorBody: Codable {
    let error: String; let code: String?; let detail: AIErrorDetail?
}

// MARK: - v2.2: Archiv (Meetings archivieren statt löschen, Paket A1)
// Server-Vertrag (bereits gemergt, siehe Paket B1-B3): GET/POST/DELETE /api/archive/meeting/:id[...]

struct ArchivedMeetingListItem: Identifiable, Decodable, Equatable {
    let id: String
    let title: String
    let description: String
    let color: String
    let participants: [String]
    let nextDate: String
    let createdAt: String
    let archivedAt: String
    let topicCount: Int
    let openTopicCount: Int
}

struct ArchiveListResponse: Decodable {
    let items: [ArchivedMeetingListItem]
    let total: Int
    let limit: Int
    let offset: Int
}

struct ArchiveImpact: Decodable {
    let topics, progressEntries, attachments, themeLinks, stackFrames, aiArtifacts: Int
    let attachmentBytes: Int
}

struct ArchiveStackConflict: Decodable, Equatable {
    let frameId, topicId, topicTitle, nextStepNote, pushedAt: String
}

struct ArchiveConflicts: Decodable {
    let openFrames: [ArchiveStackConflict]
}

struct ArchivePreflight: Decodable {
    let archived: Bool
    let archivedAt: String?
    let impact: ArchiveImpact
    let conflicts: ArchiveConflicts
}
