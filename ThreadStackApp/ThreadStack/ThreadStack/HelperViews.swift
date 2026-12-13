import SwiftUI

// MARK: - Complete Sheet (Topic)

struct CompleteSheet: View {
    let meetingId: String
    let topicId: String
    /// Verlinkungskonzept: Geltungsbereich (Standard `.here` = Verhalten wie bisher) und
    /// `linkInfo` fuer die Kontextzeile "Gilt für" (UX S5).
    var scope: LinkScope = .here
    var linkInfo: LinkInfo? = nil
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) var dismiss
    @State private var result = ""
    @State private var resultDate = Date()
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                LinkScopeContextSection(scope: scope, linkInfo: linkInfo)
                Section("Ergebnis") {
                    TextEditor(text: $result).frame(minHeight: 80)
                }
                Section("Datum") {
                    DatePicker("Erledigt am", selection: $resultDate, displayedComponents: .date)
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle("Als erledigt markieren")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Erledigt") { save() }.disabled(loading)
                }
            }
        }
    }

    private func save() {
        loading = true
        let fmt = ISO8601DateFormatter(); fmt.formatOptions = [.withFullDate]
        Task {
            do {
                let toastsBefore = state.toastQueue.count
                try await state.completeTopic(meetingId: meetingId, id: topicId,
                                              result: result,
                                              resultDate: fmt.string(from: resultDate),
                                              scope: scope)
                LinkScopeContextSection.showDoneToast(state: state, scope: scope, linkInfo: linkInfo,
                                                      toastsBefore: toastsBefore)
                dismiss()
            } catch {
                self.error = LinkUILogic.errorMessage(error, action: .complete)
                loading = false
            }
        }
    }
}

/// "Gilt für: ..." (UX S5) - gemeinsam von `CompleteSheet` (Thema) und `TodoCompleteSheet` genutzt.
/// Liefert nichts, wenn das Item nicht verknuepft ist (Verhalten wie bisher).
struct LinkScopeContextSection: View {
    let scope: LinkScope
    let linkInfo: LinkInfo?

    /// Link-Toast nach dem Erledigen (Momentum-Toast hat Vorrang: kam ein Toast dazu, entfaellt er).
    @MainActor static func showDoneToast(state: AppState, scope: LinkScope, linkInfo: LinkInfo?, toastsBefore: Int) {
        guard state.supportsLinking,
              LinkUILogic.showsLinkToast(toastCountBefore: toastsBefore, toastCountAfter: state.toastQueue.count),
              let toast = LinkLogic.doneToast(scope: scope, linkInfo: linkInfo) else { return }
        state.showToast(toast)
    }

    var body: some View {
        if let line = LinkUILogic.scopeContextLine(scope: scope, linkInfo: linkInfo) {
            Section {
                Text(line).accessibilityAddTraits(.isStaticText)
                if let hint = LinkUILogic.everywhereResultHint(scope: scope, linkInfo: linkInfo) {
                    Text(hint).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}

// MARK: - Link Item Sheet (Verlinken; ersetzt ShareTopicSheet in-place)

/// Verlinken-Sheet fuer Thema UND ToDo (Zielauswahl inkl. "Meine ToDos", Art-Wahl, Privat-Hinweis).
/// Die EINE Komponente fuer alle Verlinken-Faelle (frueher `ShareTopicSheet`, K3).
/// Alter Server (`!supportsLinking`): Legacy-Modus wie bisher - nur Meeting-Ziele ohne Art-Wahl,
/// Titel "Thema teilen", `shareTopic`.
struct LinkItemSheet: View {
    let ref: ItemRef
    let title: String
    var linkInfo: LinkInfo? = nil
    var isPrivate: Bool = false
    /// Nur Legacy-Modus (alter Server): Meeting des Themas.
    var legacyMeetingId: String? = nil
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) var dismiss
    @State private var target: LinkTarget?
    @State private var mode: LinkMode?
    @State private var privateConfirmed = false
    @State private var forcePrivateNotice = false
    @State private var loading = false
    @State private var error: String?

    private var supportsLinking: Bool { state.supportsLinking }

    private var options: [LinkTargetOption] {
        if supportsLinking { return LinkLogic.targetOptions(linkInfo: linkInfo, meetings: state.meetings) }
        // Legacy: nur andere, nicht archivierte Meetings (wie bisher).
        return state.meetings.filter { $0.id != legacyMeetingId && !$0.isArchived }.map {
            LinkTargetOption(target: .meeting($0.id), title: $0.title, color: $0.color, availability: .available)
        }
    }

    private var selectedOption: LinkTargetOption? { options.first { $0.target == target } }
    private var allTaken: Bool { !options.contains { $0.isSelectable } }

    private var needsPrivate: Bool {
        supportsLinking && (forcePrivateNotice
            || LinkUILogic.needsPrivateConfirmation(isPrivate: isPrivate, target: target))
    }

    private var canSubmit: Bool {
        if !supportsLinking { return target != nil && !loading }
        return LinkUILogic.canSubmitLink(target: target, mode: mode, needsPrivate: needsPrivate,
                                         privateConfirmed: privateConfirmed, loading: loading)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(LinkUILogic.sheetIntro(title: title))
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if supportsLinking && !allTaken {
                    Section(LinkUILogic.sheetModeHeader) {
                        modeRow(.copy)
                        modeRow(.linked)
                    }
                }
                Section(supportsLinking ? LinkUILogic.sheetTargetHeader : "Meeting auswählen") {
                    if allTaken {
                        Text(supportsLinking ? LinkLogic.allPlacesTakenText : "Keine anderen Meetings vorhanden.")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(options, id: \.target) { o in targetRow(o) }
                    }
                }
                if supportsLinking && !allTaken {
                    if needsPrivate {
                        Section {
                            Label(LinkUILogic.privateNotice(refType: ref.refType,
                                                            targetTitle: selectedOption?.title ?? ""),
                                  systemImage: "exclamationmark.triangle")
                                .font(.footnote)
                            Toggle(LinkUILogic.sheetPrivateToggle, isOn: $privateConfirmed)
                        }
                    }
                }
                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.red).font(.footnote)
                            .accessibilityAddTraits(.isStaticText)
                    }
                }
            }
            .navigationTitle(LinkUILogic.sheetTitle(refType: ref.refType, supportsLinking: supportsLinking))
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LinkLogic.cancelButton) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if loading {
                        ProgressView()
                    } else {
                        Button(LinkUILogic.sheetSubmitLabel(supportsLinking: supportsLinking)) { submit() }
                            .disabled(!canSubmit)
                    }
                }
            }
        }
    }

    private func targetRow(_ o: LinkTargetOption) -> some View {
        Button { target = o.target; error = nil } label: {
            MeetingSelectionRow(title: o.title, colorHex: o.color,
                                systemImage: o.target == .todos ? "checklist" : nil,
                                isSelected: target == o.target, note: o.availability.label)
        }
        .disabled(!o.isSelectable)
        .accessibilityLabel(LinkUILogic.targetAccessibilityLabel(o))
        .accessibilityHint(o.isSelectable ? LinkUILogic.accessibilityHintSelect : "")
        .accessibilityAddTraits(target == o.target ? .isSelected : [])
    }

    private func modeRow(_ m: LinkMode) -> some View {
        Button { mode = m; error = nil } label: {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(LinkUILogic.modeTitle(m)).foregroundStyle(.primary)
                    Text(LinkUILogic.modeDescription(m)).font(.footnote).foregroundStyle(.secondary)
                    if m == .copy {
                        Text(LinkUILogic.copyDetails)
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if mode == m {
                    Image(systemName: "checkmark").foregroundStyle(DS.accent).accessibilityHidden(true)
                }
            }
            .contentShape(Rectangle())
        }
        .accessibilityHint(LinkUILogic.accessibilityHintSelect)
        .accessibilityAddTraits(mode == m ? .isSelected : [])
    }

    private func submit() {
        guard let target, canSubmit else { return }
        let targetTitle = selectedOption?.title ?? ""
        let confirm = needsPrivate && privateConfirmed
        loading = true
        error = nil
        Task {
            do {
                if supportsLinking, let mode {
                    _ = try await state.linkItem(ref, mode: mode, target: target, confirmPrivate: confirm)
                    state.showToast(LinkUILogic.linkSuccessToast(refType: ref.refType, mode: mode,
                                                                 targetTitle: targetTitle))
                } else if case .meeting(let targetMeetingId) = target, let legacyMeetingId {
                    try await state.shareTopic(meetingId: legacyMeetingId, id: ref.refId,
                                               targetMeetingId: targetMeetingId)
                }
                dismiss()
            } catch {
                if let e = error as? LinkAPIError, e.requiresPrivateConfirmation { forcePrivateNotice = true }
                LinkItemExecutor.handle(error, action: .link, targetName: targetTitle, state: state) { self.error = $0 }
                loading = false
            }
        }
    }
}

// MARK: - Move Item Sheet

enum MoveItemType {
    case topic(meetingId: String, id: String)
    case todo(id: String)
}

/// Gemeinsame Zeile fuer Meeting-Auswahllisten (MoveItemSheet, PendingMeetingPickerSheet,
/// LinkItemSheet): Farbpunkt (oder Symbol, z.B. "Meine ToDos"), Titel, optionaler Zusatz
/// ("aktuell", "bereits vorhanden"), Checkmark bei Auswahl.
struct MeetingSelectionRow: View {
    let title: String
    var colorHex: String? = nil
    var systemImage: String? = nil
    var isSelected: Bool = false
    var note: String? = nil

    init(meeting: Meeting, isSelected: Bool = false, isCurrent: Bool = false) {
        self.init(title: meeting.title, colorHex: meeting.color, isSelected: isSelected,
                  note: isCurrent ? "aktuell" : nil)
    }

    init(title: String, colorHex: String? = nil, systemImage: String? = nil,
         isSelected: Bool = false, note: String? = nil) {
        self.title = title; self.colorHex = colorHex; self.systemImage = systemImage
        self.isSelected = isSelected; self.note = note
    }

    var body: some View {
        HStack {
            if let systemImage {
                Image(systemName: systemImage).font(.system(size: 11)).foregroundStyle(DS.accent)
                    .accessibilityHidden(true)
            } else {
                Circle().fill(Color(hex: colorHex ?? "")).frame(width: 8, height: 8).accessibilityHidden(true)
            }
            Text(title).foregroundStyle(.primary)
            if let note { Text(note).font(.caption).foregroundStyle(.secondary) }
            Spacer()
            if isSelected {
                Image(systemName: "checkmark").foregroundStyle(DS.accent).accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }
}

/// Reine Entscheidungslogik des Verschieben-Sheets (testbar).
enum MoveItemLogic {
    /// Privat-Hinweis gdw. privates ToDo UND ein Ziel-Meeting ist gewaehlt.
    static func needsPrivateConfirmation(isPrivate: Bool, selectedMeetingId: String) -> Bool {
        LinkUILogic.needsPrivateConfirmation(isPrivate: isPrivate,
                                             target: selectedMeetingId.isEmpty ? nil : .meeting(selectedMeetingId))
    }

    static func canSubmit(loading: Bool, needsTarget: Bool, selectedMeetingId: String,
                          needsPrivate: Bool, privateConfirmed: Bool) -> Bool {
        guard !loading else { return false }
        if needsTarget && selectedMeetingId.isEmpty { return false }
        return !needsPrivate || privateConfirmed
    }
}

struct MoveItemSheet: View {
    let type: MoveItemType
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) var dismiss
    @State private var toMeeting = true
    @State private var selectedMeetingId = ""
    @State private var loading = false
    @State private var error: String?
    @State private var privateConfirmed = false
    @State private var forcePrivateNotice = false

    private var isTodo: Bool { if case .todo = type { return true }; return false }

    /// Privates ToDo -> Meeting macht es dort sichtbar: Hinweis + Pflicht-Bestaetigung
    /// (gleiche Bausteine wie das Verlinken-Sheet, LinkUILogic).
    private var todoIsPrivate: Bool {
        guard case .todo(let id) = type else { return false }
        return state.todos.first { $0.id == id }?.isPrivate == true
    }

    private var needsPrivate: Bool {
        isTodo && MoveItemLogic.needsPrivateConfirmation(isPrivate: todoIsPrivate || forcePrivateNotice,
                                                         selectedMeetingId: selectedMeetingId)
    }

    private var selectedMeetingTitle: String {
        state.meetings.first { $0.id == selectedMeetingId }?.title ?? ""
    }

    private var otherMeetings: [Meeting] {
        switch type {
        case .topic(let mid, _): return state.meetings.filter { $0.id != mid }
        case .todo:              return state.meetings
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if !isTodo {
                    Section {
                        Picker("Ziel", selection: $toMeeting) {
                            Text("Anderes Meeting").tag(true)
                            Text(LinkLogic.todosLabel).tag(false)
                        }.pickerStyle(.segmented)
                    }
                }

                if isTodo || toMeeting {
                    Section("Meeting auswählen") {
                        if otherMeetings.isEmpty {
                            Text("Keine Meetings vorhanden.").foregroundStyle(.secondary)
                        } else {
                            ForEach(otherMeetings) { m in
                                Button {
                                    selectedMeetingId = m.id
                                    privateConfirmed = false
                                } label: {
                                    MeetingSelectionRow(meeting: m, isSelected: selectedMeetingId == m.id)
                                }
                            }
                        }
                    }
                }

                if needsPrivate {
                    Section {
                        Label(LinkUILogic.privateNotice(refType: .todo, targetTitle: selectedMeetingTitle),
                              systemImage: "exclamationmark.triangle")
                            .font(.footnote)
                        Toggle(LinkUILogic.sheetPrivateToggle, isOn: $privateConfirmed)
                    }
                }

                if let error { Section { Text(error).foregroundStyle(.red).font(.footnote) } }
            }
            .navigationTitle("Verschieben")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Verschieben") { move() }
                        .disabled(!MoveItemLogic.canSubmit(loading: loading, needsTarget: isTodo || toMeeting,
                                                           selectedMeetingId: selectedMeetingId,
                                                           needsPrivate: needsPrivate,
                                                           privateConfirmed: privateConfirmed))
                }
            }
        }
    }

    private func move() {
        loading = true
        Task {
            do {
                switch type {
                case .topic(let mid, let id):
                    let target: String? = toMeeting ? selectedMeetingId : nil
                    try await state.moveTopic(meetingId: mid, id: id, targetMeetingId: target)
                case .todo(let id):
                    try await state.moveTodo(id: id, targetMeetingId: selectedMeetingId,
                                             confirmPrivate: needsPrivate && privateConfirmed)
                }
                dismiss()
            } catch {
                if let e = error as? LinkAPIError, e.requiresPrivateConfirmation {
                    // Server verlangt Bestaetigung (z.B. veralteter Stand): Hinweis erneut zeigen.
                    forcePrivateNotice = true
                    privateConfirmed = false
                }
                self.error = (error is LinkAPIError)
                    ? LinkUILogic.errorMessage(error, action: .link, targetName: selectedMeetingTitle)
                    : error.localizedDescription
                loading = false
            }
        }
    }
}

// MARK: - Theme Link Sheet

struct ThemeLinkSheet: View {
    let refType: String
    let refId: String
    let title: String
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) var dismiss
    @State private var error: String?

    private var linked:    [(theme: Theme, link: ThemeLink)] { state.themeLinks(for: refId) }
    private var linkedIds: Set<String> { Set(linked.map(\.theme.id)) }
    private var unlinked:  [Theme]    { state.themes.filter { !linkedIds.contains($0.id) } }

    var body: some View {
        NavigationStack {
            List {
                if !linked.isEmpty {
                    Section("Zugewiesen") {
                        ForEach(linked, id: \.link.id) { tl in
                            HStack {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                                Text(tl.theme.title)
                                Spacer()
                                Button { remove(linkId: tl.link.id) } label: {
                                    Image(systemName: "minus.circle").foregroundStyle(.red)
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                }
                if !unlinked.isEmpty {
                    Section("Hinzufügen") {
                        ForEach(unlinked) { theme in
                            Button { add(themeId: theme.id) } label: {
                                HStack {
                                    Image(systemName: "plus.circle").foregroundStyle(DS.accent)
                                    Text(theme.title).foregroundStyle(.primary)
                                }
                            }
                        }
                    }
                }
                if state.themes.isEmpty {
                    Section { Text("Noch keine Topics vorhanden.").foregroundStyle(.secondary) }
                }
                if let error { Section { Text(error).foregroundStyle(.red).font(.footnote) } }
            }
            .navigationTitle(title)
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Fertig") { dismiss() } }
            }
        }
    }

    private func add(themeId: String) {
        Task {
            do { try await state.addThemeLink(themeId: themeId, refType: refType, refId: refId) }
            catch { self.error = error.localizedDescription }
        }
    }

    private func remove(linkId: String) {
        Task {
            do { try await state.removeThemeLink(id: linkId) }
            catch { self.error = error.localizedDescription }
        }
    }
}

// MARK: - Snooze Sheet

struct SnoozeSheet: View {
    let onSnooze: (String) -> Void
    let onWake: (() -> Void)?
    @Environment(\.dismiss) var dismiss
    @State private var date = Date().addingTimeInterval(7 * 86400)

    var body: some View {
        NavigationStack {
            Form {
                if onWake != nil {
                    Section {
                        Button(role: .destructive) { onWake?(); dismiss() } label: {
                            Label("Jetzt aufwecken", systemImage: "sun.max")
                        }
                    }
                }
                Section("Schlafen bis") {
                    DatePicker("Datum", selection: $date, in: Date()..., displayedComponents: .date)
                        .datePickerStyle(.graphical)
                }
            }
            .navigationTitle(onWake != nil ? "Schlaf-Einstellungen" : "Schlafen legen")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Schlafen") {
                        let fmt = ISO8601DateFormatter(); fmt.formatOptions = [.withFullDate]
                        onSnooze(fmt.string(from: date))
                        dismiss()
                    }
                }
            }
        }
    }
}

// MARK: - Meeting Form View

struct MeetingFormView: View {
    var meeting: Meeting? = nil
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) var dismiss
    @State private var title = ""
    @State private var description = ""
    @State private var participants = ""
    @State private var color = "#6366f1"
    @State private var nextDate = ""
    @State private var isRecurring = false
    @State private var recurrencePattern = "weekly"
    @State private var loading = false
    @State private var error: String?

    private let colors  = ["#6366f1","#8b5cf6","#ec4899","#f97316","#22c55e","#06b6d4","#f59e0b","#64748b"]
    private let patterns = [("weekly","Wöchentlich"),("biweekly","Zweiwöchentlich"),("monthly","Monatlich")]

    var body: some View {
        NavigationStack {
            Form {
                Section("Titel") { TextField("Titel", text: $title) }
                Section("Beschreibung") {
                    TextField("Optional", text: $description, axis: .vertical).lineLimit(3...)
                }
                Section("Teilnehmer") {
                    TextField("Kommagetrennt", text: $participants, axis: .vertical).lineLimit(2...)
                }
                Section("Farbe") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 8), spacing: 8) {
                        ForEach(colors, id: \.self) { c in
                            Circle().fill(Color(hex: c)).frame(width: 28, height: 28)
                                .overlay {
                                    if c == color {
                                        Image(systemName: "checkmark")
                                            .font(.caption2.weight(.bold)).foregroundStyle(.white)
                                    }
                                }
                                .onTapGesture { color = c }
                        }
                    }.padding(.vertical, 4)
                }
                Section("Nächster Termin") {
                    TextField("JJJJ-MM-TT", text: $nextDate).numberKeyboard()
                }
                Section {
                    Toggle("Wiederkehrend", isOn: $isRecurring)
                    if isRecurring {
                        Picker("Muster", selection: $recurrencePattern) {
                            ForEach(patterns, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                }
                if let error { Section { Text(error).foregroundStyle(.red).font(.footnote) } }
            }
            .navigationTitle(meeting == nil ? "Neues Meeting" : "Meeting bearbeiten")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Speichern") { save() }.disabled(title.isEmpty || loading)
                }
            }
            .onAppear { populate() }
        }
    }

    private func populate() {
        guard let m = meeting else { return }
        title = m.title; description = m.description
        participants = m.participants.joined(separator: ", ")
        color = m.color; nextDate = m.nextDate
        isRecurring = m.isRecurring; recurrencePattern = m.recurrencePattern
    }

    private func save() {
        loading = true
        let parts = participants.split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        Task {
            do {
                if let m = meeting {
                    try await state.updateMeeting(
                        id: m.id, title: title, description: description,
                        participants: parts, color: color, nextDate: nextDate,
                        isRecurring: isRecurring, recurrencePattern: recurrencePattern)
                } else {
                    try await state.createMeeting(
                        title: title, description: description,
                        participants: parts, color: color, nextDate: nextDate,
                        isRecurring: isRecurring, recurrencePattern: recurrencePattern)
                }
                dismiss()
            } catch { self.error = error.localizedDescription; loading = false }
        }
    }
}
