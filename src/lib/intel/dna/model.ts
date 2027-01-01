import type { DB } from "../../db";
import { featureId, type Dimension, type Feature, type LibItem } from "./library";

/**
 * The taste model. For each feature (a genre, a creator, a decade…):
 *
 *   enjoyment  = Σ (your rating − your average) / (n + K)      in stars, shrunk towards 0
 *   frequency  = how many titles you've experienced with it (rated or not)
 *   completion = finished / (finished + dropped), where you finished or dropped any
 *
 * K = 2 means one 5★ title can't make a genre your favourite: 1 title moves it by a third of
 * the difference, 8 titles by 80%. Enjoyment and frequency are kept apart: watching a lot of
 * something is not the same as liking it.
 *
 * Your corrections (taste_adjustment) steer the model without touching any record:
 *   more +0.5★ · less −0.5★ · not_me: at most −0.75★ and never shown as a favourite ·
 *   hide: left out of the profile and ignored by recommendations.
 */
export const SHRINK_K = 2;
export const ADJUST_STARS = { more: 0.5, less: -0.5 } as const;

export type Stance = "more" | "less" | "not_me" | "hide";
export interface Adjustment {
  id: number;
  dimension: Dimension;
  value: string;
  stance: Stance;
  note: string;
  createdAt: string;
}

export interface FeatureStat {
  feature: Feature;
  /** Shrunk enjoyment in stars vs your average, after your corrections. */
  weight: number;
  /** The same before corrections (what your ratings alone say). */
  raw: number;
  rated: number;
  frequency: number;
  finished: number;
  dropped: number;
  ratedItems: { id: number; title: string; rating: number; type: string }[];
  adjusted?: Stance;
}

export interface TasteModel {
  mean: number | null;
  sd: number | null;
  ratedCount: number;
  experiencedCount: number;
  stats: Map<string, FeatureStat>;
  /** Extra penalty per feature from "less like this" feedback (stars, ≤ 0). */
  penalties: Map<string, number>;
}

export function loadAdjustments(db: DB): Adjustment[] {
  return (db.prepare(`SELECT id, dimension, value, stance, note, created_at FROM taste_adjustment ORDER BY id`).all() as Record<string, unknown>[]).map((r) => ({
    id: Number(r.id), dimension: r.dimension as Dimension, value: String(r.value), stance: r.stance as Stance, note: String(r.note ?? ""), createdAt: String(r.created_at),
  }));
}

/** "Less like this" feedback: each remembered feature gets −0.25★, up to −1★. Undone feedback is ignored. */
export function loadPenalties(db: DB): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of db.prepare(`SELECT features FROM rec_feedback WHERE kind = 'less_like_this' AND undone_at IS NULL`).all() as { features: string | null }[]) {
    let fs: string[] = [];
    try {
      fs = JSON.parse(r.features ?? "[]");
    } catch {}
    for (const f of fs) if (typeof f === "string") out.set(f, Math.max(-1, (out.get(f) ?? 0) - 0.25));
  }
  return out;
}

export function buildModel(lib: LibItem[], adjustments: Adjustment[] = [], penalties = new Map<string, number>()): TasteModel {
  const rated = lib.filter((t) => t.rating != null);
  const mean = rated.length ? rated.reduce((a, t) => a + t.rating!, 0) / rated.length : null;
  const sd = rated.length > 1 && mean != null ? Math.sqrt(rated.reduce((a, t) => a + (t.rating! - mean) ** 2, 0) / (rated.length - 1)) : null;
  const stats = new Map<string, FeatureStat>();
  for (const t of lib) {
    if (!t.experienced) continue;
    for (const f of t.features) {
      const id = featureId(f);
      let s = stats.get(id);
      if (!s) stats.set(id, (s = { feature: f, weight: 0, raw: 0, rated: 0, frequency: 0, finished: 0, dropped: 0, ratedItems: [] }));
      s.frequency++;
      if (t.status === "completed") s.finished++;
      if (t.status === "dropped") s.dropped++;
      if (t.rating != null) {
        s.rated++;
        s.ratedItems.push({ id: t.id, title: t.title, rating: t.rating, type: t.type });
      }
    }
  }
  const adj = new Map(adjustments.map((a) => [`${a.dimension}:${a.value}`, a.stance]));
  for (const [id, s] of stats) {
    const sum = mean == null ? 0 : s.ratedItems.reduce((a, r) => a + (r.rating - mean), 0);
    s.raw = s.rated ? sum / (s.rated + SHRINK_K) : 0;
    s.ratedItems.sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title));
    s.weight = applyStance(s.raw, adj.get(id));
    if (adj.has(id)) s.adjusted = adj.get(id);
  }
  // Corrections for features you have no records of yet still steer recommendations.
  for (const a of adjustments) {
    const id = `${a.dimension}:${a.value}`;
    if (!stats.has(id)) stats.set(id, { feature: { dimension: a.dimension, key: a.value, label: a.value }, weight: applyStance(0, a.stance), raw: 0, rated: 0, frequency: 0, finished: 0, dropped: 0, ratedItems: [], adjusted: a.stance });
  }
  return { mean, sd, ratedCount: rated.length, experiencedCount: lib.filter((t) => t.experienced).length, stats, penalties };
}

function applyStance(w: number, s: Stance | undefined) {
  switch (s) {
    case "more": return w + ADJUST_STARS.more;
    case "less": return w + ADJUST_STARS.less;
    case "not_me": return Math.min(w, -0.75);
    case "hide": return 0;
    default: return w;
  }
}

export const confidenceOf = (n: number): "low" | "medium" | "high" => (n >= 8 ? "high" : n >= 3 ? "medium" : "low");

/** The weight the recommender uses for a feature (corrections and "less like this" included). */
export function featureWeight(m: TasteModel, f: Feature): { w: number; stat: FeatureStat | undefined } {
  const id = featureId(f);
  const s = m.stats.get(id);
  if (s?.adjusted === "hide") return { w: 0, stat: s };
  return { w: (s?.weight ?? 0) + (m.penalties.get(id) ?? 0), stat: s };
}

export const stars = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}★`;
