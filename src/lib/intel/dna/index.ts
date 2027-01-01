import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { ledger, timeZoneOf, type LedgerEntry } from "../../analytics/ledger";
import { timeSplit } from "../../analytics/facts";
import type { Dna, DnaFacet, Evidence } from "../contracts";
import { loadLibrary, type Dimension, type LibItem } from "./library";
import { buildModel, confidenceOf, loadAdjustments, loadPenalties, stars, type Adjustment, type TasteModel } from "./model";

/**
 * Entertainment DNA: what your own records say about your taste.
 *
 * Four separate measures per facet, never blended into one number:
 *  - enjoyment: shrunk (rating − your average) for titles with it, mapped to −1…1 (±1.5★ = ±1)
 *  - frequency: titles you've experienced with it (rated or not)
 *  - completion: finished ÷ (finished + dropped)
 *  - n / confidence: how many ratings the enjoyment rests on (low < 3 ≤ medium < 8 ≤ high)
 * Popularity (IMDb score) is never used here: the DNA is about you, not the crowd.
 */

/** Ratings needed before a profile is worth showing. */
export const MIN_RATINGS = 5;
const ENJOY_SCALE = 1.5;

/** A facet plus the key corrections are stored under (normalised value, or franchise id). */
export type DnaFacetX = DnaFacet & { key: string; href?: string };
export type DnaX = Omit<Dna, "facets"> & { facets: DnaFacetX[] };

const DIM_ORDER: Dimension[] = ["kind", "genre", "theme", "franchise", "creator", "period", "character"];

function facetFrom(m: TasteModel, id: string): DnaFacetX | null {
  const s = m.stats.get(id);
  if (!s) return null;
  const decided = s.finished + s.dropped;
  const evidence: Evidence[] = [];
  if (s.rated && m.mean != null) {
    const avg = s.ratedItems.reduce((a, r) => a + r.rating, 0) / s.rated;
    evidence.push({ text: `${s.rated} rated, averaging ${avg.toFixed(2)}★ vs your ${m.mean.toFixed(2)}★ overall (${stars(s.raw)} after shrinkage)` });
    for (const r of s.ratedItems.slice(0, 3)) evidence.push({ text: `${r.title}: ${r.rating}★`, href: mediaHref({ id: r.id, type: r.type as MediaType, title: r.title }) });
    if (s.rated > 4) {
      const low = s.ratedItems[s.ratedItems.length - 1];
      evidence.push({ text: `Lowest: ${low.title}, ${low.rating}★`, href: mediaHref({ id: low.id, type: low.type as MediaType, title: low.title }) });
    }
  }
  if (decided) evidence.push({ text: `${s.finished} finished, ${s.dropped} dropped` });
  if (s.adjusted) evidence.push({ text: `Your correction: ${STANCE_TEXT[s.adjusted]}` });
  return {
    key: s.feature.key,
    ...(s.feature.dimension === "franchise" ? { href: `/franchises/${s.feature.key}` } : {}),
    dimension: s.feature.dimension,
    value: s.feature.dimension === "kind" ? TYPE_LABEL[s.feature.key as MediaType] ?? s.feature.label : s.feature.label,
    enjoyment: s.rated ? clamp(s.weight / ENJOY_SCALE) : s.adjusted && s.adjusted !== "hide" ? clamp(s.weight / ENJOY_SCALE) : null,
    frequency: s.frequency,
    completionRate: decided ? s.finished / decided : null,
    n: s.rated,
    confidence: confidenceOf(s.rated),
    evidence,
    ...(s.adjusted ? { adjusted: s.adjusted } : {}),
  };
}
const clamp = (x: number) => Math.max(-1, Math.min(1, Math.round(x * 100) / 100));
export const STANCE_TEXT = { more: "I like this more than my ratings show", less: "I like this less than my ratings show", not_me: "This isn't me", hide: "Hidden from my profile" } as const;

/** Characters you rated: compared with your average title rating, separately from titles. */
function characterFacets(db: DB, mean: number | null, adj: Adjustment[]): DnaFacetX[] {
  const rows = db.prepare(`SELECT c.id, c.name, c.rating, c.favorite, (SELECT GROUP_CONCAT(m.title, ', ') FROM character_role cr JOIN media m ON m.id = cr.media_id WHERE cr.character_id = c.id) AS works FROM character c WHERE c.rating IS NOT NULL OR c.favorite = 1 ORDER BY c.rating DESC, c.name`).all() as { id: number; name: string; rating: number | null; favorite: number; works: string | null }[];
  const a = new Map(adj.filter((x) => x.dimension === "character").map((x) => [x.value, x.stance]));
  return rows.map((c) => {
    const key = c.name.toLowerCase();
    const stance = a.get(key);
    const evidence: Evidence[] = [];
    if (c.rating != null) evidence.push({ text: `You rated ${c.name} ${c.rating}★`, href: "/characters" });
    if (c.favorite) evidence.push({ text: "Marked as a favourite", href: "/characters" });
    if (c.works) evidence.push({ text: `Appears in ${c.works}` });
    return {
      key,
      dimension: "character" as const,
      value: c.name,
      enjoyment: c.rating != null && mean != null ? clamp((c.rating - mean) / ENJOY_SCALE) : null,
      frequency: 1,
      completionRate: null,
      n: c.rating != null ? 1 : 0,
      confidence: "low" as const,
      evidence,
      ...(stance ? { adjusted: stance } : {}),
    };
  }).filter((f) => f.adjusted !== "hide");
}

function basisOf(lib: LibItem[], m: TasteModel): string {
  const byKind = new Map<MediaType, number>();
  for (const t of lib) if (t.experienced) byKind.set(t.type, (byKind.get(t.type) ?? 0) + 1);
  const kinds = [...byKind].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${TYPE_LABEL[k].toLowerCase()}${n === 1 ? "" : "s"}`).join(", ");
  return `${m.ratedCount} rating${m.ratedCount === 1 ? "" : "s"} across ${m.experiencedCount} experienced title${m.experiencedCount === 1 ? "" : "s"}${kinds ? ` (${kinds})` : ""}`;
}

export function tasteProfile(db: DB = getDb()): DnaX {
  const lib = loadLibrary(db);
  const adj = loadAdjustments(db);
  const m = buildModel(lib, adj, loadPenalties(db));
  if (!m.experiencedCount) return { state: "empty", basis: "No titles with any recorded activity yet.", facets: [], averageRating: null };
  const facets: DnaFacetX[] = [];
  for (const [id, s] of m.stats) {
    if (s.adjusted === "hide") continue;
    const f = facetFrom(m, id);
    if (f) facets.push(f);
  }
  facets.push(...characterFacets(db, m.mean, adj));
  facets.sort((a, b) => DIM_ORDER.indexOf(a.dimension) - DIM_ORDER.indexOf(b.dimension) || (b.enjoyment ?? -9) - (a.enjoyment ?? -9) || b.frequency - a.frequency || a.value.localeCompare(b.value));
  return {
    state: m.ratedCount >= MIN_RATINGS ? "ok" : "insufficient",
    basis: basisOf(lib, m),
    facets,
    averageRating: m.mean == null ? null : Math.round(m.mean * 100) / 100,
  };
}

// ---- the dashboard: everything the DNA page shows beyond the facets -------------------------

export interface DnaDashboard {
  dna: DnaX;
  ratedCount: number;
  ratingSd: number | null;
  /** Half-star histogram of your ratings. */
  distribution: { rating: number; count: number }[];
  formats: { type: MediaType; label: string; experienced: number; rated: number; avg: number | null; finished: number; dropped: number; active: number }[];
  /** Year by year (from dated records): volume, average rating and the genre you rated highest that year. */
  evolution: { year: string; entries: number; rated: number; avg: number | null; topKind: string | null; topGenre: string | null; minutes: number }[];
  habits: {
    weekday: { day: string; entries: number }[];
    shared: number;
    solo: number;
    rewatches: number;
    theater: number;
    sessions: { count: number; medianMin: number | null };
    undated: number;
  };
  criteria: { key: string; label: string; n: number; avg: number; vsOverall: number | null }[];
  adjustments: Adjustment[];
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function dnaDashboard(db: DB = getDb()): DnaDashboard {
  const dna = tasteProfile(db);
  const lib = loadLibrary(db);
  const m = buildModel(lib, [], new Map());
  const rated = lib.filter((t) => t.rating != null);
  const distribution = Array.from({ length: 10 }, (_, i) => ({ rating: (i + 1) / 2, count: rated.filter((t) => t.rating === (i + 1) / 2).length }));

  const formats = [...new Set(lib.map((t) => t.type))].map((type) => {
    const xs = lib.filter((t) => t.type === type);
    const r = xs.filter((t) => t.rating != null);
    return {
      type, label: TYPE_LABEL[type], experienced: xs.filter((t) => t.experienced).length, rated: r.length,
      avg: r.length ? round2(r.reduce((a, t) => a + t.rating!, 0) / r.length) : null,
      finished: xs.filter((t) => t.status === "completed").length, dropped: xs.filter((t) => t.status === "dropped").length,
      active: xs.filter((t) => t.status === "watching").length,
    };
  }).sort((a, b) => b.experienced - a.experienced);

  let entries: LedgerEntry[] = [];
  try {
    entries = ledger(db, timeZoneOf(db));
  } catch {
    entries = [];
  }
  const byId = new Map(lib.map((t) => [t.id, t]));
  const years = new Map<string, LedgerEntry[]>();
  for (const e of entries) if (e.day) years.set(e.day.slice(0, 4), [...(years.get(e.day.slice(0, 4)) ?? []), e]);
  const evolution = [...years].sort((a, b) => a[0].localeCompare(b[0])).map(([year, es]) => {
    // Titles first finished/recorded that year, rated: one vote each.
    const titles = [...new Set(es.map((e) => e.mediaId))].map((id) => byId.get(id)).filter((t): t is LibItem => Boolean(t));
    const r = titles.filter((t) => t.rating != null);
    const kinds = new Map<string, number>();
    for (const e of es) kinds.set(e.type, (kinds.get(e.type) ?? 0) + 1);
    const g = new Map<string, { s: number; n: number; label: string }>();
    if (m.mean != null) for (const t of r) for (const f of t.features) if (f.dimension === "genre") {
      const x = g.get(f.key) ?? { s: 0, n: 0, label: f.label };
      x.s += t.rating! - m.mean;
      x.n++;
      g.set(f.key, x);
    }
    const topGenre = [...g.values()].filter((x) => x.n >= 2).sort((a, b) => b.s / (b.n + 2) - a.s / (a.n + 2))[0]?.label ?? null;
    const topKind = [...kinds].sort((a, b) => b[1] - a[1])[0]?.[0];
    return {
      year, entries: es.length, rated: r.length, avg: r.length ? round2(r.reduce((a, t) => a + t.rating!, 0) / r.length) : null,
      topKind: topKind ? TYPE_LABEL[topKind as MediaType] : null, topGenre, minutes: timeSplit(es).doneMin, // recorded + estimated, from the shared definition
    };
  });

  const weekday = WEEKDAYS.map((day) => ({ day, entries: 0 }));
  for (const e of entries) if (e.day) weekday[(new Date(`${e.day}T12:00:00Z`).getUTCDay() + 6) % 7].entries++;
  const sessionMins = entries.filter((e) => e.source === "session" && e.recordedMin > 0).map((e) => e.recordedMin).sort((a, b) => a - b);
  const criteria = (db.prepare(`SELECT c.criterion AS key, COALESCE(rc.label, c.criterion) AS label, COUNT(*) AS n, AVG(c.score) AS avg, AVG(c.score - r.rating) AS vs FROM criterion_score c LEFT JOIN rating_criterion rc ON rc.key = c.criterion LEFT JOIN review r ON r.media_id = c.media_id GROUP BY c.criterion ORDER BY n DESC`).all() as { key: string; label: string; n: number; avg: number; vs: number | null }[])
    .map((c) => ({ key: c.key, label: c.label, n: c.n, avg: round2(c.avg), vsOverall: c.vs == null ? null : round2(c.vs) }));

  return {
    dna, ratedCount: m.ratedCount, ratingSd: m.sd == null ? null : round2(m.sd), distribution, formats, evolution,
    habits: {
      weekday,
      shared: entries.filter((e) => e.shared).length,
      solo: entries.filter((e) => !e.shared).length,
      rewatches: entries.filter((e) => e.source === "rewatch").length,
      theater: entries.filter((e) => e.theater).length,
      sessions: { count: sessionMins.length, medianMin: sessionMins.length ? sessionMins[Math.floor(sessionMins.length / 2)] : null },
      undated: entries.filter((e) => !e.day).length,
    },
    criteria,
    adjustments: loadAdjustments(db),
  };
}
const round2 = (x: number) => Math.round(x * 100) / 100;

// ---- corrections ---------------------------------------------------------------------------

import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { newUid, now } from "../../repo/eco/util";

export const DIMENSIONS: Dimension[] = ["genre", "theme", "kind", "creator", "franchise", "period", "character"];
export const STANCES = ["more", "less", "not_me", "hide"] as const;

/**
 * Record a correction ("I like this more", "this isn't me", "hide"). Only taste_adjustment is
 * written; ratings and history are untouched. Returns the previous stance for undo.
 */
export function setAdjustment(input: { dimension: Dimension; value: string; stance: (typeof STANCES)[number] | null; note?: string }, db: DB = getDb()) {
  if (!DIMENSIONS.includes(input.dimension)) throw new RepoError("invalid", "Unknown dimension.");
  const value = input.value.trim().toLowerCase().slice(0, 120);
  if (!value) throw new RepoError("invalid", "Pick what to correct.");
  const prev = db.prepare(`SELECT stance, note FROM taste_adjustment WHERE dimension = ? AND value = ?`).get(input.dimension, value) as { stance: string; note: string } | undefined;
  db.transaction(() => {
    if (input.stance == null) db.prepare(`DELETE FROM taste_adjustment WHERE dimension = ? AND value = ?`).run(input.dimension, value);
    else {
      if (!(STANCES as readonly string[]).includes(input.stance)) throw new RepoError("invalid", "Unknown correction.");
      db.prepare(`INSERT INTO taste_adjustment (uid, dimension, value, stance, note, created_at) VALUES (?,?,?,?,?,?)
                  ON CONFLICT (dimension, value) DO UPDATE SET stance = excluded.stance, note = excluded.note`).run(newUid(), input.dimension, value, input.stance, (input.note ?? "").slice(0, 500), now());
    }
    audit(db, "taste_adjust", "taste_adjustment", null, { dimension: input.dimension, value, stance: input.stance });
  })();
  return { dimension: input.dimension, value, previous: prev ? { stance: prev.stance, note: prev.note } : null };
}
