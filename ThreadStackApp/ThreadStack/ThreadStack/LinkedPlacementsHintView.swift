//
//  LinkedPlacementsHintView.swift
//  ThreadStack
//
//  Paket I3 (Verlinkungskonzept): "Auch in: ..."-Zeile (UX S2) fuer Themen UND ToDos.
//  Eine View fuer alle Karten (Meeting-Thema, Meine-ToDos-Karte, Archiv-Ansicht).
//  Entscheidungen/Texte kommen aus `LinkLogic`/`LinkUILogic` (kein eigener Fachcode).
//

import SwiftUI
import Combine

/// Umbrechendes Chip-Layout (Dynamic Type bis AX5: Chips brechen um statt abzuschneiden).
struct LinkChipFlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, usedWidth: CGFloat = 0
        for sub in subviews {
            let size = sub.sizeThatFits(.unspecified)
            if x > 0, x + size.width > maxWidth {
                y += rowHeight + spacing; x = 0; rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            usedWidth = max(usedWidth, x - spacing)
        }
        return CGSize(width: proposal.width ?? usedWidth, height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for sub in subviews {
            let size = sub.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += rowHeight + spacing; x = bounds.minX; rowHeight = 0
            }
            sub.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

private struct ArchivedMeetingTarget: Identifiable {
    let id: String
}

/// Hinweiszeile "Auch in: ..." - nur bei verknuepften Items (>= 2 Stellen), zeigt alle ANDEREN Stellen.
struct LinkedPlacementsHintView: View {
    let linkInfo: LinkInfo?
    /// Archiv-Nur-Lesen: Chips ohne Aktion + Hinweis "Hier nicht bearbeitbar." (UX Story 10).
    var isReadOnly: Bool = false

    @EnvironmentObject private var graphStore: GraphStore
    @EnvironmentObject private var highlight: LinkHighlightStore
    @State private var expanded = false
    @State private var archiveTarget: ArchivedMeetingTarget?

    private var entries: [LinkAlsoInEntry] { LinkLogic.alsoInEntries(linkInfo) }

    var body: some View {
        let all = entries
        if !all.isEmpty {
            let parts = LinkUILogic.visibleEntries(all, expanded: expanded)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "link").scaledFont(.caption2).foregroundStyle(DS.accent)
                        .accessibilityHidden(true)
                    Text(LinkUILogic.alsoInLabel).scaledFont(.caption2).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    LinkChipFlowLayout {
                        ForEach(Array(parts.visible.enumerated()), id: \.offset) { _, e in chip(e) }
                        if parts.hiddenCount > 0 { moreButton(parts.hiddenCount) }
                    }
                }
                if isReadOnly, let note = LinkUILogic.readOnlyNote(linkInfo) {
                    Text(note).scaledFont(.caption2).foregroundStyle(.secondary)
                }
            }
            .sheet(item: $archiveTarget) { target in
                NavigationStack {
                    MeetingDetailView(meetingId: target.id, isReadOnly: true)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button(LinkUILogic.closeLabel) { archiveTarget = nil }
                            }
                        }
                }
            }
        }
    }

    @ViewBuilder private func chip(_ e: LinkAlsoInEntry) -> some View {
        let interactive = !isReadOnly && LinkUILogic.navigation(for: e.nav) != .none
        if interactive {
            Button { open(e) } label: { chipLabel(e) }
                .buttonStyle(.plain)
                .accessibilityLabel(LinkUILogic.chipAccessibilityLabel(e, interactive: true))
        } else {
            chipLabel(e)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(LinkUILogic.chipAccessibilityLabel(e, interactive: false))
        }
    }

    private func chipLabel(_ e: LinkAlsoInEntry) -> some View {
        HStack(spacing: 4) {
            if e.nav.location == .todos {
                Image(systemName: "checklist").font(.system(size: 9))
            } else {
                Circle().fill((e.color?.isEmpty == false) ? Color(hex: e.color ?? "") : DS.accent)
                    .frame(width: 7, height: 7)
            }
            if e.done {
                Image(systemName: "checkmark").font(.system(size: 8, weight: .bold))
            }
            Text(LinkUILogic.chipText(e))
        }
        .capsuleBadge(background: DS.accent.opacity(0.10), foreground: DS.accent, horizontal: 7, vertical: 3)
        .frame(minHeight: 22)
        .contentShape(Capsule())
    }

    private func moreButton(_ hidden: Int) -> some View {
        Button { expanded = true } label: {
            Text(LinkUILogic.moreButtonLabel(hiddenCount: hidden))
                .capsuleBadge(background: Color.secondary.opacity(0.12), foreground: .secondary,
                              horizontal: 7, vertical: 3)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(LinkUILogic.moreAccessibilityLabel(hiddenCount: hidden))
    }

    /// 2-s-Highlight des Ziel-Items + VoiceOver-Ansage (UX Story 5).
    private func announce(_ e: LinkAlsoInEntry) {
        highlight.request(refId: e.nav.refId)
        AccessibilityNotification.Announcement(
            LinkUILogic.navigationAnnouncement(refType: e.nav.refType, label: e.label)).post()
    }

    private func open(_ e: LinkAlsoInEntry) {
        switch LinkUILogic.navigation(for: e.nav) {
        case .openArchive(let mid): archiveTarget = ArchivedMeetingTarget(id: mid)
        // Bestehender Navigationskanal (ContentView konsumiert `navigationRequest`, wie "Öffnen" im Graph).
        case .meeting(let mid):
            announce(e); graphStore.navigationRequest = .meeting(meetingId: mid)
        case .todos:
            announce(e); graphStore.navigationRequest = .todos
        case .none: break
        }
    }
}

/// K6: Badge "Nur hier erledigt" (Icon + Text, nicht nur Farbe).
struct OnlyHereDoneBadge: View {
    let linkInfo: LinkInfo?

    var body: some View {
        if LinkLogic.onlyHereDone(linkInfo) {
            Label(LinkUILogic.onlyHereDoneBadgeText, systemImage: "checkmark")
                .capsuleBadge(background: DS.green.opacity(0.12), foreground: DS.green)
        }
    }
}

/// Hebt nach Chip-Navigation fuer kurze Zeit das Ziel-Item hervor (ContentView haelt die Instanz).
@MainActor
final class LinkHighlightStore: ObservableObject {
    @Published private(set) var refId: String?
    private var clearTask: Task<Void, Never>?

    func request(refId: String) {
        self.refId = refId
        clearTask?.cancel()
        clearTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(LinkUILogic.highlightDuration * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.refId = nil
        }
    }
}

private struct LinkHighlightModifier: ViewModifier {
    let refId: String
    @EnvironmentObject private var highlight: LinkHighlightStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let active = highlight.refId == refId
        content
            .background(active ? DS.accent.opacity(0.18) : Color.clear)
            .overlay(RoundedRectangle(cornerRadius: DS.radiusS)
                .stroke(DS.accent, lineWidth: active ? 2 : 0))
            // Reduced Motion: ohne Animation.
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: active)
    }
}

extension View {
    /// Markiert die Zeile/Karte `refId` (Ablage-ID) kurz nach "Auch in"-Navigation.
    func linkHighlight(refId: String) -> some View { modifier(LinkHighlightModifier(refId: refId)) }
}

/// Einmal-Hinweis nach der Migration (UX S8): schliessbar, nicht modal, Flag je Benutzer.
struct LinkMigrationNoticeView: View {
    @EnvironmentObject private var state: AppState
    // Bis das Flag geladen ist, bleibt der Hinweis verborgen (kein Aufblitzen).
    @State private var dismissed = true

    private var key: String { LinkUILogic.migrationNoticeKey(username: state.currentUser?.username) }

    var body: some View {
        content.task(id: key) { dismissed = UserDefaults.standard.bool(forKey: key) }
    }

    @ViewBuilder private var content: some View {
        if LinkUILogic.shouldShowMigrationNotice(supportsLinking: state.supportsLinking,
                                                 loggedIn: state.currentUser != nil, dismissed: dismissed,
                                                 hasLinkedItem: LinkUILogic.hasLinkedItem(meetings: state.meetings,
                                                                                          todos: state.todos)) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "link").foregroundStyle(DS.accent).accessibilityHidden(true)
                Text(LinkUILogic.migrationNoticeText).font(.footnote)
                Spacer(minLength: 4)
                Button {
                    UserDefaults.standard.set(true, forKey: key)
                    dismissed = true
                } label: {
                    Image(systemName: "xmark").font(.footnote)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(LinkUILogic.migrationNoticeDismissLabel)
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(DS.accent.opacity(0.10))
            .accessibilityElement(children: .contain)
        }
    }
}

extension View {
    /// Gemeinsamer Kapsel-Badge-Stil der Verlinkungs-Badges ("Auch in", "Nur hier erledigt", Faelligkeit).
    func capsuleBadge(background: Color, foreground: Color,
                      horizontal: CGFloat = 6, vertical: CGFloat = 2) -> some View {
        self.scaledFont(.caption2).fontWeight(.medium)
            .padding(.horizontal, horizontal).padding(.vertical, vertical)
            .background(background)
            .foregroundStyle(foreground)
            .clipShape(Capsule())
    }
}
