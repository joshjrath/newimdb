"use client";
import { useEffect, useState } from "react";

type Sub = { id: number; service: string; label: string; createdAt: string; revokedAt: string | null };
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/**
 * Web Push. On iPhone/iPad this works only in the app added to your Home Screen (iOS/iPadOS 16.4+),
 * after you tap "Turn on" and allow it. Needs VAPID keys on the server; otherwise it says so.
 */
export function PushPanel({ configured, publicKey, initial }: { configured: boolean; publicKey: string | null; initial: Sub[] }) {
  const [subs, setSubs] = useState(initial);
  const [env, setEnv] = useState<{ supported: boolean; standalone: boolean; ios: boolean; permission: string }>({ supported: true, standalone: false, ios: false, permission: "default" });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setEnv({ supported: "PushManager" in window && "serviceWorker" in navigator && "Notification" in window, standalone, ios, permission: "Notification" in window ? Notification.permission : "unsupported" });
  }, []);
  const active = subs.filter((s) => !s.revokedAt);
  const turnOn = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error("Notifications weren't allowed. You can change this in your device settings.");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(publicKey!) });
      const j = sub.toJSON();
      const r = await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, label: env.ios ? (navigator.maxTouchPoints > 1 && /Macintosh|iPad/.test(navigator.userAgent) ? "iPad" : "iPhone") : "Browser" }) });
      const out = await r.json();
      if (!r.ok) throw new Error(out.error);
      setSubs(out.subscriptions);
      setMsg("Push is on for this device.");
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <section className="panel dv-push" aria-labelledby="dv-push-h">
      <h2 id="dv-push-h">Push notifications</h2>
      {!configured ? (
        <p className="hint"><span className="pill">Unconfigured</span> The server has no VAPID keys, so nothing can be sent. Notifications still appear in the in-app inbox. (Owner setup: see docs/sprint04/IOS_PWA.md.)</p>
      ) : (
        <>
          <p className="hint">Sends your opted-in notifications to this device. Off until you turn it on; the in-app inbox keeps working either way.</p>
          {env.ios && !env.standalone && <p className="dv-msg">On iPhone and iPad, push works only in the app added to your Home Screen (iOS 16.4 or later). Install it first — see “Install on iPhone or iPad”.</p>}
          {!env.supported && !(env.ios && !env.standalone) && <p className="dv-msg">This browser doesn't support web push.</p>}
          {msg && <p className="dv-msg" role="status">{msg}</p>}
          <div className="dv-actions">
            {env.supported && publicKey && <button type="button" className="btn small primary" disabled={busy} onClick={turnOn}>Turn on for this device</button>}
            {active.length > 0 && <button type="button" className="btn small" disabled={busy} onClick={async () => { const r = await fetch("/api/push/test", { method: "POST" }); const j = await r.json(); setMsg(r.ok ? `Sent ${j.sent}${j.failed ? `, ${j.failed} failed` : ""}${j.removed ? `, ${j.removed} expired removed` : ""}.` : j.error); }}>Send a test</button>}
          </div>
        </>
      )}
      {subs.length > 0 && (
        <ul className="dv-keys">
          {subs.map((s) => (
            <li key={s.id} className={s.revokedAt ? "revoked" : ""}>
              <div><strong>{s.label || "Device"}</strong><span className="hint"> · {s.service} · since {new Date(s.createdAt).toLocaleDateString()}{s.revokedAt ? " · off" : ""}</span></div>
              {!s.revokedAt && <button type="button" className="btn small ghost" onClick={async () => { const r = await fetch("/api/push/unsubscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: s.id }) }); if (r.ok) setSubs((await r.json()).subscriptions); }}>Turn off</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
