"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { enqueue, flush, onQueue, pendingCount, type OfflineAction } from "@/lib/s4/device/client/queue";
import type { SyncOp } from "@/lib/s4/contracts";

const CAPTURE_LABELS: Record<string, string> = {
  "capture.nextEpisode": "Next episode", "capture.logMovie": "Logged a film", "capture.nextUnit": "Next chapter", "capture.session": "Session",
  "capture.rate": "Rating", "capture.watchlist": "Watchlist", "capture.moment": "Moment", "capture.note": "Note",
};
const captureLabel = (a: string) => CAPTURE_LABELS[a] ?? "Capture";
import { clearOfflineLibrary, offlineItems, refreshOffline } from "@/lib/s4/device/client/library";

/**
 * Per-device runtime, mounted on signed-in pages: registers the service worker (production builds
 * only), offers "New version available — Reload" (never reloads on its own), shows when you're
 * offline or have captures waiting, syncs them when the connection returns, and removes offline
 * library copies if the server says you're signed out.
 */
export function DeviceRuntime({ version }: { version: string }) {
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(0);
  const [update, setUpdate] = useState<"none" | "ready" | "server">("none");
  const [needsAuth, setNeedsAuth] = useState(false);
  const waiting = useRef<ServiceWorker | null>(null);
  const reloading = useRef(false);

  // Only one runtime per page, even if mounted twice (Shell + a page that includes it).
  const [primary, setPrimary] = useState(false);
  useEffect(() => {
    const w = window as Window & { __specularDevice?: boolean };
    if (w.__specularDevice) return;
    w.__specularDevice = true;
    setPrimary(true);
    return () => {
      w.__specularDevice = false;
    };
  }, []);

  const refreshCount = useCallback(() => void pendingCount().then(setPending).catch(() => {}), []);

  // Let Quick Capture queue captures made while offline (see components/s4/capture/sendCapture.ts).
  useEffect(() => {
    if (!primary) return;
    const g = globalThis as { __specularQueue?: { enqueue: (op: SyncOp) => Promise<void> } };
    g.__specularQueue = {
      enqueue: async (op: SyncOp) => {
        // Keep `at` (when it happened on the device); the same op id lets the server recognise an
        // online attempt that did reach it. The args keep the exact episode/chapter/timer the
        // capture named, so the replay can never land on a different one.
        const { opId: _o, deviceId: _d, ...args } = op.args as Record<string, unknown>;
        void _o; void _d;
        await enqueue(op.action as OfflineAction, args, { label: captureLabel(op.action), opId: op.opId, deviceId: op.deviceId, baseVersion: op.baseVersion ?? null });
      },
    };
    return () => void delete g.__specularQueue;
  }, [primary]);

  useEffect(() => {
    if (!primary) return;
    setOnline(navigator.onLine);
    refreshCount();
    const offQ = onQueue("change", refreshCount);
    const offA = onQueue("auth", () => setNeedsAuth(true));
    const afterFlush = (r: { auth: boolean; sent: number }) => {
      if (!r.auth && r.sent > 0) setNeedsAuth(false);
      refreshCount();
    };
    const goOnline = () => {
      setOnline(true);
      void flush().then(afterFlush, refreshCount);
    };
    const goOffline = () => setOnline(false);
    const visible = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void flush().then(afterFlush, refreshCount);
    };
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(() => {
      if (navigator.onLine) void pendingCount().then((n) => (n ? flush() : undefined));
    }, 60_000);
    return () => {
      offQ();
      offA();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(timer);
    };
  }, [refreshCount, primary]);

  // Session + version check (only when this device holds offline data or queued captures).
  useEffect(() => {
    if (!primary) return;
    let stop = false;
    (async () => {
      const [items, n] = await Promise.all([offlineItems().catch(() => []), pendingCount().catch(() => 0)]);
      if (!navigator.onLine) return;
      const r = await fetch("/api/sync/ping", { credentials: "same-origin", cache: "no-store" }).catch(() => null);
      if (stop || !r) return;
      if (r.status === 401) {
        await clearOfflineLibrary(); // signed out: offline library copies go (unsent captures stay)
        if (n) setNeedsAuth(true);
        return;
      }
      if (r.ok) {
        const { version: running } = (await r.json()) as { version: string };
        if (running && version !== "dev" && running !== version) setUpdate((u) => (u === "none" ? "server" : u));
        setNeedsAuth(false);
        if (n) void flush().then(refreshCount, refreshCount);
        if (items.length) void refreshOffline().catch(() => {});
      }
    })();
    return () => {
      stop = true;
    };
  }, [version, refreshCount, primary]);

  // Service worker: production builds on HTTPS/localhost only (dev chunks aren't content-hashed).
  useEffect(() => {
    if (!primary || version === "dev" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
    let cancelled = false;
    const onController = () => {
      if (reloading.current) window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onController);
    navigator.serviceWorker
      .register(`/sw.js?v=${encodeURIComponent(version)}`, { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        const track = (w: ServiceWorker | null) => {
          if (!w) return;
          const check = () => {
            if (w.state === "installed" && navigator.serviceWorker.controller) {
              waiting.current = w;
              setUpdate("ready");
            }
          };
          check();
          w.addEventListener("statechange", check);
        };
        track(reg.waiting ?? reg.installing);
        reg.addEventListener("updatefound", () => track(reg.installing));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onController);
    };
  }, [version, primary]);

  const reload = () => {
    reloading.current = true;
    if (waiting.current) waiting.current.postMessage({ type: "skip-waiting" });
    else window.location.reload();
    window.setTimeout(() => window.location.reload(), 3000); // fallback if no controller change arrives
  };

  if (!primary) return null;
  return (
    <>
      {update !== "none" && (
        <div className="dv-update" role="status">
          <span>New version available.</span>
          <button type="button" className="btn small primary" onClick={reload}>Reload</button>
          <button type="button" className="btn small ghost" onClick={() => setUpdate("none")} aria-label="Later">Later</button>
        </div>
      )}
      {(!online || pending > 0 || needsAuth) && (
        <Link href={needsAuth ? "/login?next=%2Fstudio%2Fdevices" : "/studio/devices#sync"} className={`dv-chip${!online ? " off" : ""}${needsAuth ? " auth" : ""}`} aria-live="polite" data-testid="sync-chip">
          <span className="dv-dot" aria-hidden="true" />
          {needsAuth
            ? `Session ended · sign in to send ${pending || ""} change${pending === 1 ? "" : "s"}`.replace("  ", " ")
            : !online
              ? pending ? `Offline · ${pending} saved on this device` : "Offline"
              : `${pending} not yet on the server`}
        </Link>
      )}
    </>
  );
}
