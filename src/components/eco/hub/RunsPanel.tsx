"use client";
import { useEffect, useState } from "react";
import type { Run } from "@/lib/repo/eco/runs";
import type { Edition } from "@/lib/repo/eco/works";
import { fmtMinutes, useEco } from "./useEco";
import { editionPercent } from "./logic";

const OUTCOME_LABEL: Record<string, string> = { active: "In progress", paused: "Paused", finished: "Finished", main_story: "Main story done", full: "100% complete", abandoned: "Abandoned" };

/**
 * Playthroughs (games) and read-throughs (books). Completion % is what you set; playtime is the
 * sum of recorded sessions. Pages/minutes are positions in a chosen edition.
 */
export function RunsPanel({ mediaId, type, runs, editions, completionLevel }: { mediaId: number; type: "game" | "book"; runs: Run[]; editions: Edition[]; completionLevel: string | null }) {
  const { busy, run } = useEco();
  const current = [...runs].reverse().find((r) => r.outcome === "active" || r.outcome === "paused") ?? null;
  const noun = type === "game" ? "playthrough" : "read-through";
  const update = (r: Run, patch: Record<string, unknown>, ok: string) =>
    run<{ before: Run; after: Run }>("run.update", { id: r.id, patch, expected: r.updatedAt }, { ok, undo: (x) => ({ action: "run.restore", args: { before: x.before, expected: x.after.updatedAt } }) });
  const totalMin = runs.reduce((a, r) => a + r.minutes, 0);

  return (
    <section className="panel eco-panel" aria-labelledby={`runs-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`runs-h-${mediaId}`}>{type === "game" ? "Playthroughs" : "Reading"}</h2>
        <span className="hint">
          {type === "game" ? `Playtime ${fmtMinutes(totalMin)} (recorded sessions)` : `Reading time ${fmtMinutes(totalMin)} (recorded)`}
          {completionLevel && ` · ${completionLevel === "full" ? "100% completed" : "Main story finished"}`}
        </span>
      </header>
      {current ? (
        <CurrentRun key={current.id} r={current} type={type} editions={editions} busy={busy} update={update} />
      ) : (
        <p className="hint">{runs.length ? `No ${noun} in progress.` : `You haven't started this yet.`}</p>
      )}
      <div className="toolbar">
        <button className="btn primary" disabled={busy} onClick={() => run("run.start", { mediaId, input: {} }, { ok: runs.length ? `Started ${noun} #${runs.length + 1}.` : `Started.` })}>
          {runs.length ? (type === "game" ? "Start a replay" : "Start a reread") : type === "game" ? "Start playing" : "Start reading"}
        </button>
      </div>
      {runs.length > 0 && (
        <ol className="run-list" aria-label={`All ${noun}s`}>
          {[...runs].reverse().map((r) => (
            <li key={r.id} className={`run-row o-${r.outcome}`}>
              <b>#{r.number}</b>
              <span>{OUTCOME_LABEL[r.outcome]}</span>
              <span className="hint">
                {[r.startedOn && `from ${r.startedOn}`, r.finishedOn && `to ${r.finishedOn}`, r.editionLabel, r.percent != null && `${r.percent}%`, r.positionPercent != null && `${r.positionPercent}% of edition`, r.minutes ? fmtMinutes(r.minutes) : null].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function CurrentRun({ r, type, editions, busy, update }: { r: Run; type: "game" | "book"; editions: Edition[]; busy: boolean; update: (r: Run, patch: Record<string, unknown>, ok: string) => void }) {
  const edition = editions.find((e) => e.id === r.editionId) ?? null;
  const audio = edition?.format === "audiobook";
  const unit = type === "game" ? "percent" : audio ? "minute" : "page";
  const max = type === "game" ? 100 : audio ? (edition?.durationMin ?? 0) : (edition?.pageCount ?? r.editionPages ?? 0);
  const saved = type === "game" ? (r.percent ?? 0) : (r.position ?? 0);
  const [v, setV] = useState(saved);
  useEffect(() => setV(saved), [saved]);
  const dirty = v !== saved;
  const save = () => update(r, type === "game" ? { percent: v } : { position: v, positionUnit: unit }, type === "game" ? `Completion set to ${v}%.` : `At ${unit} ${v}.`);
  const pct = editionPercent(v, max);

  return (
    <div className="current-run stack">
      <div className="run-title">
        <b>{type === "game" ? "Playthrough" : "Read-through"} #{r.number}</b>
        <span className={`pill ${r.outcome === "paused" ? "on_hold" : "watching"}`}>{OUTCOME_LABEL[r.outcome]}</span>
        {r.startedOn && <span className="hint">since {r.startedOn}</span>}
      </div>
      {type === "book" && (
        <label className="field">
          <span>Edition</span>
          <select className="select" value={r.editionId ?? ""} disabled={busy} onChange={(e) => update(r, { editionId: e.target.value ? Number(e.target.value) : null }, "Edition changed.")}>
            <option value="">Not set</option>
            {editions.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label} ({e.format}{e.pageCount ? `, ${e.pageCount} pages` : ""}{e.durationMin ? `, ${Math.round(e.durationMin / 60)} h` : ""})
              </option>
            ))}
          </select>
          {!editions.length && <span className="hint">Add an edition below to track pages or audiobook time.</span>}
        </label>
      )}
      {(type === "game" || max > 0) ? (
        <div className="run-slider">
          <label className="field grow">
            <span>{type === "game" ? "Completion (you set this; playtime is separate)" : audio ? "Listened to" : "Page"}</span>
            <input type="range" min={0} max={max} step={1} value={v} onChange={(e) => setV(Number(e.target.value))} aria-valuetext={type === "game" ? `${v}%` : `${v} of ${max}`} />
          </label>
          <input className="input num" type="number" min={0} max={max} value={v} aria-label={type === "game" ? "Completion percent" : audio ? "Minutes listened" : "Page number"} onChange={(e) => setV(Math.max(0, Math.min(max, Number(e.target.value) || 0)))} />
          <span className="hint">{type === "game" ? "%" : audio ? `of ${max} min` : `of ${max}`}{type !== "game" && pct != null ? ` · ${pct}%` : ""}</span>
          <button className="btn small primary" disabled={!dirty || busy} onClick={save}>Save</button>
        </div>
      ) : (
        <label className="field">
          <span>Page</span>
          <div className="toolbar">
            <input className="input num" type="number" min={0} value={v} onChange={(e) => setV(Math.max(0, Number(e.target.value) || 0))} aria-label="Page number" />
            <button className="btn small primary" disabled={!dirty || busy} onClick={save}>Save</button>
          </div>
        </label>
      )}
      <div className="toolbar" role="group" aria-label="Finish or pause">
        {r.outcome === "paused" ? (
          <button className="btn small" disabled={busy} onClick={() => update(r, { outcome: "active" }, "Resumed.")}>Resume</button>
        ) : (
          <button className="btn small" disabled={busy} onClick={() => update(r, { outcome: "paused" }, "Paused.")}>Pause</button>
        )}
        {type === "game" ? (
          <>
            <button className="btn small" disabled={busy} onClick={() => update(r, { outcome: "main_story" }, "Main story finished.")}>Finished main story</button>
            <button className="btn small" disabled={busy} onClick={() => update(r, { outcome: "full", percent: 100 }, "100% complete.")}>100% complete</button>
          </>
        ) : (
          <button className="btn small" disabled={busy} onClick={() => update(r, { outcome: "finished" }, "Finished.")}>Finished</button>
        )}
        <button className="btn small ghost" disabled={busy} onClick={() => update(r, { outcome: "abandoned" }, "Marked abandoned.")}>Abandon</button>
      </div>
    </div>
  );
}
