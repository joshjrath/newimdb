import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { loadLibrary, type LibItem } from "../../intel/dna/library";
import { confidenceOf } from "../../intel/dna/model";
import { recordedRatings } from "../history/profile";

/**
 * Rating intelligence: how YOU rate, from your own ratings only.
 *
 * Honest statistics: every group shows its sample size; groups under MIN_GROUP ratings are listed
 * as "not enough data" instead of getting an average; correlations need MIN_CORR paired scores.
 * Rating Lab criteria stay format-specific (a game's "Combat" is never mixed with a film's
 * "Acting"): criterion statistics are grouped by criterion AND format.
 */

export const MIN_GROUP = 3;
export const MIN_CORR = 6;

export interface Group {
  key: string;
  label: string;
  n: number;
  avg: number | null;
  /** Difference from your overall average, in stars. */
  vsMean: number | null;
  confidence: "low" | "medium" | "high";
  enough: boolean;
  examples: { id: number; title: string; rating: number; href: string }[];
}

const round2 = (x: number) => Math.round(x * 100) / 100;

function groupBy(items: LibItem[], keysOf: (t: LibItem) => { key: string; label: string }[], mean: number | null, limit = 20): { groups: Group[]; thin: { label: string; n: number }[] } {
  const m = new Map<string, { label: string; xs: LibItem[] }>();
  for (const t of items) for (const k of keysOf(t)) {
    const g = m.get(k.key) ?? { label: k.label, xs: [] };
    g.xs.push(t);
    m.set(k.key, g);
  }
  const groups: Group[] = [];
  const thin: { label: string; n: number }[] = [];
  for (const [key, g] of m) {
    const n = g.xs.length;
    const enough = n >= MIN_GROUP;
    const avg = enough ? round2(g.xs.reduce((a, t) => a + t.rating!, 0) / n) : null;
    if (!enough) {
      thin.push({ label: g.label, n });
      continue;
    }
    groups.push({
      key, label: g.label, n, avg, vsMean: avg != null && mean != null ? round2(avg - mean) : null, confidence: confidenceOf(n), enough,
      examples: [...g.xs].sort((a, b) => b.rating! - a.rating!).slice(0, 3).map((t) => ({ id: t.id, title: t.title, rating: t.rating!, href: mediaHref(t) })),
    });
  }
  groups.sort((a, b) => b.n - a.n || (b.avg ?? 0) - (a.avg ?? 0));
  return { groups: groups.slice(0, limit), thin: thin.sort((a, b) => b.n - a.n) };
}

export interface CriterionStat {
  key: string;
  label: string;
  format: MediaType;
  formatLabel: string;
  n: number;
  avg: number;
  /** Pearson correlation with your overall rating (null when n < MIN_CORR or no variance). */
  r: number | null;
  /** Average overall rating when this criterion was scored ≥ 4 vs ≤ 3. */
  highAvg: number | null;
  lowAvg: number | null;
  strength: "strong" | "moderate" | "weak" | "none" | "not enough data";
}

function pearson(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < MIN_CORR) return null;
  const mx = xs.reduce((a, x) => a + x, 0) / n, my = ys.reduce((a, y) => a + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  if (!sxx || !syy) return null;
  return round2(sxy / Math.sqrt(sxx * syy));
}
const strengthOf = (r: number | null, n: number): CriterionStat["strength"] => (n < MIN_CORR || r == null ? "not enough data" : Math.abs(r) >= 0.6 ? "strong" : Math.abs(r) >= 0.35 ? "moderate" : Math.abs(r) >= 0.15 ? "weak" : "none");

/** Criteria (per format) and how closely each follows your overall rating. */
export function criteriaAssociation(db: DB = getDb()): CriterionStat[] {
  const rows = db
    .prepare(`SELECT c.criterion AS key, COALESCE(rc.label, c.criterion) AS label, m.type, c.score, r.rating FROM criterion_score c JOIN media m ON m.id = c.media_id LEFT JOIN rating_criterion rc ON rc.key = c.criterion LEFT JOIN review r ON r.media_id = c.media_id`)
    .all() as { key: string; label: string; type: MediaType; score: number; rating: number | null }[];
  const by = new Map<string, { key: string; label: string; type: MediaType; s: number[]; r: number[]; all: number[] }>();
  for (const x of rows) {
    const k = `${x.key}|${x.type}`;
    const g = by.get(k) ?? { key: x.key, label: x.label, type: x.type, s: [], r: [], all: [] };
    g.all.push(x.score);
    if (x.rating != null) {
      g.s.push(x.score);
      g.r.push(x.rating);
    }
    by.set(k, g);
  }
  const out: CriterionStat[] = [];
  for (const g of by.values()) {
    const r = pearson(g.s, g.r);
    const hi = g.r.filter((_, i) => g.s[i] >= 4), lo = g.r.filter((_, i) => g.s[i] <= 3);
    out.push({
      key: g.key, label: g.label, format: g.type, formatLabel: TYPE_LABEL[g.type], n: g.s.length, avg: round2(g.all.reduce((a, x) => a + x, 0) / g.all.length), r,
      highAvg: hi.length >= 2 ? round2(hi.reduce((a, x) => a + x, 0) / hi.length) : null, lowAvg: lo.length >= 2 ? round2(lo.reduce((a, x) => a + x, 0) / lo.length) : null,
      strength: strengthOf(r, g.s.length),
    });
  }
  return out.sort((a, b) => (b.r ?? -2) - (a.r ?? -2) || b.n - a.n);
}

export interface RewatchCompare {
  /** Pairs where a rating at a rewatch/replay and your current overall rating both exist. */
  pairs: { id: number; title: string; href: string; atRewatch: number; day: string; current: number }[];
  avgDiff: number | null;
  episodeRewatch: { n: number; avgFirst: number | null; avgRewatch: number | null };
  note: string;
}

export function firstVsRewatch(db: DB = getDb()): RewatchCompare {
  const rows = db.prepare(`SELECT m.id, m.type, m.title, w.rating AS at, w.watched_on AS day, r.rating AS cur FROM watch_log w JOIN media m ON m.id = w.media_id JOIN review r ON r.media_id = m.id WHERE w.rating IS NOT NULL AND r.rating IS NOT NULL ORDER BY w.watched_on DESC`).all() as { id: number; type: MediaType; title: string; at: number; day: string; cur: number }[];
  const pairs = rows.map((x) => ({ id: x.id, title: x.title, href: mediaHref(x), atRewatch: x.at, day: x.day, current: x.cur }));
  const ep = db.prepare(`SELECT COUNT(*) n, AVG(a.rating) f, AVG(er.rating) rw FROM episode_rewatch er JOIN episode_assessment a ON a.episode_id = er.episode_id WHERE er.rating IS NOT NULL AND a.rating IS NOT NULL`).get() as { n: number; f: number | null; rw: number | null };
  return {
    pairs: pairs.slice(0, 30),
    avgDiff: pairs.length ? round2(pairs.reduce((a, p) => a + (p.atRewatch - p.current), 0) / pairs.length) : null,
    episodeRewatch: { n: ep.n, avgFirst: ep.f == null ? null : round2(ep.f), avgRewatch: ep.rw == null ? null : round2(ep.rw) },
    note: "A rewatch rating is what you gave at that rewatch; the overall rating is today's. Earlier overall ratings were not kept unless recorded, so no \"original\" is assumed.",
  };
}

export interface RatingIntel {
  state: "ok" | "insufficient" | "empty";
  rated: number;
  mean: number | null;
  sd: number | null;
  distribution: { rating: number; count: number }[];
  byFormat: { type: MediaType; label: string; n: number; avg: number | null; distribution: number[] }[];
  genres: { groups: Group[]; thin: { label: string; n: number }[] };
  franchises: { groups: Group[]; thin: { label: string; n: number }[] };
  creators: { groups: Group[]; thin: { label: string; n: number }[] };
  periods: { groups: Group[]; thin: { label: string; n: number }[] };
  criteria: CriterionStat[];
  rewatch: RewatchCompare;
  overTime: { year: string; avg: number; n: number; basis: "recorded" }[];
  notes: string[];
}

/** Everything the Rating Intelligence page shows, from your own ratings. */
export function ratingIntel(db: DB = getDb(), libIn?: LibItem[]): RatingIntel {
  const lib = libIn ?? loadLibrary(db);
  const rated = lib.filter((t) => t.rating != null);
  const mean = rated.length ? round2(rated.reduce((a, t) => a + t.rating!, 0) / rated.length) : null;
  const sd = rated.length > 1 && mean != null ? round2(Math.sqrt(rated.reduce((a, t) => a + (t.rating! - mean) ** 2, 0) / (rated.length - 1))) : null;
  const distribution = Array.from({ length: 10 }, (_, i) => ({ rating: (i + 1) / 2, count: rated.filter((t) => t.rating === (i + 1) / 2).length }));
  const types = [...new Set(rated.map((t) => t.type))];
  const byFormat = types.map((type) => {
    const xs = rated.filter((t) => t.type === type);
    return { type, label: TYPE_LABEL[type], n: xs.length, avg: xs.length >= MIN_GROUP ? round2(xs.reduce((a, t) => a + t.rating!, 0) / xs.length) : null, distribution: Array.from({ length: 10 }, (_, i) => xs.filter((t) => t.rating === (i + 1) / 2).length) };
  }).sort((a, b) => b.n - a.n);
  const dim = (d: string) => (t: LibItem) => t.features.filter((f) => f.dimension === d).map((f) => ({ key: f.key, label: f.label }));
  const genres = groupBy(rated, dim("genre"), mean);
  const franchises = groupBy(rated, dim("franchise"), mean);
  const creators = groupBy(rated, dim("creator"), mean, 15);
  const periods = groupBy(rated, dim("period"), mean);
  periods.groups.sort((a, b) => a.label.localeCompare(b.label));
  const rec = recordedRatings(db);
  const years = new Map<string, number[]>();
  for (const r of rec) years.set(r.day.slice(0, 4), [...(years.get(r.day.slice(0, 4)) ?? []), r.rating]);
  const overTime = [...years].filter(([, xs]) => xs.length >= MIN_GROUP).sort().map(([year, xs]) => ({ year, avg: round2(xs.reduce((a, x) => a + x, 0) / xs.length), n: xs.length, basis: "recorded" as const }));
  const notes: string[] = [];
  if (!overTime.length) notes.push("Rating behaviour over time appears once ratings have been recorded over time (rating changes from Sprint 05, Rating Lab snapshots, or ratings at rewatches). Today's ratings are never back-dated.");
  if (!creators.groups.length) notes.push("Not enough rated titles share a creator, studio or developer to say anything reliable.");
  return {
    state: rated.length === 0 ? "empty" : rated.length < 5 ? "insufficient" : "ok",
    rated: rated.length, mean, sd, distribution, byFormat, genres, franchises, creators, periods,
    criteria: criteriaAssociation(db), rewatch: firstVsRewatch(db), overTime, notes,
  };
}
