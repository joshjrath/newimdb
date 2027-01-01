import { getDb } from "../../db";
import { all, one } from "./util";
import { ledger } from "../../analytics/ledger";
import { summarize } from "../../analytics/facts";

/**
 * Insights per format. Units are never added across kinds (no "episodes + pages"), and time is
 * labelled: `recorded` = sessions you timed or logged; `estimated` = screen runtimes
 * (a film's runtime, an episode's typical length). Reading and play time are never estimated.
 */
export interface KindInsight {
  type: string;
  titles: number;
  finished: number;
  inProgress: number;
  planned: number;
  dropped: number;
  rated: number;
  averageRating: number | null;
  /** The kind's own count of things done this period (films, episodes, chapters, pages…). */
  units: { label: string; value: number }[];
  time: { recordedMin: number; estimatedMin: number };
  topGenres: { name: string; count: number }[];
}

export function kindInsights(from: string, to: string, db = getDb()): KindInsight[] {
  const entries = ledger(db);
  const range = { from, to };
  const out: KindInsight[] = [];
  const kinds = all<{ type: string }>(db, `SELECT DISTINCT type FROM media ORDER BY CASE type WHEN 'movie' THEN 0 WHEN 'tv' THEN 1 WHEN 'anime' THEN 2 WHEN 'game' THEN 3 WHEN 'book' THEN 4 WHEN 'manga' THEN 5 ELSE 6 END`);
  for (const { type } of kinds) {
    const c = one<Record<string, number | null>>(
      db,
      `SELECT COUNT(*) titles, SUM(r.status = 'completed') finished, SUM(r.status = 'watching') inProgress, SUM(r.status = 'plan') planned, SUM(r.status = 'dropped') dropped,
              SUM(r.rating IS NOT NULL) rated, ROUND(AVG(r.rating), 2) avg FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = ?`,
      type,
    )!;
    // Units and time from the shared ledger (local days, rewatches included, each record once).
    const f = summarize(entries.filter((e) => e.type === type), range);
    const units: { label: string; value: number }[] = [];
    const n = (sql: string, ...a: unknown[]) => Number(one<{ n: number }>(db, sql, ...a)?.n ?? 0);
    if (type === "movie") {
      units.push({ label: "films watched", value: f.films });
      units.push({ label: "rewatches", value: f.rewatches });
    } else if (type === "tv" || type === "anime") {
      units.push({ label: "episodes watched", value: f.episodes[type] });
      if (f.rewatches) units.push({ label: "rewatches", value: f.rewatches });
    } else if (type === "game") {
      units.push({ label: "games finished", value: f.gamesFinished });
      units.push({ label: "100% completions", value: entries.filter((e) => e.type === "game" && e.source === "finish" && e.outcome === "full" && e.day && e.day >= from && e.day <= to).length });
      units.push({ label: "play sessions", value: f.sessions });
    } else {
      if (type === "book") {
        units.push({ label: "books finished", value: f.booksFinished });
        units.push({ label: "pages read (logged)", value: Math.round(f.pages) });
      }
      const label = type === "comic" ? "issues read" : "chapters read";
      const read = type === "comic" ? f.issues : f.chapters;
      // Books are usually tracked by page; show chapters only when you track them.
      if (type !== "book" || read > 0) units.push({ label, value: read });
      if (type !== "book") units.push({ label: "volumes read", value: f.volumes });
    }
    const recorded = f.time.recordedMin;
    const estimated = f.time.estimatedMin;
    const topGenres = all<{ name: string; count: number }>(db, `SELECT j.value AS name, COUNT(*) count FROM media m, json_each(m.genres) j WHERE m.type = ? GROUP BY lower(j.value) ORDER BY count DESC LIMIT 5`, type);
    out.push({
      type, titles: Number(c.titles ?? 0), finished: Number(c.finished ?? 0), inProgress: Number(c.inProgress ?? 0), planned: Number(c.planned ?? 0), dropped: Number(c.dropped ?? 0),
      rated: Number(c.rated ?? 0), averageRating: c.avg ?? null, units, time: { recordedMin: Math.round(recorded), estimatedMin: Math.round(estimated) }, topGenres,
    });
  }
  return out;
}

/** Rating distribution per kind on the half-star scale (unchanged values, counted as stored). */
export function ratingDistribution(db = getDb()) {
  return all<{ type: string; rating: number; n: number }>(db, `SELECT m.type, r.rating, COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE r.rating IS NOT NULL GROUP BY m.type, r.rating ORDER BY m.type, r.rating`);
}
