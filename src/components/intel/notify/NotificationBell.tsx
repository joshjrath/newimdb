import Link from "next/link";
import { getNotifyPrefs } from "@/lib/intel/notify/prefs";
import { unreadCount } from "@/lib/intel/notify";

/**
 * Inbox button in the top bar. Server-rendered from your records (no polling, no external
 * push); it only appears once you've turned notifications on in Settings.
 */
export function NotificationBell() {
  let enabled = false;
  let unread = 0;
  try {
    enabled = getNotifyPrefs().enabled;
    unread = enabled ? unreadCount() : 0;
  } catch {
    return null; // never let the inbox break the page shell
  }
  if (!enabled) return null;
  return (
    <Link href="/notifications" className={`bell notif-bell${unread ? " has" : ""}`} aria-label={unread ? `Notifications: ${unread} unread` : "Notifications"}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z" />
        <path d="M4 13.5h4.5l1.2 2h4.6l1.2-2H20" />
      </svg>
      {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}
