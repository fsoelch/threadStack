//
//  DueAndPrivateSection.swift
//  ThreadStack
//
//  Verlinkungskonzept (K8): Faelligkeit (+ Erinnerung) und Privat-Flag als EIN gemeinsamer
//  Baustein fuer `TodoFormView` und `TopicFormView` (CLAUDE.md: keine zweite Loesung).
//

import SwiftUI

/// Formularwerte fuer Faelligkeit/Erinnerung/Privat.
struct DueAndPrivateValue: Equatable {
    var hasDueDate = false
    var dueDate = Date()
    var reminderEnabled = false
    var isPrivate = false

    init() {}

    /// Aus Server-Werten: `yyyy-MM-dd` (nur Datum) oder ISO mit Uhrzeit (= Erinnerung aktiv).
    init(dueString: String?, isPrivate: Bool) {
        self.isPrivate = isPrivate
        guard let s = dueString, !s.isEmpty else { return }
        if s.count > 10, let d = parseFlexDate(s) {
            hasDueDate = true; dueDate = d; reminderEnabled = true
        } else if let d = DateOnlyFormat.parse(s) {
            hasDueDate = true; dueDate = d
        }
    }

    /// Wert fuer den Server: `nil` = keine Faelligkeit.
    var dueString: String? {
        guard hasDueDate else { return nil }
        return reminderEnabled ? ISO8601DateFormatter().string(from: dueDate) : DateOnlyFormat.format(dueDate)
    }

    /// Wert fuer PUT, wenn zuvor eine Faelligkeit existierte: leerer String loescht sie serverseitig.
    func dueStringForUpdate(hadDueDate: Bool) -> String? {
        dueString ?? (hadDueDate ? "" : nil)
    }
}

/// Felder "Fälligkeitsdatum / Erinnerung / Privat" (in eine `Form`/`DisclosureGroup` einzubetten).
struct DueAndPrivateSection: View {
    @Binding var value: DueAndPrivateValue
    /// Sperre (offline/lokal) samt Hinweistext.
    var disabled: Bool = false
    var disabledHint: String? = nil
    /// Erklaerung unter der Faelligkeit ohne Erinnerung (je Objektart).
    var dueFootnote: String = "Todos mit Fälligkeit werden zuerst angezeigt — frühestes oben."

    var body: some View {
        Group {
            Toggle("📅 Fälligkeitsdatum", isOn: $value.hasDueDate).disabled(disabled)
            if value.hasDueDate {
                DatePicker("Fällig am", selection: $value.dueDate,
                           displayedComponents: value.reminderEnabled ? [.date, .hourAndMinute] : [.date])
                    .disabled(disabled)
                Toggle("🔔 Erinnerung", isOn: $value.reminderEnabled).disabled(disabled)
                Text(value.reminderEnabled
                     ? "Erinnert dich per Benachrichtigung zu dieser Uhrzeit."
                     : dueFootnote)
                    .scaledFont(.caption).foregroundStyle(.secondary)
            }
            Toggle(isOn: $value.isPrivate) { Label("Privat", systemImage: "lock") }.disabled(disabled)
            Text("Nur für dich — lässt sich in der Todos-Liste schnell ausblenden.")
                .scaledFont(.caption).foregroundStyle(.secondary)
            if let disabledHint { OfflineUnavailableHint(disabledHint) }
        }
    }
}

/// Faelligkeits-Badge fuer Karten (Todos UND Themen) - die EINE Darstellung (frueher privat in `TodoRowView`).
struct DueBadgeView: View {
    let dueDate: String?

    static func label(status: DueStatus, text: String) -> String {
        switch status {
        case .overdue: return "Überfällig: \(text)"
        case .today:   return "Heute: \(text)"
        default:       return "Fällig: \(text)"
        }
    }

    var body: some View {
        if let text = dueDateFormatted(dueDate) {
            let status = dueStatus(for: dueDate)
            let (bg, fg): (Color, Color) = {
                switch status {
                case .overdue: return (DS.dangerBg, DS.dangerFg)
                case .today:   return (DS.warningBg, DS.warningFg)
                default:       return (DS.accentLight, DS.accentDark)
                }
            }()
            HStack(spacing: 3) {
                Image(systemName: "calendar").font(.system(size: 9))
                Text(Self.label(status: status, text: text))
            }
            .capsuleBadge(background: bg, foreground: fg)
        }
    }
}
