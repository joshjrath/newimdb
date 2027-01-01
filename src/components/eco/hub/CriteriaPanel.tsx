"use client";
import type { Criterion, CriterionScore } from "@/lib/repo/eco/ratings";
import { StarInput } from "../../StarInput";
import { useEco } from "./useEco";

/**
 * Criteria scores sit next to the overall rating. Their average is labelled as such and is never
 * written into the overall rating.
 */
export function CriteriaPanel({ mediaId, criteria, scores, overall, average }: { mediaId: number; criteria: Criterion[]; scores: CriterionScore[]; overall: number | null; average: { average: number | null; count: number } }) {
  const { busy, run } = useEco();
  const byKey = new Map(scores.map((s) => [s.criterion, s]));
  const set = (c: Criterion, v: number | null) =>
    run<CriterionScore[]>("scores.set", { mediaId, scores: [{ criterion: c.key, score: v }] }, { ok: v == null ? `${c.label} cleared.` : `${c.label}: ${v}.`, undo: (before) => ({ action: "scores.restore", args: { mediaId, before } }) });

  return (
    <section className="panel eco-panel" aria-labelledby={`crit-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`crit-h-${mediaId}`}>Criteria</h2>
        <div className="crit-summary">
          <span><span className="hint">Your rating</span> <b>{overall == null ? "—" : `${overall} / 5`}</b></span>
          <span><span className="hint">Criteria average</span> <b>{average.average == null ? "—" : `${average.average} / 5`}</b> {average.count > 0 && <span className="hint">({average.count})</span>}</span>
        </div>
      </header>
      <p className="hint">The criteria average is shown for reference. It never changes your rating.</p>
      <ul className="crit-list" aria-busy={busy}>
        {criteria.map((c) => (
          <li key={c.key}>
            <span className="crit-label">{c.label}{c.weight !== 1 && <span className="hint"> ×{c.weight}</span>}</span>
            <StarInput label={c.label} value={byKey.get(c.key)?.score ?? null} onChange={(v) => set(c, v)} />
          </li>
        ))}
      </ul>
      <a className="hint" href="/studio/ratings">Manage criteria in Rating Studio →</a>
    </section>
  );
}
