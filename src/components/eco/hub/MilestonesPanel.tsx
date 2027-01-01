"use client";
import { useState } from "react";
import type { Milestone } from "@/lib/repo/eco/milestones";
import { useEco } from "./useEco";

const GROUPS: { kind: Milestone["kind"]; label: string }[] = [
  { kind: "milestone", label: "Story milestones" },
  { kind: "chapter", label: "Chapters" },
  { kind: "mission", label: "Missions" },
  { kind: "dlc", label: "DLC & expansions" },
  { kind: "achievement", label: "Achievements" },
];

/** Game checklist. Spoiler items stay hidden until done or revealed. DLC has its own completion. */
export function MilestonesPanel({ mediaId, items, shield }: { mediaId: number; items: Milestone[]; shield: boolean }) {
  const { busy, run } = useEco();
  const [reveal, setReveal] = useState(false);
  const [draft, setDraft] = useState({ kind: "milestone" as Milestone["kind"], title: "", spoiler: false });
  const toggle = (m: Milestone) =>
    run<{ before: Milestone }>("milestone.update", { id: m.id, patch: { done: !m.doneAt } }, { ok: m.doneAt ? `“${m.title}” unticked.` : `“${m.title}” done.`, undo: (x) => ({ action: "milestone.restore", args: { before: x.before } }) });
  const done = items.filter((i) => i.doneAt).length;
  const hidden = items.filter((i) => i.spoiler && !i.doneAt).length;

  return (
    <section className="panel eco-panel" aria-labelledby={`ms-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`ms-h-${mediaId}`}>Milestones</h2>
        <span className="hint">{items.length ? `${done} of ${items.length} done` : "Campaign beats, DLC and achievements you want to track."}</span>
        {shield && hidden > 0 && (
          <button className="btn small ghost push-left" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>{reveal ? "Hide spoilers" : `Show ${hidden} spoiler${hidden === 1 ? "" : "s"}`}</button>
        )}
      </header>
      {GROUPS.map((g) => {
        const list = items.filter((i) => i.kind === g.kind);
        if (!list.length) return null;
        return (
          <div key={g.kind} className="ms-group">
            <h3>{g.label}</h3>
            <ul>
              {list.map((m) => {
                const masked = shield && m.spoiler && !m.doneAt && !reveal;
                return (
                  <li key={m.id} className={m.doneAt ? "done" : ""}>
                    <label className="check">
                      <input type="checkbox" checked={Boolean(m.doneAt)} disabled={busy} onChange={() => toggle(m)} />
                      <span className={masked ? "spoiler-mask" : ""}>{masked ? "Hidden (spoiler)" : m.title}</span>
                    </label>
                    {m.kind === "dlc" && (
                      <label className="dlc-pct">
                        <span className="visually-hidden">Completion of {m.title}</span>
                        <input
                          className="input num"
                          type="number"
                          min={0}
                          max={100}
                          defaultValue={m.percent ?? ""}
                          placeholder="%"
                          onBlur={(e) => {
                            const v = e.target.value === "" ? null : Number(e.target.value);
                            if (v !== m.percent) run<{ before: Milestone }>("milestone.update", { id: m.id, patch: { percent: v } }, { ok: "DLC completion saved.", undo: (x) => ({ action: "milestone.restore", args: { before: x.before } }) });
                          }}
                        />
                        %
                      </label>
                    )}
                    <button className="btn small ghost" aria-label={`Delete ${masked ? "hidden item" : m.title}`} disabled={busy} onClick={() => run<Record<string, unknown> | null>("milestone.delete", { id: m.id }, { ok: "Deleted.", undo: (row) => (row ? { action: "milestone.undelete", args: { row } } : null) })}>✕</button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.title.trim()) return;
          run("milestone.add", { mediaId, items: [draft] }, { ok: "Added." }).then(() => setDraft({ ...draft, title: "" }));
        }}
      >
        <select className="select" aria-label="Kind" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Milestone["kind"] })}>
          {GROUPS.map((g) => <option key={g.kind} value={g.kind}>{g.label}</option>)}
        </select>
        <input className="input grow" aria-label="Title" placeholder="e.g. Reach the capital" value={draft.title} maxLength={200} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <label className="check"><input type="checkbox" checked={draft.spoiler} onChange={(e) => setDraft({ ...draft, spoiler: e.target.checked })} /> Spoiler</label>
        <button className="btn" disabled={busy || !draft.title.trim()}>Add</button>
      </form>
    </section>
  );
}
