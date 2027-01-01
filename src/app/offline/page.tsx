import Link from "next/link";
import { OfflineCapture } from "@/components/s4/device/OfflineCapture";
import { SyncPanel } from "@/components/s4/device/SyncPanel";
import { OfflineReturn } from "@/components/s4/device/OfflineReturn";

export const metadata = { title: "Offline" };

/**
 * The offline shell. Its HTML holds NO personal data (so the service worker may keep a copy);
 * everything shown comes from this device's own IndexedDB, and only for titles you chose.
 */
export default function OfflinePage() {
  return (
    <main id="main" className="dv-offline">
      <header className="dv-offline-head">
        <span className="mark"><span className="mark-glyph" aria-hidden="true" /> Specular</span>
        <OfflineReturn />
      </header>
      <h1>You're offline</h1>
      <p className="hint">Your library pages need a connection. You can still log progress for titles kept on this device; changes sync when you're back online and never overwrite anything changed elsewhere.</p>
      <section className="panel" aria-labelledby="dv-oc-h">
        <h2 id="dv-oc-h">Quick capture</h2>
        <OfflineCapture compact />
      </section>
      <SyncPanel />
      <p className="hint"><Link href="/">Try the home page</Link></p>
    </main>
  );
}
