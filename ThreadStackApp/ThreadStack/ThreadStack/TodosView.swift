import SwiftUI

// MARK: - Reine Logik (testbar ohne SwiftUI-View-Rendering)

/// Sichtbarkeitslogik für die Kompakt-Karten in Übersicht (`TodosView`) und
/// Meeting-Detail (`MeetingDetailView`), getrennt vom View-Body (analog
/// `ProgressBadgeLogic`), damit sie ohne Rendering unit-testbar ist (siehe
/// `TodoOverviewLogicTests`). Regel laut Vertrag: erledigte Vorhaben zeigen
/// weder Fortschrittszeile noch Composer noch KI-Zusammenfassung; archivierte
/// Meeting-Themen (`isReadOnly`) zusätzlich keinen Composer/keine
/// KI-Zusammenfassung (bestehender Schreibschutz) — die Fortschrittszeile
/// selbst bleibt dort aber sichtbar (reiner Lesezugriff bleibt erlaubt).
enum TodoOverviewLogic {
    static func showsProgressBadge(done: Bool) -> Bool { !done }

    static func showsInlineComposer(done: Bool, isReadOnly: Bool) -> Bool {
        !done && !isReadOnly
    }

    static func showsAISummary(done: Bool, isReadOnly: Bool) -> Bool {
        !done && !isReadOnly
    }

    /// Ob für eine sichtbare Karte Polling gestartet werden sollte: nur wenn
    /// die Karte überhaupt eine KI-Zusammenfassung anbieten würde UND
    /// mindestens einer der beiden möglichen Status `pending` ist.
    static func shouldStartPolling(done: Bool, isReadOnly: Bool, pair: AISummaryPair?) -> Bool {
        guard showsAISummary(done: done, isReadOnly: isReadOnly) else { return false }
        return pair?.progress?.kind == .pending || pair?.description?.kind == .pending
    }
}

struct TodosView: View {
    @EnvironmentObject var state: AppState
    // Zentrale, app-weite Instanz, registriert in `ThreadStackApp.swift` und
    // über `.environmentObject(...)` injiziert.
    @EnvironmentObject var summaryStore: SummaryStore
    @EnvironmentObject var offline: OfflineStatusStore
    @State private var discardRequest: OfflineDiscardRequest?
    // Verlinkungskonzept: Loeschen-Abfrage fuer verknuepfte ToDos aus dem Listen-Edit-Modus.
    @State private var listDeleteRequest: LinkScopeRequest?
    @State private var search = ""
    @State private var showNew = false
    @State private var hidePrivate = false
    @State private var error: String?
    // Story 9 ("Ruhende Vorhaben gezielt wiederfinden") — bislang nur im Web
    // vorhanden (Tester-Fund), hier analog nachgezogen. Auswahl bleibt nur
    // fuer die Sitzung erhalten (kein Persistieren gefordert).
    @State private var sortOldestProgressFirst = false
    @State private var showOnlyUndocumented = false

    private var hasPrivate: Bool { state.todos.contains { $0.isPrivate } }

    private var filtered: [TodoItem] {
        var base = state.todos
        if hidePrivate { base = base.filter { !$0.isPrivate } }
        guard !search.isEmpty else { return base }
        return base.filter {
            $0.title.localizedCaseInsensitiveContains(search) ||
            stripHTML($0.description).localizedCaseInsensitiveContains(search)
        }
    }

    private func sortByDue(_ list: [TodoItem]) -> [TodoItem] {
        list.sorted { a, b in
            if a.dueSortKey != b.dueSortKey { return a.dueSortKey < b.dueSortKey }
            return (a.sortOrder ?? 0) < (b.sortOrder ?? 0)
        }
    }

    // Identisch zum Web-Comparator TSProgress.compareByProgress (public/progress.js):
    // Vorhaben ohne Zwischenstand (orderKey==nil) werden ans Ende gestellt,
    // ansonsten aufsteigend nach Alter des letzten Zwischenstands (aeltester zuerst).
    private func sortByOldestProgress(_ list: [TodoItem]) -> [TodoItem] {
        list.sorted { a, b in
            let aKey = a.progress?.orderKey
            let bKey = b.progress?.orderKey
            if (aKey == nil) != (bKey == nil) { return aKey != nil }
            guard let ak = aKey, let bk = bKey else { return false }
            return ak < bk
        }
    }

    private var openTodosBase: [TodoItem] {
        var list = filtered.filter { !$0.done && !$0.isSnoozed }
        if showOnlyUndocumented { list = list.filter { $0.progress?.undocumented == true } }
        return list
    }
    private var openTodos: [TodoItem] {
        sortOldestProgressFirst ? sortByOldestProgress(openTodosBase) : sortByDue(openTodosBase)
    }
    private var snoozedTodos: [TodoItem] { sortByDue(filtered.filter { !$0.done &&  $0.isSnoozed }) }
    private var doneTodos:    [TodoItem] { filtered.filter {  $0.done }.sorted { $0.resultDate > $1.resultDate } }

    var body: some View {
        List {
            #if os(macOS)
            Section {
                TextField("Todos suchen", text: $search)
                    .textFieldStyle(.roundedBorder)
            }
            #endif

            Section {
                Picker("Sortierung", selection: $sortOldestProgressFirst) {
                    Text("Standard (Fälligkeit)").tag(false)
                    Text("Ältester Stand zuerst").tag(true)
                }
                Toggle("Länger nicht dokumentiert", isOn: $showOnlyUndocumented)
            }

            if openTodos.isEmpty && showOnlyUndocumented {
                Section {
                    Text("✓ Alles aktuell dokumentiert")
                        .foregroundStyle(.secondary).font(.subheadline)
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                }
            } else if !openTodos.isEmpty {
                Section(header: sectionHeader("Offen", count: openTodos.count, color: DS.accent)) {
                    ForEach(openTodos) { t in
                        TodoRowView(todo: t, summaryStore: summaryStore)
                            .deleteDisabled(isDeleteDisabled(t))
                    }
                    .onDelete { deleteTodo(from: openTodos, at: $0) }
                }
            }
            if !snoozedTodos.isEmpty {
                Section(header: sectionHeader("Schlafend", count: snoozedTodos.count,
                                              color: .gray, icon: "moon.zzz.fill")) {
                    ForEach(snoozedTodos) { t in
                        TodoRowView(todo: t, summaryStore: summaryStore)
                    }
                }
            }
            if !doneTodos.isEmpty {
                Section(header: sectionHeader("Erledigt", count: doneTodos.count, color: .secondary)) {
                    ForEach(doneTodos) { t in
                        TodoRowView(todo: t, summaryStore: summaryStore)
                            .deleteDisabled(isDeleteDisabled(t))
                    }
                    .onDelete { deleteTodo(from: doneTodos, at: $0) }
                }
            }
            #if os(macOS)
            Section {
                Button { showNew = true } label: {
                    Label("Neues Todo", systemImage: "plus.circle").foregroundStyle(.secondary)
                }.buttonStyle(.plain)
            }
            #endif

            if state.todos.isEmpty {
                Section {
                    Text("Noch keine Todos — tippe auf + um das erste hinzuzufügen.")
                        .foregroundStyle(.secondary).font(.subheadline)
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                }
            }
        }
        .navigationTitle("Meine Todos")
        #if os(iOS)
        .searchable(text: $search, prompt: "Todos suchen")
        #endif
        #if os(iOS)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { showNew = true } label: { Image(systemName: "plus") }
            }
            ToolbarItem(placement: .navigationBarTrailing) { EditButton() }
            if hasPrivate {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button {
                        hidePrivate.toggle()
                    } label: {
                        Image(systemName: hidePrivate ? "lock.fill" : "lock")
                            .foregroundStyle(hidePrivate ? .primary : .secondary)
                    }
                    .help(hidePrivate ? "Private Todos einblenden" : "Private Todos ausblenden")
                }
            }
        }
        #endif
        .sheet(isPresented: $showNew) { TodoFormView() }
        .errorAlert($error)
        .linkScopeDialogs(request: $listDeleteRequest,
                          onScope: { r, scope in
                              guard r.kind == .delete else { return }
                              Task {
                                  do { try await state.deleteTodo(id: r.refId, scope: scope) }
                                  catch {
                                      if LinkUILogic.shouldReload(error) { await state.refreshAll(showSpinner: false) }
                                      self.error = LinkUILogic.errorMessage(error, action: .delete)
                                  }
                              }
                          },
                          onUnlink: { _ in })
        .offlineDiscardDialog($discardRequest) { r in
            Task { do { try await state.deleteTodo(id: r.id) }
                  catch { self.error = error.localizedDescription } }
        }
        .onAppear {
            summaryStore.ingest(from: Self.summaryIngestItems(state.todos))
        }
        .onChange(of: state.todos) { _, newValue in
            summaryStore.ingest(from: Self.summaryIngestItems(newValue))
        }
    }

    // Additive KI-Zusammenfassungs-Anreicherung aus der bereits geladenen
    // Liste (kein zusätzlicher Netzwerk-Request, siehe SummaryStore.ingest).
    // Todos ohne `aiSummary` (z.B. Feature deaktiviert) werden ausgelassen -
    // `SummaryStore.pair(for:)` liefert dafür bereits korrekt `nil`.
    private static func summaryIngestItems(_ items: [TodoItem]) -> [(refKey: String, pair: AISummaryPair)] {
        items.compactMap { item in
            guard let pair = item.aiSummary else { return nil }
            return (refKey: "todo:\(item.id)", pair: pair)
        }
    }

    private func sectionHeader(_ label: String, count: Int, color: Color,
                                icon: String? = nil) -> some View {
        HStack(spacing: 4) {
            if let icon {
                Image(systemName: icon).scaledFont(.caption2).foregroundStyle(color)
            }
            Text(label).foregroundStyle(color)
            Text("· \(count)").foregroundStyle(.secondary)
        }.scaledFont(.footnote).fontWeight(.semibold)
    }

    private func isDeleteDisabled(_ todo: TodoItem) -> Bool {
        OfflineEntryGate(id: todo.id, isOffline: offline.isOffline).isDeleteDisabled
    }

    private func deleteTodo(from list: [TodoItem], at offsets: IndexSet) {
        // Gesperrte Zeilen (offline) kommen über `.deleteDisabled` nie hier an.
        // Lokale Einträge: Verwerfen mit Bestätigung; bei mehreren lokalen Offsets wird nur
        // der erste angefragt (ein Dialog gleichzeitig), Server-Einträge werden direkt gelöscht.
        var serverIds: [String] = []
        for index in offsets {
            let t = list[index]
            switch OfflineGating.deleteMode(id: t.id, isOffline: offline.isOffline) {
            case .server:
                if LinkUILogic.deleteNeedsScope(t.linkInfo, supportsLinking: state.supportsLinking) {
                    // Verknuepftes ToDo: "Nur hier / Ueberall" erfragen (ein Dialog gleichzeitig).
                    if listDeleteRequest == nil {
                        listDeleteRequest = LinkScopeRequest(kind: .delete, refType: .todo, title: t.title,
                                                             linkInfo: t.linkInfo, refId: t.id)
                    }
                } else {
                    serverIds.append(t.id)
                }
            case .discardLocal:
                if discardRequest == nil { discardRequest = offline.discardRequest(forEntityId: t.id, title: t.title) }
            case .disabled: break
            }
        }
        guard !serverIds.isEmpty else { return }
        Task {
            for id in serverIds {
                do { try await state.deleteTodo(id: id) }
                catch { self.error = error.localizedDescription }
            }
        }
    }
}

// MARK: - Todo Row

struct TodoRowView: View {
    let todo: TodoItem
    // A3: KI-Zusammenfassung nutzt dieselbe, von `TodosView` gehaltene
    // Store-Instanz — keine eigene pro Zeile. Der Fortschritt-Store wird
    // hier nicht mehr benötigt: der Inline-Composer wurde aus der Übersicht
    // entfernt (kommt selten vor, Zwischenstände erfasst man stattdessen
    // beim Bearbeiten des Todos — siehe `TodoFormView`), zugunsten von mehr
    // Platz für die Beschreibung.
    @ObservedObject var summaryStore: SummaryStore
    // Nur gesetzt, wenn diese Zeile innerhalb eines Topics dargestellt wird
    // und das Todo nicht direkt, sondern ueber ein Unter-Topic verknuepft ist
    // (`todo.originThemeTitle`, siehe `ThemeDetailScreen`) — Wiederverwendung
    // dieser Karte statt einer zweiten, abgespeckten Topic-Todo-Zeile
    // (vorher `ThemeTodoRowView`), damit Fortschritt/Faelligkeit/KI-
    // Zusammenfassung ueberall identisch aussehen (siehe CLAUDE.md).
    var originBadge: String? = nil
    @EnvironmentObject var state: AppState
    @EnvironmentObject var offline: OfflineStatusStore
    @State private var discardRequest: OfflineDiscardRequest?
    @State private var showEdit = false
    @State private var showComplete = false
    @State private var completeScope: LinkScope = .here
    @State private var showLink = false
    @State private var showMove = false
    @State private var showThemes = false
    @State private var showSnooze = false
    @State private var showPush   = false
    @State private var scopeRequest: LinkScopeRequest?
    @State private var error: String?

    private var themeLinks: [(theme: Theme, link: ThemeLink)] { state.themeLinks(for: todo.id) }

    // Verlinkungskonzept (I3): ohne `supportsLinking` (alter Server) wird `linkInfo` ignoriert.
    private var supportsLinking: Bool { state.supportsLinking }
    private var linkInfo: LinkInfo? { LinkUILogic.effectiveLinkInfo(todo.linkInfo, supportsLinking: supportsLinking) }
    private var showsUnlink: Bool {
        LinkUILogic.showsUnlink(todo.linkInfo, supportsLinking: supportsLinking, isReadOnly: false)
    }

    /// Erledigen: bei verknuepftem Item mit anderen offenen Stellen erst "Wo erledigen?" (K4).
    private func requestComplete() {
        if LinkUILogic.completeNeedsScope(todo.linkInfo, supportsLinking: supportsLinking) {
            scopeRequest = LinkScopeRequest(kind: .done, refType: .todo, title: todo.title, linkInfo: todo.linkInfo)
        } else {
            completeScope = .here
            showComplete = true
        }
    }

    private func requestReopen() {
        if LinkUILogic.reopenNeedsScope(todo.linkInfo, supportsLinking: supportsLinking) {
            scopeRequest = LinkScopeRequest(kind: .reopen, refType: .todo, title: todo.title, linkInfo: todo.linkInfo)
        } else {
            reopen(scope: .here)
        }
    }

    private func reopen(scope: LinkScope) {
        Task {
            do { try await state.reopenTodo(id: todo.id, scope: scope) }
            catch { handleLinkError(error, action: .reopen) }
        }
    }

    private func delete(scope: LinkScope) {
        Task {
            do { try await state.deleteTodo(id: todo.id, scope: scope) }
            catch { handleLinkError(error, action: .delete) }
        }
    }

    private func requestUnlink() {
        scopeRequest = LinkScopeRequest(kind: .unlink, refType: .todo, title: todo.title, linkInfo: todo.linkInfo)
    }

    private func unlink() {
        let t = todo.title
        Task {
            do {
                try await state.unlinkItem(ItemRef(refType: .todo, refId: todo.id))
                state.showToast(LinkUILogic.unlinkSuccessToast(title: t))
            } catch { handleLinkError(error, action: .unlink) }
        }
    }

    private func handleLinkError(_ error: Error, action: LinkAction) {
        if LinkUILogic.shouldReload(error) { Task { await state.refreshAll(showSpinner: false) } }
        self.error = LinkUILogic.errorMessage(error, action: action)
    }

    private func applyScope(_ r: LinkScopeRequest, _ scope: LinkScope) {
        switch r.kind {
        case .done: completeScope = scope; showComplete = true
        case .reopen: reopen(scope: scope)
        case .delete: delete(scope: scope)
        case .unlink: break
        }
    }
    private var summaryRef: String { "todo:\(todo.id)" }

    // Offline-Gating: lokale/ausstehende Einträge und Offline-Modus.
    private var pendingSummary: PendingItemSummary? { offline.summary(forEntityId: todo.id) }
    private var gate: OfflineEntryGate { OfflineEntryGate(id: todo.id, isOffline: offline.isOffline) }

    private func requestEdit() {
        if let reason = gate.editReason { state.showToast(reason) } else { showEdit = true }
    }

    private func performDelete() {
        switch gate.deleteMode {
        case .server:
            if LinkUILogic.deleteNeedsScope(todo.linkInfo, supportsLinking: supportsLinking) {
                scopeRequest = LinkScopeRequest(kind: .delete, refType: .todo, title: todo.title, linkInfo: todo.linkInfo)
            } else {
                Task { do { try await state.deleteTodo(id: todo.id) }
                      catch { self.error = error.localizedDescription } }
            }
        case .discardLocal:
            discardRequest = offline.discardRequest(forEntityId: todo.id, title: todo.title)
        case .disabled(let reason):
            state.showToast(reason)
        }
    }

    private var aiSummary: AISummaryPair? { summaryStore.pair(for: summaryRef) }

    // Farbe des linken Akzentbalkens (siehe `accentBar`) — analog zum Web-
    // Pendant `.topic-card.open/.done::before` (`#BABCD4`/Gruen), damit auf
    // einen Blick erkennbar ist, wo eine Karte beginnt/endet (Tester-Fund:
    // "kaum zu erkennen, wo ein Todo endet").
    private var accentBarColor: Color {
        if todo.done { return DS.green }
        if todo.isSnoozed { return .gray }
        return DS.neutralRing
    }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            Rectangle().fill(accentBarColor).frame(width: 3)
            cardContent.padding(10)
        }
        .background(DS.cardBg)
        .clipShape(RoundedRectangle(cornerRadius: DS.radiusL))
        .listRowInsets(EdgeInsets(top: 5, leading: 12, bottom: 5, trailing: 12))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .opacity(todo.isSnoozed ? 0.7 : 1)
        .onAppear {
            if TodoOverviewLogic.shouldStartPolling(done: todo.done, isReadOnly: false, pair: aiSummary) {
                Task { await summaryStore.poll(refs: [summaryRef]) }
            }
        }
        .onDisappear {
            summaryStore.cancelPolling(for: summaryRef)
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) {
                performDelete()
            } label: { Label(gate.deleteLabel, systemImage: "trash") }
            .offlineGated(gate.deleteDisabledReason)

            if !todo.done {
                Button { requestComplete() } label: {
                    Label("Erledigt", systemImage: "checkmark.circle")
                }.tint(.green)
                .offlineGated(gate.serverActionReason)
            } else {
                Button { requestReopen() } label: { Label("Öffnen", systemImage: "arrow.uturn.left") }
                .offlineGated(gate.serverActionReason)
            }
        }
        .swipeActions(edge: .leading) {
            Button { showSnooze = true } label: {
                Label(todo.isSnoozed ? "Wecken" : "Schlafen", systemImage: "moon.zzz.fill")
            }.tint(DS.accent)
            .offlineGated(gate.serverActionReason)
        }
        .contentShape(Rectangle())
        .onTapGesture { requestEdit() }
        .accessibilityAction(named: "Bearbeiten") { requestEdit() }
        .accessibilityAction(named: "Verlinken") {
            if supportsLinking, gate.serverActionReason == nil { showLink = true }
        }
        .linkScopeDialogs(request: $scopeRequest,
                          onScope: { r, scope in applyScope(r, scope) },
                          onUnlink: { _ in unlink() })
        .contextMenu {
            Button { requestEdit() } label: { Label("Bearbeiten", systemImage: "pencil") }
                .offlineGated(gate.editReason)
            Button { showThemes  = true } label: { Label("Topic zuweisen", systemImage: "tag") }
                .offlineGated(gate.serverActionReason)
            if supportsLinking {
                Button { showLink = true } label: { Label("Verlinken …", systemImage: "link") }
                    .offlineGated(gate.serverActionReason)
                if showsUnlink {
                    Button { requestUnlink() } label: {
                        Label(LinkLogic.scopeButtonUnlink + " …", systemImage: "link.badge.plus")
                    }
                    .offlineGated(gate.serverActionReason)
                }
            }
            Button { showMove    = true } label: { Label("In Meeting verschieben", systemImage: "arrow.right") }
                .offlineGated(gate.serverActionReason)
            if !todo.done {
                Button { showPush = true } label: { Label("Auf Stack legen", systemImage: "square.stack.3d.up") }
                    .offlineGated(gate.serverActionReason)
            }
            Divider()
            Button { showSnooze = true } label: {
                Label(todo.isSnoozed ? "Wecken" : "Schlafen legen", systemImage: "moon.zzz.fill")
            }
            .offlineGated(gate.serverActionReason)
            Divider()
            if !todo.done {
                Button { requestComplete() } label: {
                    Label("Als erledigt markieren", systemImage: "checkmark.circle")
                }
                .offlineGated(gate.serverActionReason)
            } else {
                Button { requestReopen() } label: { Label("Wieder öffnen", systemImage: "arrow.uturn.left") }
                .offlineGated(gate.serverActionReason)
            }
            Divider()
            Button(role: .destructive) {
                performDelete()
            } label: { Label(gate.deleteLabel, systemImage: "trash") }
            .offlineGated(gate.deleteDisabledReason)
        }
        .sheet(isPresented: $showEdit)     { TodoFormView(todo: todo) }
        .sheet(isPresented: $showComplete) { TodoCompleteSheet(todo: todo, scope: completeScope, linkInfo: linkInfo) }
        .sheet(isPresented: $showLink) {
            LinkItemSheet(ref: ItemRef(refType: .todo, refId: todo.id), title: todo.title,
                          linkInfo: todo.linkInfo, isPrivate: todo.isPrivate)
        }
        .sheet(isPresented: $showMove)     { MoveItemSheet(type: .todo(id: todo.id)) }
        .sheet(isPresented: $showThemes)   { ThemeLinkSheet(refType: "todo", refId: todo.id, title: todo.title) }
        .sheet(isPresented: $showSnooze)   {
            SnoozeSheet(onSnooze: { until in
                Task { do { try await state.snoozeTodo(id: todo.id, until: until) }
                      catch { self.error = error.localizedDescription } }
            }, onWake: todo.isSnoozed ? {
                Task { do { try await state.snoozeTodo(id: todo.id, until: nil) }
                      catch { self.error = error.localizedDescription } }
            } : nil)
        }
        .sheet(isPresented: $showPush) {
            StackPushSheet(target: PushTarget(refType: "todo", refId: todo.id, title: todo.title,
                                               nextStep: todo.progress?.nextStep)) // A3: Vorbelegung
        }
        .offlineDiscardDialog($discardRequest) { r in
            Task { do { try await state.deleteTodo(id: r.id) }
                  catch { self.error = error.localizedDescription } }
        }
        .errorAlert($error)
    }

    private var cardContent: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 8) {
                statusIcon
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 4) {
                        Text(todo.title)
                            .scaledFont(.subheadline).fontWeight(.medium)
                            .strikethrough(todo.done)
                            .foregroundStyle(todo.done ? .secondary : .primary)
                        if todo.isPrivate {
                            Image(systemName: "lock.fill")
                                .font(.system(size: 9))
                                .foregroundStyle(.tertiary)
                        }
                    }

                    if !todo.description.isEmpty {
                        Text(htmlAttributedString(todo.description))
                            .scaledFont(.caption).lineLimit(4)
                    }

                    if (!todo.done && todo.dueDateFormatted != nil) || pendingSummary != nil {
                        HStack(spacing: 4) {
                            if !todo.done, let due = todo.dueDateFormatted {
                                dueBadge(text: due, status: todo.dueStatus)
                            }
                            // Offline-Kennzeichnung neben dem Fälligkeits-Badge.
                            if let pendingSummary {
                                PendingSyncBadge(status: pendingSummary.status,
                                                 accessibilityItem: "Todo '\(todo.title)'")
                            }
                        }
                    }
                    // Erledigte Todos: keine Fortschrittszeile (Vertrag) —
                    // schlafende Todos behalten sie weiterhin sichtbar.
                    if TodoOverviewLogic.showsProgressBadge(done: todo.done) {
                        ProgressBadgeView(summary: todo.progress) // A3
                    }
                    if todo.isSnoozed, let wake = todo.snoozeWakeFormatted {
                        Label("Wacht auf am \(wake)", systemImage: "moon.zzz.fill")
                            .scaledFont(.caption2).foregroundStyle(.secondary)
                    }
                    // Verlinkungskonzept (A-ARCH-9/K9): Es gibt keine separate Gruppe "aus
                    // Meetings" mehr - ehemalige "Als Todo"-Themen erscheinen hier als normale
                    // Eintraege mit "Auch in"-Zeile. Ohne `supportsLinking` bleibt die Zeile weg.
                    if supportsLinking {
                        LinkedPlacementsHintView(linkInfo: linkInfo)
                        OnlyHereDoneBadge(linkInfo: linkInfo)
                    }
                    if !themeLinks.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 4) {
                                ForEach(themeLinks, id: \.link.id) { tl in themeChip(tl.theme.title) }
                            }
                        }
                    }
                    if TodoOverviewLogic.showsAISummary(done: todo.done, isReadOnly: false) {
                        // Offline-/Lokal-Sperre der KI erfolgt innerhalb der Karte.
                        AISummaryCardView(kind: .progress, summary: aiSummary?.progress,
                                          refType: "todo", refId: todo.id, store: summaryStore,
                                          onShowAllEntries: { requestEdit() })
                        AISummaryCardView(kind: .description, summary: aiSummary?.description,
                                          refType: "todo", refId: todo.id, store: summaryStore)
                    }
                }
                Spacer()
                if let originBadge { themeOriginBadge(originBadge) }
            }

            if todo.done && !todo.result.isEmpty {
                Text(htmlAttributedString(todo.result))
                    .scaledFont(.caption).padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.green.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: DS.radiusS))
            }
        }
    }

    @ViewBuilder private var statusIcon: some View {
        if todo.done {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).scaledFont(.subheadline)
        } else if todo.isSnoozed {
            Image(systemName: "moon.zzz.fill").foregroundStyle(.gray).scaledFont(.subheadline)
        } else {
            Circle().stroke(DS.neutralRing, lineWidth: 1.5).frame(width: 16, height: 16)
        }
    }

    @ViewBuilder
    private func dueBadge(text: String, status: DueStatus) -> some View {
        let (bg, fg, label): (Color, Color, String) = {
            switch status {
            case .overdue: return (DS.dangerBg, DS.dangerFg, "Überfällig: \(text)")
            case .today:   return (DS.warningBg, DS.warningFg, "Heute: \(text)")
            default:       return (DS.accentLight, DS.accentDark, "Fällig: \(text)")
            }
        }()
        HStack(spacing: 3) {
            Image(systemName: "calendar").font(.system(size: 9))
            Text(label)
        }
        .scaledFont(.caption2).fontWeight(.medium)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(bg)
        .foregroundStyle(fg)
        .clipShape(Capsule())
    }

    private func themeChip(_ title: String) -> some View {
        HStack(spacing: 3) {
            Image(systemName: "tag.fill").font(.system(size: 8))
            Text(title)
        }
        .scaledFont(.caption2).fontWeight(.medium)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(DS.purple.opacity(0.1))
        .foregroundStyle(DS.purple)
        .clipShape(Capsule())
    }
}

// MARK: - Todo Complete Sheet

struct TodoCompleteSheet: View {
    let todo: TodoItem
    /// Verlinkungskonzept: Geltungsbereich (Standard `.here` = Verhalten wie bisher).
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
                Section("Ergebnis") { TextEditor(text: $result).frame(minHeight: 80) }
                Section("Datum") {
                    DatePicker("Erledigt am", selection: $resultDate, displayedComponents: .date)
                }
                if let error { Section { Text(error).foregroundStyle(.red).font(.footnote) } }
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
                try await state.completeTodo(id: todo.id, result: result,
                                             resultDate: fmt.string(from: resultDate),
                                             scope: scope)
                dismiss()
            } catch {
                self.error = LinkUILogic.errorMessage(error, action: .complete)
                loading = false
            }
        }
    }
}
