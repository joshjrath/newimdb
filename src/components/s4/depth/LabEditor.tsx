"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { StarInput } from "@/components/StarInput";
import type { HistoryContext, LabCriterion, Score, Template } from "@/lib/s4/depth/lab";

type Subject = "media" | "segment" | "story_part" | "arc" | "character" | "moment" | "franchise" | "lore";
const CONTEXTS: [HistoryContext, string][] = [["update", "Update"], ["first", "First watch/play/read"], ["rewatch", "Rewatch / replay / reread"], ["revisit", "Revisited opinion"]];

/**
 * Criteria scores for one subject. The overall rating is shown read-only beside the criteria
 * average: they are never merged, and nothing here changes the overall rating.
 */
export function CriteriaEditor({ subject, id, criteria, initial, weights }: { subject: Subject; id: number; criteria: LabCriterion[]; initial: Score[]; weights?: Record<string, number> }) {
  const [scores, setScores] = useState<Record<string, number | null>>(Object.fromEntries(initial.map((s) => [s.criterion, s.score])));
  const [ctx, setCtx] = useState<HistoryContext>("update");
  const { run } = useAction();
  const toast = useToast();
  const router = useRouter();
  const set = async (key: string, v: number | null) => {
    const prev = scores[key] ?? null;
    setScores((s) => ({ ...s, [key]: v }));
    const r = await run(() => eco<{ before: Score[] }>("lab.scores", { subject, id, scores: [{ criterion: key, score: v }], context: ctx }));
    if (!r) return setScores((s) => ({ ...s, [key]: prev }));
    toast.push("ok", "Saved. Your overall rating is unchanged.", { label: "Undo", run: () => void eco("lab.scoresRestore", { subject, id, before: r.before }).then(() => (setScores((s) => ({ ...s, [key]: prev })), router.refresh())) });
    router.refresh();
  };
  const filled = criteria.filter((c) => scores[c.key] != null);
  let t = 0, w = 0;
  for (const c of filled) {
    const k = weights?.[c.key] ?? c.weight;
    t += k * (scores[c.key] as number);
    w += k;
  }
  const avg = w ? Math.round((t / w) * 100) / 100 : null;
  return (
    <div className="stack tight">
      <div className="dp-row">
        <label className="field"><span>Context for history</span>
          <select className="select small" value={ctx} onChange={(e) => setCtx(e.target.value as HistoryContext)}>{CONTEXTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        <span className="dp-small muted">Criteria average (weighted): <strong>{avg ?? "—"}</strong>{avg != null && " · derived, separate from your overall rating"}</span>
      </div>
      <div className="dp-criteria">
        {criteria.map((c) => (
          <div key={c.key} className="dp-crit">
            <span className="dp-crit-label">{c.label}{(weights?.[c.key] ?? c.weight) !== 1 && <span className="muted dp-small"> ×{weights?.[c.key] ?? c.weight}</span>}{c.description && <span className="muted dp-small"> — {c.description}</span>}</span>
            <StarInput value={scores[c.key] ?? null} onChange={(v) => set(c.key, v)} label={c.label} />
          </div>
        ))}
      </div>
      <p className="muted dp-small">Every criterion is optional. Leave any blank.</p>
    </div>
  );
}

export function SnapshotButton({ subject, id }: { subject: Subject; id: number }) {
  const [ctx, setCtx] = useState<HistoryContext>("rewatch");
  const { busy, run } = useAction();
  const router = useRouter();
  return (
    <div className="dp-row">
      <select className="select small" aria-label="Snapshot context" value={ctx} onChange={(e) => setCtx(e.target.value as HistoryContext)}>{CONTEXTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <button type="button" className="btn small" disabled={busy} onClick={() => void run(() => eco("lab.snapshot", { subject, id, context: ctx }), { ok: "Recorded your current rating in the history." }).then((r) => r && router.refresh())}>Record current rating</button>
    </div>
  );
}

/** A part's own rating (arc, season, moment…): separate from the title's overall rating. */
export function PartRating({ subject, id, initial }: { subject: Exclude<Subject, "media" | "character">; id: number; initial: { rating: number | null; review: string } | null }) {
  const [rating, setRating] = useState(initial?.rating ?? null);
  const { run } = useAction();
  const toast = useToast();
  return (
    <StarInput
      value={rating}
      label="Rating"
      onChange={async (v) => {
        const prev = rating;
        setRating(v);
        const r = await run(() => eco<{ before: { rating: number | null; review: string; favorite: boolean } | null }>("lab.rate", { subject, id, patch: { rating: v } }));
        if (!r) return setRating(prev);
        toast.push("ok", "Saved.", { label: "Undo", run: () => void eco("lab.rateRestore", { subject, id, before: r.before }).then(() => setRating(prev)) });
      }}
    />
  );
}

/** Create or edit your own template (the built-in ones stay as suggestions). */
export function TemplateEditor({ template, allCriteria }: { template: Template | null; allCriteria: { key: string; label: string }[] }) {
  const [name, setName] = useState(template ? (template.builtin ? `My ${template.name.toLowerCase()}` : template.name) : "");
  const [subject, setSubject] = useState<"media" | "character" | "part">((template?.subject as "media" | "character") ?? "media");
  const [kinds, setKinds] = useState<string[]>(template?.kinds ?? []);
  const [crit, setCrit] = useState<Record<string, number>>(Object.fromEntries((template?.criteria ?? []).map((c) => [c.key, c.weight])));
  const [isDefault, setIsDefault] = useState(template?.isDefault ?? true);
  const { busy, run } = useAction();
  const router = useRouter();
  const KINDS = ["movie", "tv", "anime", "game", "book", "manga", "comic"];
  const options = [...new Map([...allCriteria, ...(template?.criteria ?? []).map((c) => ({ key: c.key, label: c.key }))].map((c) => [c.key, c])).values()];
  return (
    <form
      className="dp-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const criteria = Object.entries(crit).map(([key, weight]) => ({ key, weight }));
        const r = await run(() => eco("lab.template.save", { ...(template && !template.builtin && template.id ? { id: template.id } : {}), name, subject, kinds: subject === "media" ? kinds : [], criteria, isDefault }), { ok: "Template saved." });
        if (r) router.refresh();
      }}
    >
      <div className="dp-row">
        <label className="field grow"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></label>
        <label className="field"><span>For</span><select className="select" value={subject} onChange={(e) => setSubject(e.target.value as typeof subject)}><option value="media">Titles</option><option value="character">Characters</option><option value="part">Arcs, seasons & moments</option></select></label>
      </div>
      {subject === "media" && (
        <fieldset className="chips"><legend className="dp-small muted">Kinds</legend>
          {KINDS.map((k) => <label key={k} className="chip dp-check"><input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds((ks) => (e.target.checked ? [...ks, k] : ks.filter((x) => x !== k)))} /> {k}</label>)}
        </fieldset>
      )}
      <fieldset className="dp-weights"><legend className="dp-small muted">Criteria and weights (0–10)</legend>
        {options.map((c) => (
          <label key={c.key} className="dp-weight">
            <input type="checkbox" checked={c.key in crit} onChange={(e) => setCrit((m) => { const n = { ...m }; if (e.target.checked) n[c.key] = 1; else delete n[c.key]; return n; })} />
            <span>{c.label}</span>
            {c.key in crit && <input className="input small" type="number" min={0} max={10} step={0.5} value={crit[c.key]} aria-label={`Weight for ${c.label}`} onChange={(e) => setCrit((m) => ({ ...m, [c.key]: Math.max(0, Math.min(10, Number(e.target.value) || 0)) }))} />}
          </label>
        ))}
      </fieldset>
      <label className="chip dp-check"><input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} /> Use by default for these kinds</label>
      <div><button className="btn small primary" disabled={busy || !name.trim() || Object.keys(crit).length === 0}>Save template</button></div>
    </form>
  );
}

export function DeleteTemplate({ id, name }: { id: number; name: string }) {
  const { run } = useAction();
  const router = useRouter();
  return <button type="button" className="btn ghost small" onClick={() => void run(() => eco("lab.template.delete", { id }), { ok: `Removed “${name}”.`, onUndone: () => router.refresh() }).then((r) => r && router.refresh())}>Remove</button>;
}

export function CriterionDescription({ k, label, initial }: { k: string; label: string; initial: string }) {
  const [v, setV] = useState(initial);
  const { busy, run } = useAction();
  return (
    <div className="dp-row">
      <label className="field grow"><span>{label}</span><input className="input" value={v} onChange={(e) => setV(e.target.value)} maxLength={500} placeholder="What this criterion means to you" /></label>
      <button type="button" className="btn small" disabled={busy || v === initial} onClick={() => void run(() => eco("lab.criterion.describe", { key: k, description: v }), { ok: "Saved." })}>Save</button>
    </div>
  );
}

export function EnsureCharacterCriteria() {
  const { busy, run } = useAction();
  const router = useRouter();
  return <button type="button" className="btn small" disabled={busy} onClick={() => void run(() => eco("lab.criteria.ensureCharacter", {}), { ok: "Character criteria added. Rename, reweight or hide them in Rating Studio." }).then((r) => r && router.refresh())}>Set up character criteria</button>;
}
