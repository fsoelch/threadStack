import Foundation
import UserNotifications

/// Verlinkungskonzept (I2, Story 13): Kandidat fuer eine Snooze-/Faelligkeits-Benachrichtigung einer Ablage.
nonisolated struct NotificationCandidate: Equatable {
    /// Bezeichner der Systembenachrichtigung ("todo-<id>" / "topic-<meetingId>-<id>").
    let notificationId: String
    /// Dedupe-Schluessel (`LinkLogic.notificationKey`).
    let key: String
    let title: String
    let isPrivate: Bool
    let fireAt: Date
    /// true fuer Themen (neutraler Text "privates Thema"), false fuer ToDos.
    let isTopic: Bool
    /// Ueberschrift der Systembenachrichtigung (`NotificationScheduler.wakeTitle` / `.reminderTitle`).
    let notificationTitle: String
}

/// Ergebnis der Dedupe-Planung: je Item genau EINE Benachrichtigung.
nonisolated struct NotificationPlan: Equatable {
    var schedule: [NotificationCandidate] = []
    /// Bezeichner der uebrigen Ablagen desselben Items (Duplikate), die zu stornieren sind.
    var cancel: [String] = []
}

/// Plant/verwaltet lokale Systembenachrichtigungen für Todo-Fälligkeits-
/// Erinnerungen und zeitbasierte Themen-Snoozes. Rein geräteseitig — kein Server-Push, funktioniert aber
/// auch wenn die App im Hintergrund ist, da `UNCalendarNotificationTrigger`
/// vom Betriebssystem selbst ausgelöst wird.
@MainActor
final class NotificationScheduler {
    static let shared = NotificationScheduler()
    /// Ueberschrift fuer "Schlafen bis" (Wecker) bzw. Faelligkeits-Erinnerung.
    /// Test-Seam: wird bei jedem Planen (`true`) bzw. Stornieren (`false`) einer ID aufgerufen. In Produktion nil
    /// (das echte Notification Center ist im Testlauf ohne Berechtigung nicht beobachtbar).
    var observer: ((_ id: String, _ scheduled: Bool) -> Void)?
    nonisolated static let wakeTitle = "ThreadStack — aufgewacht"
    nonisolated static let reminderTitle = "ThreadStack — Erinnerung"
    private init() {}

    func requestPermissionIfNeeded() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            guard settings.authorizationStatus == .notDetermined else { return }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
                if let error {
                    print("[NotificationScheduler] Berechtigungsanfrage fehlgeschlagen: \(error.localizedDescription)")
                } else if !granted {
                    print("[NotificationScheduler] Benachrichtigungen vom Nutzer abgelehnt.")
                }
            }
        }
    }

    /// Plant eine Benachrichtigung für `id` zur Zeit `fireAt`, oder storniert
    /// eine bestehende, falls `fireAt` nil bzw. in der Vergangenheit liegt.
    /// Aufruf ist idempotent (alter Request wird immer zuerst entfernt).
    /// `isPrivate`: bei true wird ein generischer, inhaltsloser Text angezeigt
    /// statt des Todo-/Themen-Titels (Vorschau auf Sperrbildschirm/geteiltem Gerät).
    /// `notificationTitle`: Überschrift der Systembenachrichtigung — Aufrufer
    /// passen sie an den Auslöser an (z. B. Fälligkeits-Erinnerung vs. Snooze-Wecker).
    func reschedule(id: String, title: String, fireAt: Date?, isPrivate: Bool = false, isTopic: Bool = false,
                     notificationTitle: String = NotificationScheduler.wakeTitle) {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        guard let fireAt, fireAt > Date() else { observer?(id, false); return }
        observer?(id, true)
        requestPermissionIfNeeded()
        let content = UNMutableNotificationContent()
        content.title = notificationTitle
        content.body = Self.body(title: title, isPrivate: isPrivate, isTopic: isTopic)
        content.sound = .default
        let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: fireAt)
        let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger)) { error in
            if let error { print("[NotificationScheduler] Einplanen fehlgeschlagen (\(id)): \(error.localizedDescription)") }
        }
    }

    /// Reine Dedupe-Logik: je Dedupe-Schluessel gewinnt der ERSTE Kandidat (Eingabereihenfolge =
    /// Prioritaet), alle weiteren Ablagen desselben Items werden zum Stornieren gemeldet.
    nonisolated static func plan(_ candidates: [NotificationCandidate]) -> NotificationPlan {
        var plan = NotificationPlan()
        var seen = Set<String>()
        for c in candidates {
            if seen.insert(c.key).inserted {
                plan.schedule.append(c)
            } else if !plan.schedule.contains(where: { $0.notificationId == c.notificationId }) {
                plan.cancel.append(c.notificationId)
            }
        }
        return plan
    }

    /// Wendet einen Plan an (idempotent, siehe `reschedule`/`cancel`).
    func apply(_ plan: NotificationPlan) {
        for id in plan.cancel { cancel(id: id) }
        for c in plan.schedule { schedule(c) }
    }

    /// Plant genau einen Kandidaten (ersetzt eine bestehende Benachrichtigung gleicher ID).
    func schedule(_ c: NotificationCandidate) {
        reschedule(id: c.notificationId, title: c.title, fireAt: c.fireAt, isPrivate: c.isPrivate,
                   isTopic: c.isTopic, notificationTitle: c.notificationTitle)
    }

    /// Inhaltsloser Text fuer private Eintraege, passend zum Typ.
    nonisolated static func body(title: String, isPrivate: Bool, isTopic: Bool) -> String {
        guard isPrivate else { return title }
        return isTopic ? "Ein privates Thema ist fällig" : "Ein privates Todo ist fällig"
    }

    func cancel(id: String) {
        observer?(id, false)
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
    }

    /// Entfernt alle geplanten UND bereits zugestellten Benachrichtigungen —
    /// muss beim Logout aufgerufen werden, da sie Inhalte des vorherigen
    /// Nutzers tragen und diesen nicht überleben dürfen.
    func cancelAll() {
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }
}
