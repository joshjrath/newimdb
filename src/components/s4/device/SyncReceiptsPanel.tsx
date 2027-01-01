"use client";
import { useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { onQueue } from "@/lib/s4/device/client/queue";
import type { ReceiptInfo } from "@/lib/s4/device/sync";

type Summary = { total: number; applied: number; openConflicts: number; openRejected: number };

const OUTCOME: Record<ReceiptInfo["status"], string> = { applied: "Applied", conflict: "Conflict", rejected: "Rejected" };
const RESOLUTION: Record<string, string> = { server: "kept the server's version", mine: "applied yours deliberately", acknowledged: "dismissed" };

/**
 * The server's own record of every change devices sent: what really happened to each one
 * (applied, rejected, conflict) and how conflicts were settled. Open items can be settled here by
 * keeping the server's version; applying a device's version needs that device (it holds the change).
 */
export function SyncReceiptsPanel({ initial, summary: initialSummary }: { initial: ReceiptInfo[]; summary: Summary }) {
  const [rows, setRows] = useState(initial);
  const [summary, setSummary] = useState(initialSummary);
  const [filter, setFilter] = useState<"open" | "all">(initialSummary.openConflicts + initialSummary.openRejected > 0 ? "open" : "all");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const reload = async (f = filter) => {
    const r = await eco<{ receipts: ReceiptInfo[]; summary: Summary }>("sync.receipts", { filter: f, limit: 200 });
    setRows(r.receipts);
    setSummary(r.summary);
  };
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  // When this device's queue changes (a capture synced, a conflict settled here), the server's receipts may
  // have changed too: refresh so a conflict resolved on this device doesn't stay listed as waiting.
  const filterRef = useRef(filter);
  filterRef.current = filter;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onQueue("change", () => {
      clearTimeout(t);
      t = setTimeout(() => { if (navigator.onLine) void reloadRef.current(filterRef.current).catch(() => {}); }, 400);
    });
    return () => { clearTimeout(t); off(); };
  }, []);
  const settle = async (opId: string, choice: "server" | "acknowledge") => {
    setBusy(opId);
    setMsg(null);
    try {
      await eco("sync.resolve", { opId, choice });
      await reload();
      setMsg(choice === "server" ? "Kept the server's version. Nothing from that change was applied." : "Dismissed. It was never applied; the record is kept.");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const shown = filter === "open" ? rows.filter((r) => !r.resolvedAt && r.status !== "applied") : rows;
  const open = summary.openConflicts + summary.openRejected;

  return (
    <section className="panel s5y-receipts" id="receipts" aria-labelledby="s5y-rc-h">
      <div className="dv-head">
        <h2 id="s5y-rc-h">On the server</h2>
        <div className="s5y-seg" role="tablist" aria-label="Which changes">
          {(["open", "all"] as const).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} className={`chip${filter === f ? " on" : ""}`} onClick={() => { setFilter(f); void reload(f); }}>
              {f === "open" ? `Waiting for you${open ? ` (${open})` : ""}` : "All received"}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">
        {summary.total === 0
          ? "No device has sent offline changes yet."
          : `${summary.applied} of ${summary.total} received change${summary.total === 1 ? "" : "s"} applied. Every change is recorded with what really happened to it, so a device resending one never applies it twice.`}
      </p>
      {msg && <p className="dv-msg" role="status">{msg}</p>}
      {shown.length === 0 ? (
        <div className="s5y-empty">
          <strong>{filter === "open" ? "Nothing is waiting for you." : "Nothing received yet."}</strong>
          <span className="hint">{filter === "open" ? "Conflicts and refused changes from your devices would appear here." : "Changes you make offline on a phone or tablet appear here once they reach the server."}</span>
        </div>
      ) : (
        <ul className="s5y-rlist" aria-label={filter === "open" ? "Changes waiting for you" : "Changes received"}>
          {shown.map((r) => (
            <li key={r.opId} className={`s5y-r s-${r.status}${r.resolvedAt ? " settled" : ""}`} data-status={r.status}>
              <div className="s5y-r-main">
                <strong>{r.label}{r.title ? ` · ${r.title}` : ""}</strong>
                <span className="hint">{new Date(r.receivedAt).toLocaleString()} · {r.origin === "offline" ? "offline sync" : "Quick Capture"} · device {r.deviceId.slice(0, 10)}</span>
                {r.message && r.status !== "applied" && <span className="hint">{r.message}</span>}
                {r.status === "conflict" && !r.resolvedAt && r.server && (
                  <span className="hint">On the server now: {(r.server as { rating?: number | null }).rating != null ? `${(r.server as { rating: number }).rating}★` : "no rating"}{(r.server as { status?: string | null }).status ? ` · ${(r.server as { status: string }).status.replace("_", " ")}` : ""}</span>
                )}
              </div>
              <span className={`pill s5y-out s-${r.status}`}>{OUTCOME[r.status]}{r.resolvedAt && r.resolution ? ` · ${RESOLUTION[r.resolution] ?? r.resolution}` : ""}</span>
              {!r.resolvedAt && r.status === "conflict" && (
                <div className="dv-actions">
                  <button type="button" className="btn small" disabled={busy !== null} onClick={() => settle(r.opId, "server")}>Settle here: keep what the server has</button>
                  <span className="hint">To apply the device's version, open Devices on that device.</span>
                </div>
              )}
              {!r.resolvedAt && r.status === "rejected" && r.origin === "offline" && (
                <div className="dv-actions">
                  <button type="button" className="btn small ghost" disabled={busy !== null} onClick={() => settle(r.opId, "acknowledge")}>Dismiss</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
