import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { mediaHref } from "../../domain/links";
import { TYPE_LABEL, type MediaType } from "../../domain/types";
import type { Forecast } from "../../intel/contracts";
import { characterVisibility } from "../../s4/depth/reveal";
import { franchiseTimeline } from "../history/profile";
import { bestPerGroup, predictMany } from "./predict";

/**
 * Franchise and sequel intelligence, on Universe Explorer data (franchise_member order, media_relation).
 * Spoiler-safe: characters are included only when visible under your Spoiler Shield (the same
 * characterVisibility rule every page uses), hidden relations are ignored, and only titles already
 * in your library are named. Forecasts are forecasts, never ratings.
 * For the UX area to place in the Universe Explorer: `franchiseInsights(franchiseId)`.
 */

export interface FranchiseEntry {
  id: number;
  title: string;
  type: MediaType;
  year: number | null;
  href: string;
  posterUrl: string | null;
  position: number | null;
  rating: number | null;
  status: string | null;
  experienced: boolean;
  forecast: Forecast | null;
}

export interface FranchiseInsights {
  id: number;
  name: string;
  state: "ok" | "insufficient" | "empty";
  entries: FranchiseEntry[];
  avg: number | null;
  aligned: FranchiseEntry[];
  /** Enthusiasm along the franchise order (or by year): where it rose or declined. */
  trajectory: { points: { title: string; rating: number; position: number | null }[]; trend: "rising" | "declining" | "steady" | "not enough data"; note: string };
  unexplored: FranchiseEntry[];
  mayEnjoy: FranchiseEntry[];
  byFormat: { type: MediaType; label: string; n: number; avg: number | null }[];
  byEra: { decade: string; n: number; avg: number | null }[];
  characters: { id: number; name: string; rating: number | null; favorite: boolean }[];
  charactersHidden: number;
  timeline: ReturnType<typeof franchiseTimeline>;
  notes: string[];
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export function franchiseInsights(franchiseId: number, db: DB = getDb()): FranchiseInsights {
  const f = db.prepare(`SELECT id, name FROM franchise WHERE id = ?`).get(franchiseId) as { id: number; name: string } | undefined;
  if (!f) throw new RepoError("not_found", "That franchise no longer exists.");
  const rows = db
    .prepare(
      `SELECT m.id, m.title, m.type, m.year, m.poster_url AS posterUrl, fm.order_position AS position, r.rating, r.status,
              (r.rating IS NOT NULL OR COALESCE(r.status, 'plan') <> 'plan' OR r.watched_on IS NOT NULL) AS experienced
         FROM franchise_member fm JOIN media m ON m.id = fm.media_id LEFT JOIN review r ON r.media_id = m.id
        WHERE fm.franchise_id = ? ORDER BY fm.order_position IS NULL, fm.order_position, m.year, m.title`,
    )
    .all(franchiseId) as (Omit<FranchiseEntry, "href" | "experienced" | "forecast"> & { experienced: number })[];
  const predictions = new Map(predictMany(rows.filter((r) => !r.experienced).map((r) => r.id), db).map((p) => [p.mediaId, p.forecast]));
  const entries: FranchiseEntry[] = rows.map((r) => ({ ...r, href: mediaHref(r), experienced: Boolean(r.experienced), forecast: r.experienced ? null : predictions.get(r.id) ?? null }));
  const rated = entries.filter((e) => e.rating != null);
  const avg = rated.length ? round2(rated.reduce((a, e) => a + e.rating!, 0) / rated.length) : null;
  const points = rated.map((e) => ({ title: e.title, rating: e.rating!, position: e.position }));
  let trend: FranchiseInsights["trajectory"]["trend"] = "not enough data";
  if (points.length >= 4) {
    const half = Math.floor(points.length / 2);
    const a = points.slice(0, half).reduce((s, p) => s + p.rating, 0) / half;
    const b = points.slice(half).reduce((s, p) => s + p.rating, 0) / (points.length - half);
    trend = b - a >= 0.4 ? "rising" : a - b >= 0.4 ? "declining" : "steady";
  }
  const byFormatM = new Map<MediaType, number[]>();
  for (const e of entries) byFormatM.set(e.type, [...(byFormatM.get(e.type) ?? []), ...(e.rating != null ? [e.rating] : [])]);
  const byFormat = [...byFormatM].map(([type, xs]) => ({ type, label: TYPE_LABEL[type], n: xs.length, avg: xs.length >= 2 ? round2(xs.reduce((a, x) => a + x, 0) / xs.length) : null }));
  const eraM = new Map<string, number[]>();
  for (const e of rated) if (e.year) { const arr = eraM.get(`${Math.floor(e.year / 10) * 10}s`); if (arr) arr.push(e.rating!); else eraM.set(`${Math.floor(e.year / 10) * 10}s`, [e.rating!]); }
  const byEra = [...eraM].sort().map(([decade, xs]) => ({ decade, n: xs.length, avg: xs.length >= 2 ? round2(xs.reduce((a, x) => a + x, 0) / xs.length) : null }));
  const chars = db.prepare(`SELECT DISTINCT c.id, c.name, c.rating, c.favorite FROM character c WHERE (c.franchise_id = ? OR c.id IN (SELECT cr.character_id FROM character_role cr JOIN franchise_member fm ON fm.media_id = cr.media_id WHERE fm.franchise_id = ?)) AND (c.rating IS NOT NULL OR c.favorite = 1) ORDER BY c.rating DESC`).all(franchiseId, franchiseId) as { id: number; name: string; rating: number | null; favorite: number }[];
  const vis = characterVisibility(chars.map((c) => c.id), db);
  const shown = chars.filter((c) => vis.get(c.id)?.visible);
  const unexplored = entries.filter((e) => !e.experienced);
  const notes: string[] = [];
  if (rated.length < 3) notes.push("Fewer than 3 rated entries: alignment and trends need more ratings to mean much.");
  if (byFormat.filter((x) => x.avg != null).length >= 2) {
    const best = [...byFormat].filter((x) => x.avg != null).sort((a, b) => b.avg! - a.avg!)[0];
    notes.push(`Across formats here you rate ${best.label.toLowerCase()} highest (${best.avg}★ over ${best.n}).`);
  }
  return {
    id: f.id, name: f.name, state: entries.length === 0 ? "empty" : rated.length === 0 ? "insufficient" : "ok",
    entries, avg,
    aligned: avg == null ? [] : rated.filter((e) => e.rating! >= avg).sort((a, b) => b.rating! - a.rating!).slice(0, 6),
    trajectory: { points, trend, note: points.some((p) => p.position != null) ? "Ordered by your franchise order; ratings are as of now." : "Ordered by release year; ratings are as of now." },
    unexplored,
    mayEnjoy: unexplored.filter((e) => e.forecast).sort((a, b) => (b.forecast!.stars ?? 0) - (a.forecast!.stars ?? 0)).slice(0, 5),
    byFormat, byEra,
    characters: shown.slice(0, 10).map((c) => ({ id: c.id, name: c.name, rating: c.rating, favorite: c.favorite === 1 })),
    charactersHidden: chars.length - shown.length,
    timeline: franchiseTimeline(franchiseId, db),
    notes,
  };
}

/** Franchises ranked for "which franchise should I explore next": unexplored entries with the best forecasts (one model build). */
export function franchisesToExplore(db: DB = getDb(), limit = 5) {
  const rows = db
    .prepare(
      `SELECT fm.franchise_id AS fid, f.name, fm.media_id AS mid,
              (r.rating IS NOT NULL OR COALESCE(r.status, 'plan') <> 'plan' OR r.watched_on IS NOT NULL) AS exp, r.rating
         FROM franchise_member fm JOIN franchise f ON f.id = fm.franchise_id LEFT JOIN review r ON r.media_id = fm.media_id`,
    )
    .all() as { fid: number; name: string; mid: number; exp: number; rating: number | null }[];
  const open = [...new Set(rows.filter((r) => !r.exp).map((r) => r.mid))];
  if (!open.length) return [];
  const groups = new Map<number, number[]>();
  for (const r of rows) if (!r.exp) { const arr = groups.get(r.fid); if (arr) arr.push(r.mid); else groups.set(r.fid, [r.mid]); }
  // Full forecasts only for the most promising franchises (pre-scored with the taste model).
  const best = bestPerGroup(groups, Math.max(limit * 3, 10), db);
  const by = new Map<number, { id: number; name: string; started: boolean; ratings: number[]; unexplored: number; best: ReturnType<typeof predictMany>[number] | null }>();
  for (const r of rows) {
    const x = by.get(r.fid) ?? { id: r.fid, name: r.name, started: false, ratings: [], unexplored: 0, best: best.get(r.fid) ?? null };
    if (r.exp) x.started = true;
    if (r.rating != null) x.ratings.push(r.rating);
    if (!r.exp) x.unexplored++;
    by.set(r.fid, x);
  }
  return [...by.values()]
    .filter((x) => x.best)
    .map((x) => ({ id: x.id, name: x.name, best: x.best!, unexplored: x.unexplored, avg: x.ratings.length ? round2(x.ratings.reduce((a, v) => a + v, 0) / x.ratings.length) : null, started: x.started }))
    .sort((a, b) => b.best.forecast!.stars - a.best.forecast!.stars || Number(b.started) - Number(a.started))
    .slice(0, limit);
}
