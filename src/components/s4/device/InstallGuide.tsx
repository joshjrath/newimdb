"use client";
import { useEffect, useState } from "react";

/** Honest install guidance: detects whether you're already in the installed app and which device. */
export function InstallGuide() {
  const [s, setS] = useState<{ standalone: boolean; ios: boolean; ipad: boolean; safari: boolean; sw: boolean } | null>(null);
  useEffect(() => {
    const ua = navigator.userAgent;
    const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const ios = /iPhone|iPod/.test(ua) || ipad;
    setS({
      standalone: window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true,
      ios,
      ipad,
      safari: /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua),
      sw: "serviceWorker" in navigator,
    });
  }, []);
  return (
    <section className="panel dv-install" aria-labelledby="dv-inst-h">
      <h2 id="dv-inst-h">Install on iPhone or iPad</h2>
      {s?.standalone ? (
        <p className="dv-msg ok">You're using the installed app.</p>
      ) : (
        <>
          <ol className="dv-steps">
            <li>Open this site in <strong>Safari</strong>{s?.ios && !s.safari ? " (on iOS 16.4+ other browsers can also add to Home Screen from their Share menu)" : ""}.</li>
            <li>Tap the <strong>Share</strong> button ({s?.ipad ? "top right" : "bottom of the screen"}) — the square with an arrow.</li>
            <li>Choose <strong>Add to Home Screen</strong>, check the name “Specular”, tap <strong>Add</strong>.</li>
            <li>Open Specular from your Home Screen. It opens full-screen, without Safari's toolbars.</li>
          </ol>
          <p className="hint">On a Mac with Safari 17+: File → Add to Dock. In Chrome or Edge: the install icon in the address bar.</p>
        </>
      )}
      <p className="hint">
        The installed app is the same private site: you sign in once on it (it keeps its own sign-in, separate from Safari). Updates arrive with each deploy — when one is ready you'll see “New version available — Reload”.
        {s && !s.sw ? " This browser can't run the offline helper, so offline features are unavailable here." : ""}
      </p>
    </section>
  );
}
