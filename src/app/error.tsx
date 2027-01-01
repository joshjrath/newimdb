"use client";
import { useEffect, useState } from "react";

/** Shown instead of a bare "Application error": what happened, and what to try. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [health, setHealth] = useState<{ ok: boolean; error?: string; diskFreeMb?: number; errors?: { digest: string | null; message: string; path: string }[] } | null>(null);
  useEffect(() => {
    fetch("/api/health", { cache: "no-store" })
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => {});
  }, []);
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  const hit = health?.errors?.find((x) => x.digest === error.digest) ?? null;
  return (
    <main id="main" className="ux-bare">
      <div className="ux-error" data-page="error" role="alert">
        <div className="ux-error-card">
          <p className="ux-error-code">Something went wrong</p>
          <h1>This page couldn&apos;t load.</h1>
          <p>Your library is safe: nothing was changed or lost. Trying again usually works.</p>
          {offline && <p className="notice">You&apos;re offline. Captures you make are kept on this device and sent when you reconnect.</p>}
          {health && !health.ok && <p className="notice">The app can&apos;t open your library right now: {health.error}</p>}
          {health?.diskFreeMb != null && health.diskFreeMb < 200 && (
            <p className="notice">Your data volume is almost full ({health.diskFreeMb} MB free). Increase the volume&apos;s size, then redeploy.</p>
          )}
          <div className="toolbar">
            <button className="btn primary" onClick={reset}>Try again</button>
            <a className="btn ghost" href="/">Go Home</a>
            <a className="btn ghost" href="/studio/health">Library health</a>
          </div>
          {hit && (
            <p className="notice">
              What broke: <code>{hit.message}</code> on <code>{hit.path}</code>
            </p>
          )}
          {error.digest && <p className="hint">Error code {error.digest}</p>}
        </div>
      </div>
    </main>
  );
}
