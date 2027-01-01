import { getDb } from "../../db";
import { all, one } from "./util";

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
  const t = `${to}\uffff`;
  const out: KindInsight[] = [];
  const kinds = all<{ type: string }>(db, `SELECT DISTINCT type FROM media ORDER BY CASE type WHEN 'movie' THEN 0 WHEN 'tv' THEN 1 WHEN 'anime' THEN 2 WHEN 'game' THEN 3 WHEN 'book' THEN 4 WHEN 'manga' THEN 5 ELSE 6 END`);
  for (const { type } of kinds) {
    const c = one<Record<string, number | null>>(
      db,
      `SELECT COUNT(*) titles, SUM(r.status = 'completed') finished, SUM(r.status = 'watching') inProgress, SUM(r.status = 'plan') planned, SUM(r.status = 'dropped') dropped,
              SUM(r.rating IS NOT NULL) rated, ROUND(AVG(r.rating), 2) avg FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type = ?`,
      type,
    )!;
    const units: { label: string; value: number }[] = [];
    let estimated = 0;
    const n = (sql: string, ...a: unknown[]) => Number(one<{ n: number }>(db, sql, ...a)?.n ?? 0);
    if (type === "movie") {
      units.push({ label: "films watched", value: n(`SELECT COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_on BETWEEN ? AND ?`, from, t) });
      units.push({ label: "rewatches", value: n(`SELECT COUNT(*) n FROM watch_log w JOIN media m ON m.id = w.media_id WHERE m.type = 'movie' AND w.watched_on BETWEEN ? AND ?`, from, t) });
      estimated = n(`SELECT COALESCE(SUM(COALESCE(NULLIF(m.runtime_min, 0), 110)), 0) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_on BETWEEN ? AND ?`, from, t);
    } else if (type === "tv" || type === "anime") {
      const eps = n(`SELECT COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.type = ? AND a.state = 'watched' AND a.watched_at BETWEEN ? AND ?`, type, from, t);
      units.push({ label: "episodes watched", value: eps });
      estimated = n(`SELECT COALESCE(SUM(COALESCE(NULLIF(m.runtime_min, 0), ?)), 0) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.type = ? AND a.state = 'watched' AND a.watched_at BETWEEN ? AND ?`, type === "tv" ? 40 : 24, type, from, t);
    } else if (type === "game") {
      units.push({ label: "games finished", value: n(`SELECT COUNT(*) n FROM run r JOIN media m ON m.id = r.media_id WHERE m.type = 'game' AND r.outcome IN ('finished','main_story','full') AND r.finished_on BETWEEN ? AND ?`, from, t) });
      units.push({ label: "100% completions", value: n(`SELECT COUNT(*) n FROM run r JOIN media m ON m.id = r.media_id WHERE m.type = 'game' AND r.outcome = 'full' AND r.finished_on BETWEEN ? AND ?`, from, t) });
      units.push({ label: "play sessions", value: n(`SELECT COUNT(*) n FROM activity_session x JOIN media m ON m.id = x.media_id WHERE m.type = 'game' AND COALESCE(x.started_at, x.created_at) BETWEEN ? AND ?`, from, t) });
    } else {
      if (type === "book") {
        units.push({ label: "books finished", value: n(`SELECT COUNT(*) n FROM run r JOIN media m ON m.id = r.media_id WHERE m.type = 'book' AND r.outcome = 'finished' AND r.finished_on BETWEEN ? AND ?`, from, t) });
        units.push({ label: "pages read (logged)", value: n(`SELECT COALESCE(SUM(MAX(0, x.to_pos - COALESCE(x.from_pos, 0))), 0) n FROM activity_session x JOIN media m ON m.id = x.media_id WHERE m.type = 'book' AND x.unit = 'page' AND x.to_pos IS NOT NULL AND COALESCE(x.started_at, x.created_at) BETWEEN ? AND ?`, from, t) });
      }
      const label = type === "comic" ? "issues read" : "chapters read";
      const read = n(`SELECT COUNT(*) n FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id JOIN media m ON m.id = u.media_id WHERE m.type = ? AND u.kind IN ('chapter', 'issue') AND k.state = 'read' AND k.read_at BETWEEN ? AND ?`, type, from, t);
      // Books are usually tracked by page; show chapters only when you track them.
      if (type !== "book" || read > 0) units.push({ label, value: read });
      if (type !== "book") units.push({ label: "volumes read", value: n(`SELECT COUNT(*) n FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id JOIN media m ON m.id = u.media_id WHERE m.type = ? AND u.kind IN ('volume', 'collected') AND k.state = 'read' AND k.read_at BETWEEN ? AND ?`, type, from, t) });
    }
    const recorded = n(`SELECT COALESCE(SUM(x.duration_min), 0) n FROM activity_session x JOIN media m ON m.id = x.media_id WHERE m.type = ? AND COALESCE(x.started_at, x.created_at) BETWEEN ? AND ?`, type, from, t);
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
