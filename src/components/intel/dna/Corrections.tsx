"use client";
import { useEco } from "@/components/eco/hub/useEco";

type Stance = "more" | "less" | "not_me" | "hide";
const OPTIONS: { stance: Stance; label: string }[] = [
  { stance: "more", label: "I like this more" },
  { stance: "less", label: "I like this less" },
  { stance: "not_me", label: "This isn't me" },
  { stance: "hide", label: "Hide" },
];
type Result = { previous: { stance: Stance; note: string } | null };

/** Correct one facet. Writes only taste_adjustment; Undo puts the previous stance back. */
export function FacetActions({ dimension, value, label, current }: { dimension: string; value: string; label: string; current: Stance | null }) {
  const { busy, run } = useEco();
  const set = (stance: Stance | null) =>
    run<Result>("taste.adjust", { dimension, value, stance }, {
      ok: stance ? `Noted for ${label}.` : `Correction removed for ${label}.`,
      undo: (r) => ({ action: "taste.adjust", args: { dimension, value, stance: r.previous?.stance ?? null, note: r.previous?.note } }),
    });
  return (
    <div className="dna-fix" role="group" aria-label={`Correct ${label}`}>
      {OPTIONS.map((o) => (
        <button key={o.stance} type="button" className="btn small" aria-pressed={current === o.stance} disabled={busy} onClick={() => set(current === o.stance ? null : o.stance)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function RemoveCorrection({ dimension, value, stance }: { dimension: string; value: string; stance: Stance }) {
  const { busy, run } = useEco();
  return (
    <button type="button" className="btn ghost small" disabled={busy} onClick={() =>
      run<Result>("taste.adjust", { dimension, value, stance: null }, { ok: "Correction removed.", undo: () => ({ action: "taste.adjust", args: { dimension, value, stance } }) })
    }>
      Remove
    </button>
  );
}
