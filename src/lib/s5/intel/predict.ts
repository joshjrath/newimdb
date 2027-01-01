import { memoByData } from "../history/memo";
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import { INVERSE, type Relation } from "../../repo/eco/franchises";
import type { Evidence, Forecast } from "../../intel/contracts";
import { MIN_RATINGS } from "../../intel/dna";
import { loadLibrary, type LibItem } from "../../intel/dna/library";
import { buildModel, loadAdjustments, loadPenalties, type TasteModel } from "../../intel/dna/model";
import { forecastFrom, taste } from "../../intel/recs";
import type { Candidate } from "../../intel/recs/candidates";
import { activeFeedback, feedbackIndex } from "../../intel/recs/feedback";
import { characterVisibility } from "../../s4/depth/reveal";
import { criteriaAssociation } from "./ratings";

/**
 * Predicted enjoyment for one title in your library — the existing recommender's taste score
 * (the DNA model), plus other grounded signals:
 *   continuation   a prequel/source you rated (±0.5★ at most, (its rating − your average) / 2)
 *   characters     characters in it you've already rated elsewhere, only if spoiler-visible (±0.2★)
 *   feedback       "interested" / "saved" (+0.5★ / +0.25★, as in Recommendations)
 *   format/length  your completion record for that format and length (a heads-up, no number)
 *   criteria       which of your criteria for that format follow your overall rating (explanation)
 *   goals          whether it counts towards a goal you set (explanation)
 * The result is a FORECAST with a range and a plain-language confidence. It is never a rating,
 * is never written to review.rating, and is computed fresh each time.
 */

export interface Prediction {
  mediaId: number;
  title: string;
  type: MediaType;
  href: string;
  state: "ok" | "insufficient" | "experienced";
  forecast: Forecast | null;
  why: Evidence[];
  influences: { id: number; title: string; rating: number; href: string }[];
  risks: Evidence[];
  confidenceWhy: string;
  label: string;
  /** Your actual rating, when you've already rated it (the forecast is then only a comparison). */
  yourRating: number | null;
}

export const FORECAST_LABEL = "Forecast from your own ratings — not a rating, and never saved as one.";

interface Ctx {
  lib: LibItem[];
  byId: Map<number, LibItem>;
  m: TasteModel;
  fb: ReturnType<typeof feedbackIndex>;
  rel: Map<number, { other: LibItem; relation: string }[]>;
  completion: Map<string, { finished: number; dropped: number }>;
}

function context(db: DB): Ctx {
  return memoByData(db, "predict.context", () => buildContext(db));
}
function buildContext(db: DB): Ctx {
  const lib = loadLibrary(db);
  const byId = new Map(lib.map((t) => [t.id, t]));
  const m = buildModel(lib, loadAdjustments(db), loadPenalties(db));
  const rel = new Map<number, { other: LibItem; relation: string }[]>();
  for (const r of db.prepare(`SELECT from_media_id AS a, to_media_id AS b, relation FROM media_relation WHERE hidden = 0`).all() as { a: number; b: number; relation: string }[]) {
    const A = byId.get(r.a), B = byId.get(r.b);
    if (!A || !B) continue;
    { const arr = rel.get(r.a); if (arr) arr.push({ other: B, relation: r.relation }); else rel.set(r.a, [{ other: B, relation: r.relation }]); }
    { const arr = rel.get(r.b); if (arr) arr.push({ other: A, relation: INVERSE[r.relation as Relation] ?? "related" }); else rel.set(r.b, [{ other: A, relation: INVERSE[r.relation as Relation] ?? "related" }]); }
  }
  const completion = new Map<string, { finished: number; dropped: number }>();
  for (const t of lib) {
    const k = `${t.type}|${lengthBucket(t, db)}`;
    const c = completion.get(k) ?? { finished: 0, dropped: 0 };
    if (t.status === "completed") c.finished++;
    if (t.status === "dropped") c.dropped++;
    completion.set(k, c);
  }
  return { lib, byId, m, fb: feedbackIndex(activeFeedback(db)), rel, completion };
}

const epCache = new WeakMap<DB, Map<number, number>>();
function episodesOf(db: DB, id: number): number {
  let c = epCache.get(db);
  if (!c) {
    c = new Map((db.prepare(`SELECT s.media_id AS id, COUNT(*) AS n FROM segment s JOIN episode e ON e.segment_id = s.id WHERE s.kind IN ('season','cour') GROUP BY s.media_id`).all() as { id: number; n: number }[]).map((r) => [r.id, r.n]));
    epCache.set(db, c);
  }
  return c.get(id) ?? 0;
}
function lengthBucket(t: LibItem, db: DB): "short" | "medium" | "long" | "n/a" {
  if (t.type !== "tv" && t.type !== "anime") return "n/a";
  const n = episodesOf(db, t.id);
  return n === 0 ? "n/a" : n <= 13 ? "short" : n <= 50 ? "medium" : "long";
}

function predictWith(c: Ctx, db: DB, id: number): Prediction {
  const t = c.byId.get(id);
  if (!t) throw new RepoError("not_found", "That title isn't in your library.");
  const base = { mediaId: id, title: t.title, type: t.type, href: mediaHref(t), label: FORECAST_LABEL, yourRating: t.rating };
  if (c.m.ratedCount < MIN_RATINGS)
    return { ...base, state: "insufficient", forecast: null, why: [], influences: [], risks: [], confidenceWhy: `Rate at least ${MIN_RATINGS} titles for a forecast (you have ${c.m.ratedCount}).` };
  const ts = taste(c.m, { features: t.features } as Candidate);
  const mean = c.m.mean ?? 3.5;
  let extra = 0;
  const why: Evidence[] = [];
  const risks: Evidence[] = [];
  const influences = new Map<number, { id: number; title: string; rating: number; href: string }>();
  for (const p of ts.parts.slice(0, 4)) {
    const label = p.f.dimension === "kind" ? TYPE_LABEL[p.f.key as MediaType] ?? p.f.label : p.f.dimension === "franchise" ? `the ${p.f.label} franchise` : p.f.dimension === "creator" ? `titles by ${p.f.label}` : p.f.dimension === "period" ? `titles from the ${p.f.label}` : p.f.label;
    const s = `${p.w >= 0 ? "+" : "−"}${Math.abs(p.w).toFixed(2)}★`;
    (p.w >= 0 ? why : risks).push({ text: `${label}: ${s} for you${p.n ? ` (${p.n} rated${p.n < 3 ? ", low confidence" : ""})` : " (your taste correction)"}` });
    for (const r of p.top) if (p.w > 0) influences.set(r.id, { id: r.id, title: r.title, rating: r.rating, href: mediaHref({ id: r.id, type: r.type as MediaType, title: r.title }) });
  }
  // Continuation of something you rated.
  for (const l of c.rel.get(id) ?? []) {
    if ((l.relation === "prequel" || l.relation === "source") && l.other.rating != null) {
      const d = Math.max(-0.5, Math.min(0.5, (l.other.rating - mean) / 2));
      extra += d;
      (d >= 0 ? why : risks).push({ text: `${l.relation === "prequel" ? "Follows" : "Adapted from"} ${l.other.title}, which you rated ${l.other.rating}★`, href: mediaHref(l.other) });
      influences.set(l.other.id, { id: l.other.id, title: l.other.title, rating: l.other.rating, href: mediaHref(l.other) });
      break;
    }
  }
  // Characters you've rated elsewhere (only those visible under your spoiler settings).
  const chars = db.prepare(`SELECT c.id, c.name, c.rating FROM character_role cr JOIN character c ON c.id = cr.character_id WHERE cr.media_id = ? AND c.rating IS NOT NULL AND EXISTS (SELECT 1 FROM character_role o WHERE o.character_id = c.id AND o.media_id <> ?)`).all(id, id) as { id: number; name: string; rating: number }[];
  if (chars.length) {
    const vis = characterVisibility(chars.map((x) => x.id), db);
    const shown = chars.filter((x) => vis.get(x.id)?.visible);
    if (shown.length) {
      const avg = shown.reduce((a, x) => a + x.rating, 0) / shown.length;
      const d = Math.max(-0.2, Math.min(0.2, (avg - mean) * 0.15));
      extra += d;
      (d >= 0 ? why : risks).push({ text: `Features ${shown.slice(0, 2).map((x) => `${x.name} (${x.rating}★)`).join(", ")}, whom you've rated in other titles` });
    }
  }
  const b = c.fb.boost(`media:${t.uid}`);
  if (b) {
    extra += b.stars;
    why.push(...b.reasons.map((text) => ({ text })));
  }
  // Format and length: your completion record (shown, not scored).
  const lb = lengthBucket(t, db);
  const comp = c.completion.get(`${t.type}|${lb}`);
  if (comp && comp.finished + comp.dropped >= 4 && comp.dropped / (comp.finished + comp.dropped) >= 0.3)
    risks.push({ text: `You've dropped ${comp.dropped} of ${comp.finished + comp.dropped} ${lb !== "n/a" ? `${lb} ` : ""}${TYPE_LABEL[t.type].toLowerCase()} you started` });
  // Criteria that follow your overall rating for this format (an explanation, not a number).
  const crit = criteriaAssociation(db).filter((x) => x.format === t.type && (x.strength === "strong" || x.strength === "moderate")).slice(0, 2);
  if (crit.length) why.push({ text: `For ${TYPE_LABEL[t.type].toLowerCase()}, your overall rating follows ${crit.map((x) => `${x.label} (r = ${x.r}, ${x.n} titles)`).join(" and ")} most closely — worth checking how this one does there.` });
  // Goals you set that it would count towards.
  const goalWord: Partial<Record<MediaType, string>> = { book: "books", game: "games", manga: "chapters", comic: "chapters", tv: "episodes", anime: "episodes" };
  const gw = goalWord[t.type];
  const today = new Date().toISOString().slice(0, 10);
  const g = db.prepare(`SELECT metric, target FROM goal WHERE kind = 'metric' AND period_key IN (?, ?) AND metric IN (?, 'titles')`).all(today.slice(0, 4), today.slice(0, 7), gw ?? "titles") as { metric: string; target: number }[];
  if (g.length) why.push({ text: `Would count towards your ${g[0].metric} goal (${g[0].target})` });
  const forecast = forecastFrom(c.m, ts, extra);
  return {
    ...base,
    state: t.rating != null ? "experienced" : "ok",
    forecast,
    why: why.slice(0, 6),
    influences: [...influences.values()].slice(0, 5),
    risks: risks.slice(0, 4),
    confidenceWhy: forecast.why,
  };
}

/** A forecast for one library title. Never saves anything. */
export function predictEnjoyment(mediaId: number, db: DB = getDb()): Prediction {
  return predictWith(context(db), db, mediaId);
}

/** Forecasts for several titles (one model build). */
export function predictMany(ids: number[], db: DB = getDb()): Prediction[] {
  const c = context(db);
  return ids.filter((id) => c.byId.has(id)).map((id) => predictWith(c, db, id));
}

/**
 * Best forecast per group (e.g. per franchise) without explaining every title: titles are
 * pre-scored with the taste model, then only the top two per group, for the most promising
 * groups, get a full forecast. One model build for the whole call.
 */
export function bestPerGroup(groups: Map<number, number[]>, maxGroups: number, db: DB = getDb()): Map<number, Prediction> {
  const c = context(db);
  const out = new Map<number, Prediction>();
  if (c.m.ratedCount < MIN_RATINGS) return out;
  const pre = new Map<number, number>();
  const ranked = [...groups].map(([g, ids]) => {
    const scored = ids
      .filter((id) => c.byId.has(id))
      .map((id) => {
        if (!pre.has(id)) {
          const s = taste(c.m, { features: c.byId.get(id)!.features } as Candidate);
          pre.set(id, s.known >= 1 ? s.score : -Infinity);
        }
        return { id, s: pre.get(id)! };
      })
      .filter((x) => x.s > -Infinity)
      .sort((a, b) => b.s - a.s);
    return { g, top: scored.slice(0, 2), best: scored[0]?.s ?? -Infinity };
  });
  const done = new Map<number, Prediction>();
  for (const r of ranked.filter((x) => x.top.length).sort((a, b) => b.best - a.best).slice(0, maxGroups)) {
    for (const { id } of r.top) {
      if (!done.has(id)) done.set(id, predictWith(c, db, id));
      const p = done.get(id)!;
      const cur = out.get(r.g);
      if (p.forecast && (!cur?.forecast || p.forecast.stars > cur.forecast.stars)) out.set(r.g, p);
    }
  }
  return out;
}

/** Titles you haven't experienced, best forecast first (optionally by format). */
export function likelyNext(db: DB = getDb(), opts: { types?: MediaType[]; limit?: number; among?: number[] } = {}): Prediction[] {
  const c = context(db);
  if (c.m.ratedCount < MIN_RATINGS) return [];
  const pool = c.lib.filter((t) => (opts.among ? opts.among.includes(t.id) : !t.experienced) && (!opts.types?.length || opts.types.includes(t.type)));
  // Pre-score cheaply with the taste model, then explain only the top few.
  const pre = pool
    .map((t) => ({ id: t.id, s: taste(c.m, { features: t.features } as Candidate) }))
    .filter((x) => x.s.known >= 1)
    .sort((a, b) => b.s.score - a.s.score)
    .slice(0, Math.max(1, (opts.limit ?? 5) * 2));
  return pre.map((x) => predictWith(c, db, x.id)).sort((a, b) => (b.forecast?.stars ?? 0) - (a.forecast?.stars ?? 0)).slice(0, opts.limit ?? 5);
}
