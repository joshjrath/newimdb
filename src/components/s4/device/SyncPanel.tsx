"use client";
import { useCallback, useEffect, useState } from "react";
import { discard, downloadUnresolved, flush, isUnresolved, listOps, onQueue, QueueError, resolveConflict, retryNow, stateText, type QueuedOp } from "@/lib/s4/device/client/queue";

const SHORT: Record<QueuedOp["state"], string> = { pending: "On this device", failed: "On this device · retrying", synced: "Saved to the server", conflict: "Needs your choice", rejected: "Not saved", resolved: "Resolved" };

type ServerView = { title?: string; rating?: number | null; status?: string | null; updatedAt?: string | null; version?: string; kind?: string | null; canApplyMine?: boolean; suggestion?: { target: Record<string, number>; label: string } | null } | null;

/**
 * Sync status on this device. It always says plainly whether a change is only "Saved on this
 * device (not yet on the server)" or "Saved to the server". Nothing unsaved is ever dropped on its
 * own: you can retry, settle a conflict, export the changes to a file, and only then discard them
 * (with a confirmation).
 */
export function SyncPanel() {
  const [ops, setOps] = useState<QueuedOp[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; tone?: "ok" | "err" } | null>(null);
  const [online, setOnline] = useState(true);
  const [confirming, setConfirming] = useState<string | null>(null);
  const load = useCallback(() => void listOps().then(setOps).catch(() => {}), []);
  useEffect(() => {
    load();
    setOnline(navigator.onLine);
    const on = () => setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    const a = onQueue("change", load);
    const b = onQueue("auth", () => setNote({ text: "Your session has ended. Sign in again to send these — nothing has been lost.", tone: "err" }));
    return () => {
      a();
      b();
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, [load]);

  const open = ops.filter(isUnresolved);
  const waiting = open.filter((o) => o.state === "pending" || o.state === "failed");
  const history = ops.filter((o) => !isUnresolved(o)).slice(-20).reverse();

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      setNote({ text: e instanceof QueueError || e instanceof Error ? e.message : "Something went wrong. Nothing was lost.", tone: "err" });
    } finally {
      setBusy(null);
      load();
    }
  };

  return (
    <section className="panel dv-sync s5y-sync" id="sync" aria-labelledby="dv-sync-h">
      <div className="dv-head">
        <h2 id="dv-sync-h">Sync status</h2>
        <div className="dv-actions">
          {open.length > 0 && (
            <button type="button" className="btn small ghost" onClick={() => act("export", async () => setNote({ text: `Exported ${await downloadUnresolved()} unsaved change(s) to a file.`, tone: "ok" }))}>Export unsaved changes</button>
          )}
          <button type="button" className="btn small" disabled={busy !== null || !online || !waiting.length} onClick={() => act("sync", async () => {
            const r = await flush(true);
            setNote(r.auth ? { text: "Sign in again to send these — nothing has been lost.", tone: "err" } : r.offline || r.failed ? { text: "Couldn't reach the server. Everything is still saved on this device.", tone: "err" } : { text: `Sent ${r.sent}: ${r.applied} saved to the server${r.conflicts ? `, ${r.conflicts} need your choice` : ""}${r.rejected ? `, ${r.rejected} not saved` : ""}.`, tone: "ok" });
          })}>{busy === "sync" ? "Syncing…" : "Sync now"}</button>
        </div>
      </div>
      <p className="s5y-summary" data-testid="sync-summary">
        {open.length === 0 ? (
          <><span className="s5y-dot ok" aria-hidden="true" />Everything on this device is saved to the server.</>
        ) : (
          <><span className={`s5y-dot ${open.some((o) => o.state === "conflict" || o.state === "rejected") ? "warn" : "info"}`} aria-hidden="true" />
            {waiting.length > 0 && `${waiting.length} saved on this device (not yet on the server). `}
            {open.filter((o) => o.state === "conflict").length > 0 && `${open.filter((o) => o.state === "conflict").length} need your choice. `}
            {open.filter((o) => o.state === "rejected").length > 0 && `${open.filter((o) => o.state === "rejected").length} not saved.`}
          </>
        )}
      </p>
      <p className="hint">{online ? "Online." : "Offline — changes are kept on this device and sent when you're back online (or next time you open Specular)."} The server is the source of truth: a change made elsewhere is never silently overwritten.</p>
      {note && <p className={`dv-msg ${note.tone ?? ""}`} role="status">{note.text}</p>}
      {open.length > 0 && (
        <ul className="dv-ops" aria-label="Changes not yet saved on the server">
          {open.map((o) => {
            const server = o.server as ServerView;
            return (
              <li key={o.opId} className={`dv-op s-${o.state}`} data-state={o.state}>
                <div className="s5y-op-head">
                  <strong>{o.label}</strong>
                  <span className={`pill dv-state s-${o.state}`}>{SHORT[o.state]}</span>
                </div>
                <p className="s5y-state">{stateText(o)} · <span className="hint">captured {new Date(o.createdAt).toLocaleString()}</span></p>
                {o.message && o.state !== "pending" && <p className="hint">{o.message}</p>}
                {o.state === "conflict" && (
                  <div className="s5y-conflict" role="group" aria-label={`Resolve: ${o.label}`}>
                    <ServerSummary server={server} />
                    <div className="dv-actions">
                      <button type="button" className="btn small" disabled={!online || busy !== null} onClick={() => act(o.opId, () => resolveConflict(o.opId, "server"))}>Keep the server's version</button>
                      {server?.canApplyMine && (
                        server.kind === "unpinned" && server.suggestion ? (
                          <button type="button" className="btn small primary" disabled={!online || busy !== null} onClick={() => act(o.opId, () => resolveConflict(o.opId, "mine", server.suggestion!.target))}>Apply to {server.suggestion.label}</button>
                        ) : (
                          <button type="button" className="btn small primary" disabled={!online || busy !== null} onClick={() => act(o.opId, () => resolveConflict(o.opId, "mine"))}>Apply mine as a new change</button>
                        )
                      )}
                    </div>
                    {!online && <p className="hint">Connect to choose. Your change stays on this device meanwhile.</p>}
                  </div>
                )}
                <div className="dv-actions">
                  {o.state === "failed" && <button type="button" className="btn small" onClick={() => act(o.opId, () => retryNow(o.opId))} disabled={!online || busy !== null}>Retry now</button>}
                  {confirming === o.opId ? (
                    <span className="s5y-confirm" role="alertdialog" aria-label="Discard this change?">
                      <span>Discard “{o.label}”? It isn't saved on the server and can't be recovered.</span>
                      <button type="button" className="btn small ghost" onClick={() => act("export", async () => void (await downloadUnresolved()))}>Export first</button>
                      <button type="button" className="btn small danger" onClick={() => act(o.opId, async () => { await discard(o.opId, { confirmed: true }); setConfirming(null); })}>Discard</button>
                      <button type="button" className="btn small" onClick={() => setConfirming(null)}>Cancel</button>
                    </span>
                  ) : (
                    <button type="button" className="btn small ghost" onClick={() => setConfirming(o.opId)}>{o.state === "rejected" ? "Dismiss…" : "Discard…"}</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {history.length > 0 && (
        <details className="dv-history">
          <summary>Recently settled on this device ({history.length})</summary>
          <ul>{history.map((o) => <li key={o.opId} data-state={o.state}>{o.label} — <span className="hint">{stateText(o)}</span></li>)}</ul>
        </details>
      )}
    </section>
  );
}

function ServerSummary({ server }: { server: ServerView }) {
  if (!server) return <p className="hint">The title no longer exists on the server, so there's nothing to apply this to.</p>;
  return (
    <p className="s5y-server">
      <span className="hint">On the server now:</span> {server.title}
      {server.rating != null ? ` · ${server.rating}★` : ""}
      {server.status ? ` · ${server.status.replace("_", " ")}` : ""}
      {server.updatedAt ? ` · changed ${new Date(server.updatedAt).toLocaleString()}` : ""}
    </p>
  );
}
