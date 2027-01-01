"use client";
import { useState } from "react";
import type { Criterion, CriterionScore } from "@/lib/repo/eco/ratings";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { StarInput } from "../../StarInput";
import { Poster } from "../../Poster";
import { useEco } from "./useEco";
import { moveCriterion } from "./logic";

export type Unscored = { id: number; title: string; type: MediaType; year: number | null; posterUrl: string | null; rating: number; href: string };

const full = (c: Criterion, patch: Partial<Criterion> = {}) => {
  const x = { ...c, ...patch };
  return { key: x.key, label: x.label, kinds: x.kinds, weight: x.weight, hidden: x.hidden, position: x.position };
};

/** Manage rating criteria and score rated titles that have none yet. Overall ratings are never touched. */
export function RatingStudio({ criteria, unscored }: { criteria: Criterion[]; unscored: Unscored[] }) {
  const { busy, run } = useEco();
  const [draft, setDraft] = useState({ label: "", weight: "1", kinds: [] as MediaType[] });
  const sorted = [...criteria].sort((a, b) => a.position - b.position);

  const save = (c: Criterion, patch: Partial<Criterion>, ok: string) =>
    run("criterion.save", full(c, patch), { ok, undo: () => ({ action: "criterion.save", args: full(c) }) });
  const move = async (c: Criterion, dir: -1 | 1) => {
    for (const ch of moveCriterion(sorted, c.key, dir)) {
      const row = sorted.find((x) => x.key === ch.key)!;
      await run("criterion.save", full(row, { position: ch.position }), {});
    }
  };

  return (
    <div className="rating-studio">
      <section className="panel eco-panel" aria-labelledby="crit-manage-h">
        <header className="eco-head">
          <h2 id="crit-manage-h">Criteria</h2>
          <span className="hint">Scores per criterion sit beside your overall rating. Their average never replaces it.</span>
        </header>
        <ol className="crit-manage">
          {sorted.map((c, i) => (
            <li key={c.key} className={c.hidden ? "is-hidden" : ""}>
              <span className="crit-order">
                <button className="btn small ghost" aria-label={`Move ${c.label} up`} disabled={busy || i === 0} onClick={() => move(c, -1)}>↑</button>
                <button className="btn small ghost" aria-label={`Move ${c.label} down`} disabled={busy || i === sorted.length - 1} onClick={() => move(c, 1)}>↓</button>
              </span>
              <span className="crit-name">
                <b>{c.label}</b>
                {c.builtin && <span className="hint"> built-in</span>}
                <span className="hint crit-kinds">{c.kinds.length ? c.kinds.map((k) => TYPE_LABEL[k as MediaType] ?? k).join(", ") : "All kinds"}</span>
              </span>
              <label className="crit-weight">
                <span className="hint">Weight</span>
                <input
                  className="input num"
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  defaultValue={c.weight}
                  aria-label={`Weight of ${c.label}`}
                  onBlur={(e) => {
                    const w = Number(e.target.value);
                    if (w !== c.weight && w >= 0 && w <= 10) save(c, { weight: w }, `${c.label} weight ${w}.`);
                  }}
                />
              </label>
              <details className="crit-kinds-edit">
                <summary className="btn small ghost">Kinds</summary>
                <div className="chips">
                  {MEDIA_TYPES.map((k) => {
                    const on = c.kinds.includes(k);
                    return (
                      <button key={k} type="button" className="chip" aria-pressed={on} disabled={busy} onClick={() => save(c, { kinds: on ? c.kinds.filter((x) => x !== k) : [...c.kinds, k] }, "Kinds updated.")}>
                        {TYPE_LABEL[k]}
                      </button>
                    );
                  })}
                </div>
                <span className="hint">None selected means every kind.</span>
              </details>
              <button className="btn small" aria-pressed={c.hidden} disabled={busy} onClick={() => save(c, { hidden: !c.hidden }, c.hidden ? `${c.label} shown.` : `${c.label} hidden.`)}>{c.hidden ? "Show" : "Hide"}</button>
              {!c.builtin && (
                <button className="btn small ghost" aria-label={`Delete ${c.label}`} disabled={busy} onClick={() => run("criterion.delete", { key: c.key }, { ok: `${c.label} deleted. Scores you gave are kept.`, undo: () => ({ action: "criterion.save", args: full(c) }) })}>Delete</button>
              )}
            </li>
          ))}
        </ol>
        <form
          className="toolbar crit-new"
          aria-label="New criterion"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.label.trim()) return;
            run("criterion.save", { label: draft.label.trim(), weight: Number(draft.weight) || 1, kinds: draft.kinds }, { ok: "Criterion added." }).then((r) => r && setDraft({ label: "", weight: "1", kinds: [] }));
          }}
        >
          <input className="input grow" aria-label="Criterion name" placeholder="New criterion, e.g. Pacing" maxLength={60} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
          <input className="input num" type="number" min={0} max={10} step={0.5} aria-label="Weight" value={draft.weight} onChange={(e) => setDraft({ ...draft, weight: e.target.value })} />
          <div className="chips" role="group" aria-label="Kinds (none means all)">
            {MEDIA_TYPES.map((k) => (
              <button key={k} type="button" className="chip" aria-pressed={draft.kinds.includes(k)} onClick={() => setDraft({ ...draft, kinds: draft.kinds.includes(k) ? draft.kinds.filter((x) => x !== k) : [...draft.kinds, k] })}>{TYPE_LABEL[k]}</button>
            ))}
          </div>
          <button className="btn primary" disabled={busy || !draft.label.trim()}>Add</button>
        </form>
      </section>

      <section className="panel eco-panel" aria-labelledby="crit-todo-h">
        <header className="eco-head">
          <h2 id="crit-todo-h">Rated, no criteria yet</h2>
          <span className="hint">{unscored.length ? `${unscored.length} most recent` : "Every rated title has criteria scores."}</span>
        </header>
        <ul className="unscored">
          {unscored.map((u) => (
            <UnscoredRow key={u.id} u={u} criteria={sorted.filter((c) => !c.hidden && (!c.kinds.length || c.kinds.includes(u.type)))} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function UnscoredRow({ u, criteria }: { u: Unscored; criteria: Criterion[] }) {
  const { run } = useEco();
  const [vals, setVals] = useState<Record<string, number | null>>({});
  return (
    <li className="unscored-row">
      <a href={u.href} className="us-poster"><Poster url={u.posterUrl} title={u.title} /></a>
      <div className="us-body">
        <a href={u.href}><b>{u.title}</b></a>
        <span className="hint">{TYPE_LABEL[u.type]}{u.year ? ` · ${u.year}` : ""} · your rating {u.rating} / 5</span>
        <div className="us-crit">
          {criteria.map((c) => (
            <label key={c.key} className="us-c">
              <span className="hint">{c.label}</span>
              <StarInput
                label={`${c.label} for ${u.title}`}
                value={vals[c.key] ?? null}
                onChange={(v) => {
                  setVals({ ...vals, [c.key]: v });
                  run<CriterionScore[]>("scores.set", { mediaId: u.id, scores: [{ criterion: c.key, score: v }] }, { ok: v == null ? `${c.label} cleared.` : `${u.title}: ${c.label} ${v}.`, undo: (before) => ({ action: "scores.restore", args: { mediaId: u.id, before } }) });
                }}
              />
            </label>
          ))}
        </div>
      </div>
    </li>
  );
}
