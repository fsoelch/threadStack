import SwiftUI

/// Reine, von SwiftUI entkoppelte Entscheidungslogik für `TopicFormView.save()`:
/// sobald für das aktuell bearbeitete Thema bereits eine Server-ID bekannt ist
/// — entweder weil ein bestehendes Thema bearbeitet wird ODER weil ein
/// vorheriger Speicherversuch im Anlegen-Modus das Thema bereits erfolgreich
/// angelegt hat (nur der anschliessende, optionale Zwischenstand-Commit ist
/// danach fehlgeschlagen, siehe `createdId`) — MUSS der nächste
/// Speicherversuch ein Update sein, niemals ein zweites Create (sonst
/// Duplikat, Security Review, Mittel: Fund 1).
enum TopicSaveTarget: Equatable {
    case create
    case update(id: String)

    static func resolve(existingTopicId: String?, createdId: String?) -> TopicSaveTarget {
        if let existingTopicId { return .update(id: existingTopicId) }
        if let createdId { return .update(id: createdId) }
        return .create
    }
}

/// Reine Logik für die einklappbare "Weitere Details"-Gruppe (Schlafen bis +
/// Aufwach-Uhrzeit) — siehe `TodoFormDetailsSummary` (analoges Muster für
/// `TodoFormView`), hier auf die für Themen relevanten Felder reduziert.
enum TopicFormDetailsSummary {
    /// Verlinkungskonzept (K8): Faelligkeit/Privat gibt es auch an Themen - gleiche Kurzfassung
    /// wie `TodoFormDetailsSummary` (die neuen Parameter haben Defaults, Altaufrufe bleiben gueltig).
    static func summaryText(hasSnooze: Bool, snoozeDateText: String,
                            hasDueDate: Bool = false, dueDateText: String = "",
                            isPrivate: Bool = false) -> String? {
        var parts: [String] = []
        if hasDueDate { parts.append("Fällig am \(dueDateText)") }
        if hasSnooze { parts.append("Schlafen bis \(snoozeDateText)") }
        if isPrivate { parts.append("Privat") }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    static func isExpandedByDefault(hasSnooze: Bool, hasDueDate: Bool = false, isPrivate: Bool = false) -> Bool {
        hasSnooze || hasDueDate || isPrivate
    }

    static func shortGermanDate(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "de_DE")
        f.dateFormat = "d.M."
        return f.string(from: date)
    }
}

struct TopicFormView: View {
    let meetingId: String
    var topic: Topic? = nil
    @EnvironmentObject var state: AppState
    @EnvironmentObject var progressStore: ProgressStore // Fortschrittsverlauf-Zugriff
    @EnvironmentObject var offline: OfflineStatusStore
    @Environment(\.dismiss) var dismiss
    @State private var discardRequest: OfflineDiscardRequest?
    @State private var title = ""
    /// Rich-Text-HTML der Beschreibung (siehe `DescriptionReadView`/
    /// `DescriptionEditorSheet`) — bewusst NICHT mehr Klartext (siehe
    /// zentrale Bug-Behebung dieses Pakets in `TodoFormView.swift`).
    @State private var description = ""
    @State private var showDescriptionEditor = false
    /// Nur im Anlegen-Modus verwendet: die Beschreibung ist dort sofort
    /// editierbar (kein Stift-Klick nötig, siehe UX-Vorgabe).
    @StateObject private var createDescriptionController = KnowledgeEditorController()
    @State private var createDescriptionContentLoaded = false
    @State private var isTodo = false
    // Verlinkungskonzept (K8): Faelligkeit/Privat auch an Themen (nur mit `supportsLinking`).
    @State private var duePrivate = DueAndPrivateValue()
    @State private var hasSnooze = false
    @State private var snoozeDate = Date()
    @State private var snoozeHasTime = false
    @State private var detailsExpanded = false
    @State private var loading = false
    @State private var error: String?
    // Immer sichtbare Eingabe für einen neuen Zwischenstand (Paket A1),
    // direkt unter der Beschreibung eingebettet (Paket A2 dieser
    // Nachbesserung). Ersetzt den bisherigen "Wo stehe ich gerade?"-Block.
    @StateObject private var progressComposer = ProgressEntryComposer()
    @FocusState private var progressComposerFocused: Bool
    @State private var showDiscardConfirm = false
    // Wird gesetzt, sobald save() im Anlegen-Modus erfolgreich ein neues
    // Thema erzeugt hat — auch wenn der anschliessende, optionale
    // Zwischenstand-Commit fehlschlaegt und das Sheet deshalb offen bleibt.
    // Ein erneuter Klick auf "Speichern" muss dann als Update auf dieses
    // bereits angelegte Thema laufen statt erneut createTopicReturning
    // aufzurufen (das wuerde sonst ein Duplikat anlegen).
    @State private var createdId: String?
    // Arbeitspaket A1 ("Erweiterung Ansprechpartner-Konzept"): Zuständigkeit
    // (Ansprechpartner) — Feature-Parität zu `TodoFormView` (siehe dortiger
    // Kommentar, identisches Verhalten). Anzeige/Auswahl-UI ist in
    // `ContactAssignmentSection` ausgelagert (siehe
    // `ContactAssignmentPickerSheet.swift`, gemeinsam mit `TodoFormView`
    // genutzt — Code-Review Fund 2, CLAUDE.md "Wiederverwendung vor
    // Neuentwicklung").
    @State private var contactIds: Set<String> = []
    // Blocker-Fix (Code-Review): siehe `TodoFormView` (identisches Verhalten,
    // Feature-Parität) — nur nach erfolgreichem Laden ODER aktiver
    // Nutzerbestätigung im Picker-Sheet `true`; `save()` committet
    // `setAssignments` nur dann.
    @State private var assignmentsLoaded = false
    @State private var assignmentsLoadError: String?
    // Hoch-Fund (Code-Review, Fall c): siehe `TodoFormView` (identisches
    // Verhalten, Feature-Parität).
    @State private var userConfirmedSelection = false

    private var detailsSummaryText: String? {
        TopicFormDetailsSummary.summaryText(
            hasSnooze: hasSnooze, snoozeDateText: TopicFormDetailsSummary.shortGermanDate(snoozeDate),
            hasDueDate: supportsLinking && duePrivate.hasDueDate,
            dueDateText: TopicFormDetailsSummary.shortGermanDate(duePrivate.dueDate),
            isPrivate: supportsLinking && duePrivate.isPrivate
        )
    }

    private var detailsHeaderText: String {
        if let detailsSummaryText { return "Weitere Details – \(detailsSummaryText)" }
        return "Weitere Details"
    }

    // MARK: Offline-Modus — siehe `TodoFormView` (identisches Verhalten)

    private var supportsLinking: Bool { state.supportsLinking }

    private var isLocalEntry: Bool { topic.map { OfflineGating.isLocal($0.id) } ?? false }
    private var editBlockedReason: String? {
        guard let topic else { return nil }
        return OfflineGating.editDisabledReason(id: topic.id, isOffline: offline.isOffline)
    }
    private var relationsDisabled: Bool {
        OfflineGating.relationFieldsDisabled(isOffline: offline.isOffline, entryId: topic?.id)
    }
    private var relationsHint: String? {
        OfflineGating.relationFieldsHintIfDisabled(isOffline: offline.isOffline, entryId: topic?.id)
    }

    private func discardLocalTopic(_ request: OfflineDiscardRequest) {
        Task {
            do {
                try await state.deleteTopic(meetingId: meetingId, id: request.id)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if let topic, isLocalEntry {
                    OfflineEntryFormHeader(entityId: topic.id, title: topic.title, accessibilityPrefix: "Thema")
                }
                if let editBlockedReason { OfflineFormNotice(text: editBlockedReason) }
                Section("Titel") {
                    TextField("Thema eingeben", text: $title)
                }
                Section {
                    descriptionSection
                }
                // Nur im Bearbeiten-Modus sichtbar, analog zu `TodoFormView`
                // (Feature-Parität): beim Neuanlegen gibt es noch keinen
                // Fortschritt zu zeigen, das Thema existiert ja gerade erst.
                if topic != nil {
                    Section("Fortschritt") {
                        progressSection
                    }
                }
                if !supportsLinking {
                    // Alter Server: Verhalten wie bisher. Mit Verlinkungskonzept entfaellt der
                    // Toggle (A-ARCH-9; stattdessen "Verlinken" im Menue, Faelligkeit unter "Weitere Details").
                    Section {
                        Toggle("Als Todo markieren", isOn: $isTodo)
                    }
                }
                // Positionierung vereinheitlicht mit `TodoFormView`: immer
                // direkt vor "Weitere Details" (Code-Review Fund 2).
                Section("Ansprechpartner") {
                    ContactAssignmentSection(
                        refType: "topic", refId: topic?.id, selection: $contactIds,
                        loaded: $assignmentsLoaded, userConfirmedSelection: $userConfirmedSelection,
                        loadError: assignmentsLoadError,
                        onRetryLoad: { Task { await loadContactAssignments() } },
                        disabledHint: relationsHint
                    )
                }
                Section {
                    DisclosureGroup(isExpanded: $detailsExpanded) {
                        detailsGroupContent
                    } label: {
                        Text(detailsHeaderText)
                            .accessibilityLabel(detailsHeaderText)
                    }
                }
                if let topic, isLocalEntry {
                    // Lokales, nicht synchronisiertes Thema verwerfen (UX Screen 7).
                    Section {
                        Button(OfflineTexts.discardButton, role: .destructive) {
                            discardRequest = offline.discardRequest(forEntityId: topic.id, title: title.isEmpty ? topic.title : title)
                        }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle(topic == nil ? "Neues Thema" : "Thema bearbeiten")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Abbrechen") { handleCancelTapped() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Speichern") { save() }
                        .disabled(title.isEmpty || loading || progressComposer.isOverLimit || editBlockedReason != nil)
                }
            }
            .onAppear { populate() }
            // Verbindung zurück: bestehende Zuordnung nachladen (war offline übersprungen).
            .reloadWhenBackOnline(hasContent: assignmentsLoaded) { Task { await loadContactAssignments() } }
            .offlineDiscardDialog($discardRequest) { discardLocalTopic($0) }
            .interactiveDismissDisabled(progressComposer.isDirty)
            .confirmationDialog(
                "Zwischenstand verwerfen? Dein eingegebener Text ist noch nicht gespeichert.",
                isPresented: $showDiscardConfirm,
                titleVisibility: .visible
            ) {
                Button("Verwerfen", role: .destructive) {
                    progressComposer.discard(store: progressStore, refType: "topic", refId: topic?.id)
                    dismiss()
                }
                Button("Weiter bearbeiten", role: .cancel) {}
            }
            .sheet(isPresented: $showDescriptionEditor) {
                DescriptionEditorSheet(initialHTML: description, title: "Beschreibung bearbeiten") { newHTML in
                    description = newHTML
                }
            }
            // Blocker-Fix: am NavigationStack-Root — siehe `TodoFormView`
            // (identisches Verhalten).
            .task { await loadContactAssignments() }
        }
    }

    private func loadContactAssignments() async {
        // Offline/lokal: bestehende Zuordnung nicht ladbar -> kein Fehlerzustand, Feld ist deaktiviert.
        if topic != nil && relationsDisabled { return }
        switch await loadAssignedContactIds(state: state, refType: "topic", refId: topic?.id) {
        case .success(let ids):
            // Hoch-Fund (Code-Review, Fall c): siehe `TodoFormView`
            // (identisches Verhalten).
            if ContactAssignmentPickerLogic.shouldApplyLoadedSelection(userConfirmedSelection: userConfirmedSelection) {
                contactIds = ids
            }
            assignmentsLoaded = true
            assignmentsLoadError = nil
        case .failure(let message):
            assignmentsLoadError = message
        }
    }

    @ViewBuilder
    private var descriptionSection: some View {
        if topic == nil {
            // Neuanlage: sofort editierbar, kein Stift-Klick nötig (UX-Vorgabe).
            VStack(alignment: .leading, spacing: 6) {
                Text("Beschreibung").scaledFont(.footnote).foregroundStyle(.secondary)
                DescriptionRichTextEditor(controller: createDescriptionController)
            }
            .onChange(of: createDescriptionController.isReady) { _, ready in
                guard ready else { createDescriptionContentLoaded = false; return }
                Task {
                    await createDescriptionController.setContent("")
                    createDescriptionContentLoaded = true
                }
            }
        } else {
            DescriptionReadView(html: description) {
                showDescriptionEditor = true
            }
        }
    }

    @ViewBuilder
    private var detailsGroupContent: some View {
        if supportsLinking {
            // Gemeinsamer Baustein mit dem ToDo-Formular (K8). Faelligkeit/Privat laufen ueber
            // `updateTopic`/`createTopicReturning` (auch ueber die Offline-Outbox) - kein Sperren noetig.
            DueAndPrivateSection(value: $duePrivate,
                                 dueFootnote: "Themen mit Fälligkeit zeigen ein Fälligkeits-Badge.")
        }
        Toggle("😴 Schlafen bis", isOn: $hasSnooze)
        if hasSnooze {
            DatePicker("Wacht auf am", selection: $snoozeDate, displayedComponents: .date)
            Toggle("🕐 zu bestimmter Uhrzeit", isOn: $snoozeHasTime)
            if snoozeHasTime {
                DatePicker("Uhrzeit", selection: $snoozeDate, displayedComponents: .hourAndMinute)
            }
            Text(snoozeHasTime ? "Wacht exakt zu dieser Uhrzeit auf — mit Benachrichtigung." : "Bis zu diesem Datum ausblenden.")
                .scaledFont(.caption).foregroundStyle(.secondary)
        }
    }

    // Wird nur im Bearbeiten-Modus gerendert (siehe Section-Bedingung in
    // `body`, analog zu `TodoFormView.progressSection`): beim Neuanlegen
    // gibt es noch keinen Fortschritt zu zeigen, das Thema existiert ja
    // gerade erst.
    @ViewBuilder
    private var progressSection: some View {
        if let t = topic {
            ProgressTimelineView(refType: "topic", refId: t.id, store: progressStore, descriptionHTML: description) {
                ProgressEntryComposerView(composer: progressComposer, isFocused: $progressComposerFocused,
                                          showsOfflineQueueHint: true) {
                    Task { await commitProgressComposer(refId: t.id) }
                }
            } reentry: {
                ProgressReentryCardView(refType: "topic", refId: t.id, store: progressStore) {
                    progressComposerFocused = true
                }
            }
        }
    }

    private func commitProgressComposer(refId: String) async {
        await progressComposer.commit(store: progressStore, refType: "topic", refId: refId, hasSnooze: hasSnooze)
    }

    /// Erinnerung ueber die gemeinsame Quelle (`AppState.reminderCandidate`): plant genau einen
    /// Kandidaten bzw. storniert. Dedupe verknuepfter Items laeuft ueber `LinkLogic.notificationKey`.
    private func scheduleReminder(base: Topic, title: String, snooze: String?, due: String?, isPrivate: Bool) {
        var item = base
        item.title = title; item.snoozedUntil = snooze; item.dueDate = due; item.isPrivate = isPrivate
        if let c = AppState.reminderCandidate(topic: item, meetingId: meetingId) {
            NotificationScheduler.shared.schedule(c)
        } else {
            NotificationScheduler.shared.cancel(id: "topic-\(meetingId)-\(base.id)")
        }
    }

    private func handleCancelTapped() {
        if progressComposer.isDirty {
            showDiscardConfirm = true
        } else {
            dismiss()
        }
    }

    private func populate() {
        guard let t = topic else { return }
        title = t.title
        description = t.description
        isTodo = t.isTodo
        duePrivate = DueAndPrivateValue(dueString: t.dueDate, isPrivate: t.isPrivate)
        if let s = t.snoozedUntil, !s.isEmpty {
            if s.count > 10, let d = parseFlexDate(s) {
                hasSnooze = true; snoozeDate = d; snoozeHasTime = true
            } else if let d = Self.parseDate(s) {
                hasSnooze = true; snoozeDate = d
            }
        }
        detailsExpanded = TopicFormDetailsSummary.isExpandedByDefault(
            hasSnooze: hasSnooze, hasDueDate: supportsLinking && duePrivate.hasDueDate,
            isPrivate: supportsLinking && duePrivate.isPrivate)
    }

    private static func parseDate(_ s: String) -> Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: String(s.prefix(10)))
    }

    private static func formatDate(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }

    /// Liefert die zu speichernde Beschreibung als HTML — siehe
    /// `TodoFormView.resolveDescriptionHTML` (analoges Muster).
    private func resolveDescriptionHTML() async -> String {
        guard topic == nil else { return description }
        guard createDescriptionController.isReady, createDescriptionContentLoaded else { return "" }
        return (try? await createDescriptionController.content()) ?? ""
    }

    private func save() {
        loading = true
        let snooze: String? = hasSnooze
            ? (snoozeHasTime ? ISO8601DateFormatter().string(from: snoozeDate) : Self.formatDate(snoozeDate))
            : nil
        let formTitle = title
        // Verlinkungskonzept: Faelligkeit/Privat nur mit Capability senden (alter Server kennt sie nicht).
        // Leerer String loescht eine bestehende Faelligkeit serverseitig.
        let due: String? = supportsLinking
            ? duePrivate.dueStringForUpdate(hadDueDate: !(topic?.dueDate ?? "").isEmpty) : nil
        let priv: Bool? = supportsLinking ? duePrivate.isPrivate : nil
        let dueForReminder: String? = supportsLinking ? duePrivate.dueString : topic?.dueDate
        Task {
            let descriptionHTML = await resolveDescriptionHTML()
            do {
                var savedId: String?
                switch TopicSaveTarget.resolve(existingTopicId: topic?.id, createdId: createdId) {
                case .update(let id) where topic?.id == id:
                    let t = topic! // sicher: id stammt hier nachweislich aus topic?.id
                    try await state.updateTopic(
                        meetingId: meetingId, id: t.id,
                        title: title, description: descriptionHTML,
                        done: t.done, result: t.result, resultDate: t.resultDate,
                        isTodo: isTodo, snoozedUntil: snooze, dueDate: due, isPrivate: priv
                    )
                    savedId = t.id
                    scheduleReminder(base: t, title: formTitle, snooze: snooze, due: dueForReminder,
                                     isPrivate: priv ?? t.isPrivate)
                case .update(let existingId):
                    // Ein vorheriger Speicherversuch hat das Thema bereits
                    // angelegt (nur der Zwischenstand-Commit ist danach
                    // fehlgeschlagen) — jetzt updaten statt erneut anlegen.
                    try await state.updateTopic(
                        meetingId: meetingId, id: existingId,
                        title: title, description: descriptionHTML,
                        done: false, result: "", resultDate: "",
                        isTodo: isTodo, snoozedUntil: snooze, dueDate: due, isPrivate: priv
                    )
                    savedId = existingId
                    if let known = state.meetings.first(where: { $0.id == meetingId })?.topics.first(where: { $0.id == existingId }) {
                        scheduleReminder(base: known, title: formTitle, snooze: snooze, due: dueForReminder,
                                         isPrivate: priv ?? known.isPrivate)
                    }
                case .create:
                    let created = try await state.createTopicReturning(
                        meetingId: meetingId, title: title,
                        description: descriptionHTML, isTodo: isTodo,
                        snoozedUntil: snooze, dueDate: due, isPrivate: priv
                    )
                    savedId = created.id
                    createdId = created.id
                    scheduleReminder(base: created, title: formTitle, snooze: snooze, due: dueForReminder,
                                     isPrivate: priv ?? created.isPrivate)
                }
                // Das Anlegen/Aktualisieren ist an dieser Stelle bereits
                // serverseitig erfolgt — ein Fehler beim optionalen
                // Zwischenstand darf es NICHT als fehlgeschlagen erscheinen
                // lassen, das Sheet bleibt aber offen (Text bleibt erhalten).
                let progressResult = await progressComposer.commit(
                    store: progressStore, refType: "topic", refId: savedId, hasSnooze: hasSnooze
                )
                // Zuständigkeit (Ansprechpartner) committen — siehe
                // `TodoFormView.save()` (identisches Verhalten, Feature-
                // Parität): Fehler hier bleiben sichtbar, Auswahl bleibt
                // erhalten, kein stiller Verwurf (Story 14). Blocker-Fix: nur
                // committen, wenn die bestehende Zuordnung nachweislich
                // geladen wurde bzw. der Nutzer aktiv bestätigt hat (siehe
                // `assignmentsLoaded`) — sonst bleibt eine bestehende
                // Zuordnung serverseitig unangetastet statt gelöscht zu
                // werden.
                var assignmentErrorText: String?
                // Lokale (offline eingereihte) Themen: Zuordnung erst nach der Übertragung möglich.
                if let savedId, !OfflineGating.shouldCommitRelations(savedId: savedId), !contactIds.isEmpty {
                    state.showToast(OfflineTexts.relationsSkippedToast)
                }
                if ContactAssignmentPickerLogic.shouldCommitAssignments(assignmentsLoaded: assignmentsLoaded), let savedId,
                   OfflineGating.shouldCommitRelations(savedId: savedId) {
                    do { try await state.setAssignments(refType: "topic", refId: savedId, contactIds: Array(contactIds)) }
                    catch { assignmentErrorText = friendlyAssignmentErrorMessage(error) }
                }
                loading = false
                if let assignmentErrorText {
                    self.error = assignmentErrorText
                } else if progressResult != .failed {
                    dismiss()
                }
            } catch {
                self.error = error.localizedDescription
                loading = false
            }
        }
    }
}
