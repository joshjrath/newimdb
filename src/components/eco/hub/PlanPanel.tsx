"use client";
import { useState } from "react";
import type { ReleaseEvent } from "@/lib/repo/eco/plans";
import { useEco } from "./useEco";

const LANES: [string, string][] = [["up_next", "Up next"], ["high", "High priority"], ["normal", "Queue"], ["someday", "Someday"]];
const PRECISION_HINT: Record<string, string> = { day: "YYYY-MM-DD", month: "YYYY-MM", quarter: "YYYY-Q1", year: "YYYY", unknown: "" };

/** Queue and plan shortcuts plus official release dates (with how precise each date is). */
export function PlanPanel({ mediaId, type, queuedLane, releases }: { mediaId: number; type: string; queuedLane: string | null; releases: ReleaseEvent[] }) {
  const { busy, run } = useEco();
  const [planOn, setPlanOn] = useState("");
  const [rel, setRel] = useState({ kind: "release", title: "", date: "", precision: "day", status: "scheduled" });
  const planKind = type === "game" ? "play" : ["book", "manga", "comic"].includes(type) ? "read" : "watch";

  return (
    <section className="panel eco-panel" aria-labelledby={`plan-h-${mediaId}`}>
      <header className="eco-head"><h2 id={`plan-h-${mediaId}`}>Queue &amp; dates</h2></header>
      <div className="toolbar" role="group" aria-label="Queue">
        {LANES.map(([k, l]) => (
          <button key={k} className="btn small" aria-pressed={queuedLane === k} disabled={busy} onClick={() => run("queue.add", { mediaId, lane: k }, { ok: `In ${l}.` })}>{l}</button>
        ))}
        {queuedLane && <button className="btn small ghost" disabled={busy} onClick={() => run("queue.remove", { mediaId }, { ok: "Removed from queue.", undo: () => ({ action: "queue.add", args: { mediaId, lane: queuedLane } }) })}>Remove from queue</button>}
      </div>
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); if (planOn) run("plan.create", { mediaId, kind: planKind, startsOn: planOn }, { ok: `Planned for ${planOn}.` }).then(() => setPlanOn("")); }}>
        <label className="field"><span>Plan it for</span><input className="input" type="date" value={planOn} onChange={(e) => setPlanOn(e.target.value)} /></label>
        <button className="btn small" disabled={!planOn || busy}>Add plan</button>
        <a className="hint" href="/calendar">Calendar →</a>
      </form>
      <h3>Official release dates</h3>
      {releases.length ? (
        <ul className="release-list">
          {releases.map((r) => (
            <li key={r.id}>
              <b>{r.title ?? r.kind}</b>
              <span>{r.date ?? "Date unknown"}</span>
              <span className="hint">{[r.precision !== "day" && r.precision !== "unknown" && `${r.precision} precision`, r.status, r.previousDate && `was ${r.previousDate}`].filter(Boolean).join(" · ")}</span>
              <button className="btn small ghost push-left" aria-label={`Delete ${r.title ?? r.kind}`} disabled={busy} onClick={() => run("release.delete", { id: r.id }, { ok: "Date deleted.", undo: () => ({ action: "release.add", args: { mediaId, kind: r.kind, title: r.title, date: r.date, precision: r.precision, status: r.status, note: r.note } }) })}>✕</button>
            </li>
          ))}
        </ul>
      ) : <p className="hint">No dates recorded.</p>}
      <form
        className="toolbar"
        aria-label="Add a release date"
        onSubmit={(e) => {
          e.preventDefault();
          run("release.add", { mediaId, kind: rel.kind, title: rel.title || null, date: rel.precision === "unknown" ? null : rel.date || null, precision: rel.precision, status: rel.status }, { ok: "Date added." }).then((r) => r && setRel({ ...rel, title: "", date: "" }));
        }}
      >
        <select className="select" aria-label="Kind" value={rel.kind} onChange={(e) => setRel({ ...rel, kind: e.target.value })}>
          {["release", "launch", "publication", "cinema", "digital", "premiere", "dlc", "volume", "chapter", "issue", "other"].map((k) => <option key={k}>{k}</option>)}
        </select>
        <input className="input grow" aria-label="Label" placeholder="Label (optional)" value={rel.title} onChange={(e) => setRel({ ...rel, title: e.target.value })} />
        <select className="select" aria-label="Precision" value={rel.precision} onChange={(e) => setRel({ ...rel, precision: e.target.value })}>
          {["day", "month", "quarter", "year", "unknown"].map((p) => <option key={p}>{p}</option>)}
        </select>
        {rel.precision !== "unknown" && <input className="input" aria-label={`Date (${PRECISION_HINT[rel.precision]})`} placeholder={PRECISION_HINT[rel.precision]} value={rel.date} onChange={(e) => setRel({ ...rel, date: e.target.value })} />}
        <select className="select" aria-label="Status" value={rel.status} onChange={(e) => setRel({ ...rel, status: e.target.value })}>
          {["scheduled", "delayed", "released", "tba", "cancelled"].map((p) => <option key={p}>{p}</option>)}
        </select>
        <button className="btn small" disabled={busy}>Add</button>
      </form>
    </section>
  );
}
