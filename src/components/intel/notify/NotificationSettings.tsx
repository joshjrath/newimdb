import { getNotifyPrefs } from "@/lib/intel/notify/prefs";
import { dataFreezeActive } from "@/lib/freeze";
import { backgroundJobsOff } from "@/lib/jobs";
import { timeZoneOf } from "@/lib/analytics/ledger";
import { getDb } from "@/lib/db";
import { NotificationSettingsForm } from "./NotificationSettingsForm";

/** Notification and briefing preferences (Settings). Reads your saved choices; the form saves them. */
export function NotificationSettings() {
  const db = getDb();
  return <NotificationSettingsForm initial={getNotifyPrefs(db)} timeZone={timeZoneOf(db)} frozen={dataFreezeActive()} jobsOff={backgroundJobsOff()} />;
}
