"use client";
import { useEffect, useState } from "react";
import { passkeysSupported, signInWithPasskey } from "./webauthnClient";

/** "Sign in with a passkey" for the login page. The password form stays right beside it. */
export function PasskeySignIn({ next = "/" }: { next?: string }) {
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setOk(passkeysSupported()), []);
  if (!ok) return null;
  return (
    <div className="dv-pk-signin">
      <button type="button" className="btn glass" disabled={busy} onClick={async () => {
        setBusy(true);
        setErr(null);
        try {
          await signInWithPasskey();
          window.location.href = next.startsWith("/") && !next.startsWith("//") ? next : "/";
        } catch (e) {
          setErr((e as Error).name === "NotAllowedError" ? "Cancelled. You can use your password instead." : (e as Error).message);
          setBusy(false);
        }
      }}>{busy ? "Waiting for your device…" : "Sign in with a passkey"}</button>
      {err && <p className="hint" role="alert">{err}</p>}
    </div>
  );
}
