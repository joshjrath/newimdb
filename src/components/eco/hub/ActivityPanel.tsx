"use client";
import { useEffect, useState } from "react";
import type { Session } from "@/lib/repo/eco/sessions";
import { fmtMinutes, useEco } from "./useEco";
import { formatElapsed } from "./logic";

/** A clock for a running timer; the start time comes from the database, so it survives reloads. */
function Elapsed({ since }: { since: string }) {
  // Starts empty so the server and browser render the same thing; the clock fills in on mount.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="timer-clock">{now == null ? "…" : formatElapsed(now - Date.parse(since))}</span>;
}

/** Sessions: a timer, a hand-entered log, and the list (recorded time only; nothing estimated). */
export function ActivityPanel({ mediaId, type, sessions, running, posUnit }: { mediaId: number; type: string; sessions: Session[]; running: Session | null; posUnit: "page" | "chapter" | null }) {
  const { busy, run } = useEco();
  const verb = type === "game" ? "Play" : "Read";
  const [log, setLog] = useState({ date: new Date().toISOString().slice(0, 10), minutes: "", to: "", note: "" });
  const [stopTo, setStopTo] = useState("");
  const [edit, setEdit] = useState<number | null>(null);
  const [editVal, setEditVal] = useState({ minutes: "", note: "" });

  const submitLog = (e: React.FormEvent) => {
    e.preventDefault();
    const minutes = Number(log.minutes);
    if (!(minutes > 0)) return;
    run<Session>(
      "session.log",
      { mediaId, input: { startedAt: `${log.date}T12:00:00.000Z`, durationMin: minutes, note: log.note, ...(posUnit && log.to ? { toPos: Number(log.to), unit: posUnit } : {}) } },
      { ok: `Logged ${fmtMinutes(minutes)}.`, undo: (s) => ({ action: "session.delete", args: { id: s.id } }) },
    ).then((r) => r && setLog({ ...log, minutes: "", to: "", note: "" }));
  };

  return (
    <section className="panel eco-panel" aria-labelledby={`act-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`act-h-${mediaId}`}>Sessions</h2>
        <span className="hint">Only time you record counts.</span>
      </header>
      <div className={`timer${running ? " on" : ""}`}>
        {running ? (
          <>
            <span className="pulse" aria-hidden="true" />
            <span>{verb === "Play" ? "Playing" : "Reading"} for <Elapsed since={running.startedAt!} /></span>
            {posUnit && (
              <input className="input num" type="number" min={0} placeholder={posUnit === "page" ? "Page" : "Chapter"} aria-label={`Stopped at ${posUnit}`} value={stopTo} onChange={(e) => setStopTo(e.target.value)} />
            )}
            <button className="btn primary" disabled={busy} onClick={() => run<Session>("timer.stop", { id: running.id, ...(stopTo ? { toPos: Number(stopTo) } : {}) }, { ok: (s) => `Saved ${fmtMinutes(s.durationMin)}.` }).then(() => setStopTo(""))}>Stop</button>
          </>
        ) : (
          <button className="btn primary" disabled={busy} onClick={() => run("timer.start", { mediaId }, { ok: "Timer started. It keeps running if you close the page." })}>
            ▶ Start a {verb.toLowerCase()} timer
          </button>
        )}
      </div>
      <form className="log-form" onSubmit={submitLog} aria-label="Log a session by hand">
        <label className="field"><span>Day</span><input className="input" type="date" value={log.date} onChange={(e) => setLog({ ...log, date: e.target.value })} required /></label>
        <label className="field"><span>Minutes</span><input className="input num" type="number" min={1} max={1440} value={log.minutes} onChange={(e) => setLog({ ...log, minutes: e.target.value })} required /></label>
        {posUnit && <label className="field"><span>Got to {posUnit}</span><input className="input num" type="number" min={0} value={log.to} onChange={(e) => setLog({ ...log, to: e.target.value })} /></label>}
        <label className="field grow"><span>Note</span><input className="input" value={log.note} maxLength={2000} onChange={(e) => setLog({ ...log, note: e.target.value })} /></label>
        <button className="btn" disabled={busy || !log.minutes}>Log</button>
      </form>
      {sessions.filter((s) => !s.running).length > 0 && (
        <ul className="session-list">
          {sessions.filter((s) => !s.running).slice(0, 30).map((s) => (
            <li key={s.id}>
              {edit === s.id ? (
                <form
                  className="toolbar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run<{ before: Session }>("session.update", { id: s.id, patch: { durationMin: editVal.minutes ? Number(editVal.minutes) : null, note: editVal.note } }, { ok: "Session corrected.", undo: (x) => ({ action: "session.update", args: { id: s.id, patch: { durationMin: x.before.durationMin, note: x.before.note } } }) }).then(() => setEdit(null));
                  }}
                >
                  <input className="input num" type="number" min={0} max={1440} aria-label="Minutes" value={editVal.minutes} onChange={(e) => setEditVal({ ...editVal, minutes: e.target.value })} />
                  <input className="input grow" aria-label="Note" value={editVal.note} onChange={(e) => setEditVal({ ...editVal, note: e.target.value })} />
                  <button className="btn small primary" disabled={busy}>Save</button>
                  <button type="button" className="btn small ghost" onClick={() => setEdit(null)}>Cancel</button>
                </form>
              ) : (
                <>
                  <span className="s-day">{(s.startedAt ?? "").slice(0, 10)}</span>
                  <b>{fmtMinutes(s.durationMin)}</b>
                  <span className="hint">{[s.toPos != null && `to ${s.unit ?? ""} ${s.toPos}`, s.source === "timer" && "timer", s.spaceId && "together", s.note].filter(Boolean).join(" · ")}</span>
                  <span className="push-left toolbar">
                    <button className="btn small ghost" onClick={() => { setEdit(s.id); setEditVal({ minutes: String(s.durationMin ?? ""), note: s.note }); }} aria-label={`Edit session on ${(s.startedAt ?? "").slice(0, 10)}`}>Edit</button>
                    <button className="btn small ghost" disabled={busy} aria-label={`Delete session on ${(s.startedAt ?? "").slice(0, 10)}`} onClick={() => run<Session>("session.delete", { id: s.id }, { ok: "Session deleted.", undo: (x) => ({ action: "session.restore", args: { session: x } }) })}>Delete</button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
