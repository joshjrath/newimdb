import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { listPasskeys } from "@/lib/s4/device/passkeys";
import { listSubscriptions, pushStatus } from "@/lib/s4/device/push";
import { appVersion } from "@/lib/s4/device/version";
import { InstallGuide } from "@/components/s4/device/InstallGuide";
import { OfflineLibraryPanel } from "@/components/s4/device/OfflineLibraryPanel";
import { OfflineCapture } from "@/components/s4/device/OfflineCapture";
import { SyncPanel } from "@/components/s4/device/SyncPanel";
import { SyncReceiptsPanel } from "@/components/s4/device/SyncReceiptsPanel";
import { listReceipts, receiptSummary } from "@/lib/s4/device/sync";
import { PasskeyPanel } from "@/components/s4/device/PasskeyPanel";
import { PushPanel } from "@/components/s4/device/PushPanel";
import { DeviceMount } from "@/components/s4/device/DeviceMount";

export const metadata = { title: "Devices" };

/** Titles worth keeping offline: in progress, or touched in the last 30 days. */
function candidates() {
  return getDb()
    .prepare(
      `SELECT m.id, m.title, m.type FROM media m LEFT JOIN review r ON r.media_id = m.id
       WHERE r.status = 'watching'
          OR m.id IN (SELECT media_id FROM activity_session WHERE started_at > date('now','-30 days'))
       ORDER BY m.updated_at DESC LIMIT 60`,
    )
    .all() as { id: number; title: string; type: string }[];
}

export default async function DevicesPage() {
  await requireOwnerPage("/studio/devices");
  const push = pushStatus();
  const summary = receiptSummary();
  const receipts = listReceipts({ filter: summary.openConflicts + summary.openRejected > 0 ? "open" : "all", limit: 200 });
  return (
    <Shell active="settings">
      <header className="page-head">
        <div>
          <h1>Devices</h1>
          <p className="sub">Install on iPhone and iPad, work offline, passkeys and push. Version {appVersion()}.</p>
        </div>
      </header>
      <DeviceMount />
      <div className="stack dv-grid">
        <InstallGuide />
        <SyncPanel />
        <SyncReceiptsPanel initial={receipts} summary={summary} />
        <section className="panel" aria-labelledby="dv-qc-h">
          <h2 id="dv-qc-h">Offline quick capture</h2>
          <OfflineCapture />
        </section>
        <OfflineLibraryPanel candidates={candidates()} />
        <PasskeyPanel initial={listPasskeys()} />
        <PushPanel configured={push.configured} publicKey={push.publicKey} initial={listSubscriptions()} />
        <section className="panel" aria-labelledby="dv-ios-h">
          <h2 id="dv-ios-h">On iPhone and iPad</h2>
          <ul className="dv-facts">
            <li><strong>Calendar:</strong> <a href="/api/calendar/ics" download>download your release calendar (.ics)</a> and open it to add the events to Calendar.</li>
            <li><strong>Shortcuts:</strong> the Shortcuts app's “Open URLs” action can open <code>/?capture=1</code>, <code>/queue</code> or <code>/search</code> on this site. Long-press the installed app's icon for the same shortcuts where the system offers them.</li>
            <li><strong>Sharing:</strong> share buttons use the system share sheet for things you chose to share (share links, exported images).</li>
            <li><strong>Haptics:</strong> Safari on iPhone doesn't let web apps vibrate (no Vibration API), so Specular doesn't pretend to.</li>
            <li><strong>Background sync:</strong> iOS doesn't run web apps in the background and Specular doesn't claim to. Changes saved on this device are sent when you open Specular, bring it back to the foreground, or your connection returns while it's open.</li>
          </ul>
        </section>
      </div>
    </Shell>
  );
}
