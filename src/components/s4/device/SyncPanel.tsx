"use client";
import { useCallback, useEffect, useState } from "react";
import { discard, flush, listOps, onQueue, resolveConflict, retryNow, type QueuedOp } from "@/lib/s4/device/client/queue";

const STATE_LABEL: Record<QueuedOp["state"], string> = { pending: "Waiting", synced: "Synced", failed: "Will retry", conflict: "Needs you", rejected: "Not applied", resolved: "Resolved" };

/** Sync status on this device: what's waiting, what synced, and conflicts for you to settle. */
export function SyncPanel() {
  const [ops, setOps] = useState<QueuedOp[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const load = useCallback(() => void listOps().then(setOps).catch(() => {}), []);
  useEffect(() => {
    load();
    setOnline(navigator.onLine);
    const on = () => setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    const a = onQueue("change", load);
    const b = onQueue("auth", () => setNote("Your session has ended. Sign in again to send these — nothing has been lost."));
    return () => {
      a();
      b();
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, [load]);

  const open = ops.filter((o) => o.state !== "synced" && o.state !== "resolved");
  const history = ops.filter((o) => o.state === "synced" || o.state === "resolved").slice(-20).reverse();

  return (
    <section className="panel dv-sync" id="sync" aria-labelledby="dv-sync-h">
      <div className="dv-head">
        <h2 id="dv-sync-h">Sync status</h2>
        <button type="button" className="btn small" disabled={busy || !online || !open.some((o) => o.state === "pending" || o.state === "failed")} onClick={async () => {
          setBusy(true);
          const r = await flush(true);
          setBusy(false);
          setNote(r.auth ? "Sign in again to send these — nothing has been lost." : r.offline ? "Still offline." : `Sent ${r.sent}: ${r.applied} applied${r.conflicts ? `, ${r.conflicts} need you` : ""}${r.rejected ? `, ${r.rejected} not applied` : ""}.`);
        }}>{busy ? "Syncing…" : "Sync now"}</button>
      </div>
      <p className="hint">{online ? "Online." : "Offline — captures are kept on this device."} The server is always the source of truth: a change made elsewhere is never silently overwritten.</p>
      {note && <p className="dv-msg" role="status">{note}</p>}
      {open.length === 0 ? (
        <p className="hint">Nothing waiting on this device.</p>
      ) : (
        <ul className="dv-ops">
          {open.map((o) => (
            <li key={o.opId} className={`dv-op s-${o.state}`}>
              <div>
                <strong>{o.label}</strong>
                <span className="hint"> · {new Date(o.createdAt).toLocaleString()}</span>
                <span className={`pill dv-state s-${o.state}`}>{STATE_LABEL[o.state]}</span>
              </div>
              {o.message && <p className="hint">{o.message}</p>}
              {o.state === "conflict" && (
                <div className="dv-actions" role="group" aria-label="Resolve conflict">
                  <ServerSummary server={o.server} />
                  <button type="button" className="btn small" onClick={() => resolveConflict(o.opId, "server")}>Keep the server's version</button>
                  <button type="button" className="btn small primary" onClick={() => resolveConflict(o.opId, "mine")}>Apply mine as a new change</button>
                </div>
              )}
              {o.state === "failed" && <button type="button" className="btn small" onClick={() => retryNow(o.opId)} disabled={!online}>Retry now</button>}
              {(o.state === "pending" || o.state === "failed" || o.state === "rejected") && (
                <button type="button" className="btn small ghost" onClick={() => { if (confirm(`Discard “${o.label}”? It hasn't been saved to your library.`)) void discard(o.opId); }}>Discard</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {history.length > 0 && (
        <details className="dv-history">
          <summary>Recently synced on this device ({history.length})</summary>
          <ul>{history.map((o) => <li key={o.opId}>{o.label} — <span className="hint">{STATE_LABEL[o.state]}{o.message ? `: ${o.message}` : ""}</span></li>)}</ul>
        </details>
      )}
    </section>
  );
}

function ServerSummary({ server }: { server: unknown }) {
  const s = server as { title?: string; rating?: number | null; status?: string | null; updatedAt?: string | null } | null;
  if (!s) return <p className="hint">The title no longer exists on the server.</p>;
  return <p className="hint">On the server now: {s.title}{s.rating != null ? ` · ${s.rating}★` : ""}{s.status ? ` · ${s.status}` : ""}{s.updatedAt ? ` · changed ${new Date(s.updatedAt).toLocaleString()}` : ""}</p>;
}
