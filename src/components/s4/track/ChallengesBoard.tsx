"use client";
import Link from "next/link";
import { useState } from "react";
import { useEco } from "@/components/eco/hub/useEco";
import type { Challenge } from "@/lib/s4/track/challenges";
import { METRICS as GOAL_METRICS, METRIC_LABEL as GOAL_LABEL } from "@/lib/s4/track/labels";
import { MEDIA_TYPES, TYPE_LABEL } from "@/lib/domain/types";

type Opt = { id: number; name: string; count: number };
const KIND_LABEL = { range: "Count something between two dates", kind_count: "Finish N titles of one kind", collection: "Work through a collection", franchise: "Work through a franchise" } as const;

/** Challenges: optional, self-set, never nagging. Progress comes from recorded activity only. */
export function ChallengesBoard({ active, history, lists, franchises, today }: { active: Challenge[]; history: Challenge[]; lists: Opt[]; franchises: Opt[]; today: string }) {
  const { busy, run } = useEco();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ kind: "kind_count" as keyof typeof KIND_LABEL, title: "", metric: "books", target: "5", startsOn: today, endsOn: "", mediaType: "anime", listId: String(lists[0]?.id ?? ""), franchiseId: String(franchises[0]?.id ?? ""), everything: true, note: "" });

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    const base = { kind: f.kind, title: f.title, note: f.note || undefined };
    const args =
      f.kind === "range" ? { ...base, metric: f.metric, target: Number(f.target), startsOn: f.startsOn, endsOn: f.endsOn }
      : f.kind === "kind_count" ? { ...base, mediaType: f.mediaType, target: Number(f.target), startsOn: f.startsOn || null, endsOn: f.endsOn || null }
      : f.kind === "collection" ? { ...base, listId: Number(f.listId), everything: f.everything, ...(f.everything ? {} : { target: Number(f.target) }), startsOn: f.startsOn || null, endsOn: f.endsOn || null }
      : { ...base, franchiseId: Number(f.franchiseId), everything: f.everything, ...(f.everything ? {} : { target: Number(f.target) }), startsOn: f.startsOn || null, endsOn: f.endsOn || null };
    run("challenge.create", args, { ok: "Challenge added." }).then((r) => r && (setOpen(false), setF({ ...f, title: "", note: "" })));
  };

  return (
    <>
      <section className="panel trk-ch-new" aria-labelledby="ch-new-h">
        <header className="eco-head">
          <h2 id="ch-new-h">Your challenges</h2>
          <span className="hint">Optional. Nothing is ever marked complete, archived or reminded without you choosing it.</span>
          {!open && <button className="btn small primary push-left" onClick={() => setOpen(true)}>New challenge</button>}
        </header>
        {open && (
          <form className="trk-detail-grid" onSubmit={create} aria-label="New challenge">
            <label className="field wide"><span>Kind</span>
              <select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as keyof typeof KIND_LABEL })}>
                {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k} disabled={(k === "collection" && !lists.length) || (k === "franchise" && !franchises.length)}>{l}</option>)}
              </select>
            </label>
            <label className="field wide"><span>Name</span><input className="input" required maxLength={120} value={f.title} placeholder="e.g. Summer of anime" onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
            {f.kind === "range" && (
              <label className="field"><span>Count</span><select className="select" value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })}>{GOAL_METRICS.map((m) => <option key={m} value={m}>{GOAL_LABEL[m]}</option>)}</select></label>
            )}
            {f.kind === "kind_count" && (
              <label className="field"><span>Kind</span><select className="select" value={f.mediaType} onChange={(e) => setF({ ...f, mediaType: e.target.value })}>{MEDIA_TYPES.map((m) => <option key={m} value={m}>{TYPE_LABEL[m]}</option>)}</select></label>
            )}
            {f.kind === "collection" && (
              <label className="field"><span>Collection</span><select className="select" value={f.listId} onChange={(e) => setF({ ...f, listId: e.target.value })}>{lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}</select></label>
            )}
            {f.kind === "franchise" && (
              <label className="field"><span>Franchise</span><select className="select" value={f.franchiseId} onChange={(e) => setF({ ...f, franchiseId: e.target.value })}>{franchises.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}</select></label>
            )}
            {(f.kind === "collection" || f.kind === "franchise") && (
              <label className="check"><input type="checkbox" checked={f.everything} onChange={(e) => setF({ ...f, everything: e.target.checked })} /> All of it (the target follows it)</label>
            )}
            {!((f.kind === "collection" || f.kind === "franchise") && f.everything) && (
              <label className="field"><span>Target</span><input className="input num" type="number" min={1} required value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} /></label>
            )}
            <label className="field"><span>From{f.kind === "range" ? "" : " (optional)"}</span><input className="input" type="date" required={f.kind === "range"} value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></label>
            <label className="field"><span>Until{f.kind === "range" ? "" : " (optional)"}</span><input className="input" type="date" required={f.kind === "range"} value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></label>
            <label className="field wide"><span>Note</span><input className="input" maxLength={4000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
            <div className="toolbar wide"><button className="btn small primary" disabled={busy || !f.title.trim()}>Add challenge</button><button type="button" className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button></div>
          </form>
        )}
        <p className="hint">Yearly and monthly goals (books, pages, episodes, recorded time) are set in <Link href="/stats#goals">Insights → Goals</Link> and appear here too.</p>
      </section>

      {active.length === 0 ? (
        <div className="empty-state"><p>No active challenges.</p><p className="hint">Try “Finish a collection”, or “5 games between June and August”.</p></div>
      ) : (
        <ul className="trk-ch-list">{active.map((c) => <ChallengeCard key={c.id} c={c} busy={busy} run={run} />)}</ul>
      )}

      {history.length > 0 && (
        <section aria-labelledby="ch-hist-h" className="trk-ch-history">
          <h2 id="ch-hist-h">History &amp; retrospectives</h2>
          <ul className="trk-ch-list">{history.map((c) => <ChallengeCard key={c.id} c={c} busy={busy} run={run} />)}</ul>
        </section>
      )}
    </>
  );
}

function ChallengeCard({ c, busy, run }: { c: Challenge; busy: boolean; run: ReturnType<typeof useEco>["run"] }) {
  const pct = Math.min(100, Math.round((c.current / Math.max(c.target, 1)) * 100));
  const [note, setNote] = useState(c.note);
  const isGoal = c.kind === "metric";
  return (
    <li className={`panel trk-ch s-${c.status}${c.reached ? " reached" : ""}`}>
      <header className="trk-ch-head">
        <h3>{c.title}</h3>
        <span className="pill">{c.status === "active" ? (c.reached ? "Reached" : "Active") : c.status === "ended" ? "Ended" : c.status === "completed" ? "Completed" : "Archived"}</span>
        <small>{c.window.label}</small>
      </header>
      <div className="trk-ch-prog">
        <span className="cmd-track" role="progressbar" aria-label={`${c.title}: ${c.current} of ${c.target}`} aria-valuemin={0} aria-valuemax={c.target} aria-valuenow={c.current}><span style={{ width: `${pct}%` }} /></span>
        <b>{c.current.toLocaleString()} / {c.target.toLocaleString()}</b>
      </div>
      <p className="hint">{c.basis}</p>
      {c.counted.length > 0 && (
        <details>
          <summary>What counted ({c.counted.length}{c.counted.length === 50 ? "+" : ""})</summary>
          <ul className="trk-ch-counted">{c.counted.map((x) => <li key={x.mediaId}><Link href={x.href}>{x.title}</Link>{x.day && <small> · {x.day}</small>}</li>)}</ul>
        </details>
      )}
      {c.status !== "active" && (
        <label className="field"><span>Retrospective</span>
          <textarea className="input" rows={2} maxLength={4000} value={note} placeholder="How did it go? What stood out?" onChange={(e) => setNote(e.target.value)} onBlur={() => note !== c.note && run("challenge.update", { id: c.id, patch: { note } }, { ok: "Retrospective saved." })} />
        </label>
      )}
      <div className="toolbar">
        {!isGoal && c.status === "active" && c.window.to && (
          <label className="check"><input type="checkbox" checked={c.remind} disabled={busy} onChange={(e) => run("challenge.remind", { id: c.id, on: e.target.checked }, { ok: e.target.checked ? "You'll get a reminder in the week before it ends (when notifications are on)." : "No reminders." })} /> Remind me near the end</label>
        )}
        {!isGoal && (c.status === "completed"
          ? <button className="btn small ghost" disabled={busy} onClick={() => run("challenge.state", { id: c.id, completed: false }, { ok: "Reopened." })}>Reopen</button>
          : <button className="btn small" disabled={busy} onClick={() => run("challenge.state", { id: c.id, completed: true }, { ok: "Marked complete." })}>Mark complete</button>)}
        {c.status === "archived"
          ? <button className="btn small ghost" disabled={busy} onClick={() => run("challenge.state", { id: c.id, archived: false }, { ok: "Restored from the archive." })}>Unarchive</button>
          : <button className="btn small ghost" disabled={busy} onClick={() => run("challenge.state", { id: c.id, archived: true }, { ok: "Archived. It stays in your history." })}>Archive</button>}
      </div>
    </li>
  );
}
