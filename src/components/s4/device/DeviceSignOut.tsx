"use client";
import { useState } from "react";
import { Sheet } from "@/components/ui/Sheet";

/**
 * Sign out, and take this device's private copies with you: the offline library, artwork, the
 * change queue and cached app files. If some changes are saved only on this device (not yet on
 * the server), you're told first and can export them to a file or go and sync them; signing out
 * then removes them only because you confirmed it.
 */
export function DeviceSignOutButton() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState(false);

  const signOut = async () => {
    setBusy(true);
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
    await import("@/lib/s4/device/client/library").then((m) => m.clearDeviceData({ discardQueue: true })).catch(() => {});
    window.location.href = "/login";
  };

  return (
    <>
      <button
        type="button"
        data-testid="sign-out"
        onClick={async () => {
          const n = await import("@/lib/s4/device/client/queue").then((m) => m.pendingCount()).catch(() => 0);
          if (!n) return void signOut();
          setCount(n);
          setExported(false);
          setOpen(true);
        }}
      >
        Sign out
      </button>
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="Changes not saved on the server">
        <div className="s5y-signout" role="alert">
          <p>
            <strong>{count} change{count === 1 ? " is" : "s are"} saved only on this device</strong> and {count === 1 ? "isn't" : "aren't"} on the server yet (waiting to send,
            needing your choice, or refused). Signing out removes {count === 1 ? "it" : "them"} from this device.
          </p>
          <p className="hint">Export them to a file to keep a copy, or go to Sync status to send or settle them first.</p>
          {exported && <p className="dv-msg ok" role="status">Exported to a file.</p>}
          <div className="sheet-actions">
            <button type="button" className="btn" disabled={busy} onClick={async () => {
              const m = await import("@/lib/s4/device/client/queue");
              await m.downloadUnresolved();
              setExported(true);
            }}>Export to a file</button>
            <a className="btn" href="/studio/devices#sync" onClick={() => setOpen(false)}>Go to Sync status</a>
          </div>
          <div className="sheet-actions">
            <button type="button" className="btn danger" disabled={busy} onClick={signOut}>{busy ? "Signing out…" : `Sign out and remove ${count === 1 ? "it" : "them"}`}</button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      </Sheet>
    </>
  );
}
