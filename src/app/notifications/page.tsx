import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getBriefing, listNotifications } from "@/lib/intel/notify";
import { getNotifyPrefs } from "@/lib/intel/notify/prefs";
import { dataFreezeActive } from "@/lib/freeze";
import { backgroundJobsOff } from "@/lib/jobs";
import { Inbox } from "@/components/intel/notify/Inbox";

export const metadata = { title: "Notifications" };
export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  await requireOwnerPage("/notifications");
  const prefs = getNotifyPrefs();
  return (
    <Shell active="notifications">
      <header className="page-head">
        <div>
          <h1>Notifications</h1>
          <p className="sub">Reminders and your briefing, made from your own records. In-app only. <Link href="/studio/settings#ns-h">Settings</Link></p>
        </div>
      </header>
      <Inbox
        enabled={prefs.enabled}
        items={listNotifications({ includeDismissed: true, includeSnoozed: true, limit: 300 })}
        briefing={getBriefing()}
        background={backgroundJobsOff() ? "jobs-off" : dataFreezeActive() ? "frozen" : "on"}
      />
    </Shell>
  );
}
