//
//  LinkedPlacementsHintView.swift
//  ThreadStack
//
//  Paket I3 (Verlinkungskonzept): "Auch in: ..."-Zeile (UX S2) fuer Themen UND ToDos.
//  Eine View fuer alle Karten (Meeting-Thema, Meine-ToDos-Karte, Archiv-Ansicht).
//  Entscheidungen/Texte kommen aus `LinkLogic`/`LinkUILogic` (kein eigener Fachcode).
//

import SwiftUI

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
                    Text("Auch in:").scaledFont(.caption2).foregroundStyle(.secondary)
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
                                Button("Schließen") { archiveTarget = nil }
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
        .scaledFont(.caption2).fontWeight(.medium)
        .padding(.horizontal, 7).padding(.vertical, 3)
        .frame(minHeight: 22)
        .background(DS.accent.opacity(0.10))
        .foregroundStyle(DS.accent)
        .clipShape(Capsule())
        .contentShape(Capsule())
    }

    private func moreButton(_ hidden: Int) -> some View {
        Button { expanded = true } label: {
            Text(LinkUILogic.moreButtonLabel(hiddenCount: hidden))
                .scaledFont(.caption2).fontWeight(.medium)
                .padding(.horizontal, 7).padding(.vertical, 3)
                .background(Color.secondary.opacity(0.12))
                .foregroundStyle(.secondary)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(hidden) weitere Stellen anzeigen")
    }

    private func open(_ e: LinkAlsoInEntry) {
        switch LinkUILogic.navigation(for: e.nav) {
        case .openArchive(let mid): archiveTarget = ArchivedMeetingTarget(id: mid)
        // Bestehender Navigationskanal (ContentView konsumiert `navigationRequest`, wie "Öffnen" im Graph).
        case .meeting(let mid): graphStore.navigationRequest = .meeting(meetingId: mid)
        case .todos: graphStore.navigationRequest = .todos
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
                .scaledFont(.caption2).fontWeight(.medium)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(DS.green.opacity(0.12))
                .foregroundStyle(DS.green)
                .clipShape(Capsule())
        }
    }
}
