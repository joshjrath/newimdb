"use client";
import { useState } from "react";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "@/lib/domain/types";

/** The rules a smart collection uses (mirrors SmartRules in the lists repo). */
export type Rules = {
  types?: MediaType[];
  statuses?: string[];
  minRating?: number;
  maxRating?: number;
  genres?: string[];
  tags?: string[];
  yearFrom?: number;
  yearTo?: number;
  unrated?: boolean;
  limit?: number;
};
const STATUSES: [string, string][] = [
  ["plan", "Planned"],
  ["watching", "In progress"],
  ["completed", "Finished"],
  ["on_hold", "On hold"],
  ["dropped", "Dropped"],
  ["none", "No status"],
];
const RATINGS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
const csv = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Plain-words summary of a rule set ("Books and manga · finished · rated 4★ or more"). */
export function describeRules(r: Rules | null | undefined): string {
  if (!r) return "";
  const parts: string[] = [];
  if (r.types?.length) parts.push(r.types.map((t) => TYPE_LABEL[t]).join(", "));
  if (r.statuses?.length) parts.push(r.statuses.map((s) => STATUSES.find((x) => x[0] === s)?.[1] ?? s).join(" or ").toLowerCase());
  if (r.unrated) parts.push("not rated yet");
  if (r.minRating != null && r.maxRating != null) parts.push(`rated ${r.minRating}–${r.maxRating}★`);
  else if (r.minRating != null) parts.push(`rated ${r.minRating}★ or more`);
  else if (r.maxRating != null) parts.push(`rated ${r.maxRating}★ or less`);
  if (r.genres?.length) parts.push(`genre ${r.genres.join(" or ")}`);
  if (r.tags?.length) parts.push(`tagged ${r.tags.join(" or ")}`);
  if (r.yearFrom != null || r.yearTo != null) parts.push(r.yearFrom != null && r.yearTo != null ? `from ${r.yearFrom}–${r.yearTo}` : r.yearFrom != null ? `from ${r.yearFrom} on` : `up to ${r.yearTo}`);
  if (r.limit) parts.push(`top ${r.limit}`);
  return parts.length ? parts.join(" · ") : "Everything in your library";
}

/** Edit a rule set. Collections update themselves whenever your library changes. */
export function SmartRulesEditor({ value, onChange }: { value: Rules; onChange: (r: Rules) => void }) {
  const [genres, setGenres] = useState((value.genres ?? []).join(", "));
  const [tags, setTags] = useState((value.tags ?? []).join(", "));
  const set = (patch: Partial<Rules>) => {
    const next: Rules = { ...value, ...patch };
    for (const k of Object.keys(next) as (keyof Rules)[]) {
      const v = next[k];
      if (v === undefined || v === null || (Array.isArray(v) && v.length === 0) || v === false || (typeof v === "number" && Number.isNaN(v))) delete next[k];
    }
    onChange(next);
  };
  const toggle = <T extends string>(arr: T[] | undefined, v: T) => (arr?.includes(v) ? arr.filter((x) => x !== v) : [...(arr ?? []), v]);
  const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
  return (
    <div className="smart-rules stack tight">
      <fieldset>
        <legend className="label">Formats</legend>
        <div className="chip-row">
          {MEDIA_TYPES.map((t) => (
            <button key={t} type="button" className="chip" aria-pressed={Boolean(value.types?.includes(t))} onClick={() => set({ types: toggle(value.types, t) })}>
              {TYPE_LABEL[t]}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="label">Status</legend>
        <div className="chip-row">
          {STATUSES.map(([k, l]) => (
            <button key={k} type="button" className="chip" aria-pressed={Boolean(value.statuses?.includes(k))} onClick={() => set({ statuses: toggle(value.statuses, k) })}>
              {l}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="form-grid">
        <label className="field">
          <span>Rated at least</span>
          <select className="select" value={value.minRating ?? ""} disabled={value.unrated} onChange={(e) => set({ minRating: num(e.target.value) })}>
            <option value="">Any</option>
            {RATINGS.map((r) => <option key={r} value={r}>{r}★</option>)}
          </select>
        </label>
        <label className="field">
          <span>Rated at most</span>
          <select className="select" value={value.maxRating ?? ""} disabled={value.unrated} onChange={(e) => set({ maxRating: num(e.target.value) })}>
            <option value="">Any</option>
            {RATINGS.map((r) => <option key={r} value={r}>{r}★</option>)}
          </select>
        </label>
        <label className="field">
          <span>Year from</span>
          <input className="input" inputMode="numeric" value={value.yearFrom ?? ""} onChange={(e) => set({ yearFrom: num(e.target.value) })} />
        </label>
        <label className="field">
          <span>Year to</span>
          <input className="input" inputMode="numeric" value={value.yearTo ?? ""} onChange={(e) => set({ yearTo: num(e.target.value) })} />
        </label>
        <label className="field">
          <span>Genres (comma separated)</span>
          <input className="input" value={genres} onChange={(e) => setGenres(e.target.value)} onBlur={() => set({ genres: csv(genres) })} />
        </label>
        <label className="field">
          <span>Tags (comma separated)</span>
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => set({ tags: csv(tags) })} />
        </label>
        <label className="field">
          <span>At most (titles)</span>
          <input className="input" inputMode="numeric" value={value.limit ?? ""} onChange={(e) => set({ limit: num(e.target.value) })} />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={Boolean(value.unrated)} onChange={(e) => set({ unrated: e.target.checked, ...(e.target.checked ? { minRating: undefined, maxRating: undefined } : {}) })} /> Only titles you haven&apos;t rated
      </label>
      <p className="hint">Matches: {describeRules(value)}</p>
    </div>
  );
}
