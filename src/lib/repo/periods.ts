import { getDb, type DB } from "../db";
import { mediaHref } from "../domain/links";
import type { MediaType } from "../domain/types";

/** Time ranges for Insights. */
export const PERIODS = [
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
  { key: "year", label: "This year" },
  { key: "last-year", label: "Last year" },
  { key: "all", label: "All time" },
] as const;
export type PeriodKey = (typeof PERIODS)[number]["key"];

export function periodRange(key: PeriodKey, today = new Date().toISOString().slice(0, 10)): { from: string; to: string; label: string } {
  const y = Number(today.slice(0, 4));
  const back = (days: number) => new Date(Date.parse(today + "T12:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
  switch (key) {
    case "30d": return { from: back(29), to: today, label: "the last 30 days" };
    case "90d": return { from: back(89), to: today, label: "the last 90 days" };
    case "year": return { from: `${y}-01-01`, to: today, label: String(y) };
    case "last-year": return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: String(y - 1) };
    default: return { from: "0000-01-01", to: "9999-12-31", label: "all time" };
  }
}

export interface PeriodSummary {
  label: string;
  movies: number;
  theater: number;
  episodes: number;
  rewatches: number;
  minutes: number;
  /** Titles you finished or rated in the period (movies by watch date, shows by last episode). */
  titles: number;
  averageRating: number | null;
  best: { id: number; type: MediaType; title: string; href: string; rating: number; posterUrl: string | null }[];
  busiestDay: { date: string; episodes: number } | null;
  topShow: { id: number; type: MediaType; title: string; href: string; episodes: number } | null;
  activeDays: number;
}

/**
 * What you watched between two dates, from your own records: films by their watch date,
 * episodes by when you marked them, rewatches by their date. Nothing is estimated except
 * runtime for titles with no runtime (110 min films, 45 min TV, 24 min anime).
 */
export function periodSummary(key: PeriodKey, db: DB = getDb(), today?: string): PeriodSummary {
  const { from, to, label } = periodRange(key, today);
  const toEnd = to + "T23:59:59.999Z";
  const n = (sql: string, ...a: unknown[]) => Number((db.prepare(sql).get(...a) as { n: number | null }).n ?? 0);
  const movies = n(`SELECT COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_on BETWEEN ? AND ?`, from, to);
  const theater = n(`SELECT COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_in = 'theater' AND r.watched_on BETWEEN ? AND ?`, from, to);
  const episodes = n(`SELECT COUNT(*) n FROM episode_assessment WHERE state = 'watched' AND watched_at BETWEEN ? AND ?`, from, toEnd);
  const rewatches = n(`SELECT COUNT(*) n FROM watch_log WHERE watched_on BETWEEN ? AND ?`, from, to);
  const movieMin = n(`SELECT SUM(COALESCE(m.runtime_min, 110)) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_on BETWEEN ? AND ?`, from, to);
  const rewatchMin = n(`SELECT SUM(COALESCE(m.runtime_min, 110)) n FROM watch_log w JOIN media m ON m.id = w.media_id WHERE w.watched_on BETWEEN ? AND ?`, from, to);
  const epMin = n(
    `SELECT SUM(COALESCE(m.runtime_min, CASE m.type WHEN 'anime' THEN 24 ELSE 45 END)) n
       FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
      WHERE a.state = 'watched' AND a.watched_at BETWEEN ? AND ?`,
    from, toEnd,
  );
  // Titles "in" the period: films watched in it, shows with an episode watched in it.
  const titleRows = db
    .prepare(
      `SELECT m.id, m.type, m.title, m.poster_url, r.rating FROM media m JOIN review r ON r.media_id = m.id
        WHERE (m.type = 'movie' AND r.watched_on BETWEEN ? AND ?)
           OR (m.type IN ('tv', 'anime') AND EXISTS (SELECT 1 FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id
                                              WHERE s.media_id = m.id AND a.state = 'watched' AND a.watched_at BETWEEN ? AND ?))`,
    )
    .all(from, to, from, toEnd) as { id: number; type: MediaType; title: string; poster_url: string | null; rating: number | null }[];
  const rated = titleRows.filter((r) => r.rating != null);
  const best = [...rated]
    .sort((a, b) => b.rating! - a.rating! || a.title.localeCompare(b.title))
    .slice(0, 6)
    .map((r) => ({ id: r.id, type: r.type, title: r.title, href: mediaHref(r), rating: r.rating!, posterUrl: r.poster_url }));
  const busy = db
    .prepare(`SELECT substr(watched_at, 1, 10) d, COUNT(*) n FROM episode_assessment WHERE state = 'watched' AND watched_at BETWEEN ? AND ? GROUP BY d ORDER BY n DESC, d DESC LIMIT 1`)
    .get(from, toEnd) as { d: string; n: number } | undefined;
  const top = db
    .prepare(
      `SELECT m.id, m.type, m.title, COUNT(*) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
        WHERE a.state = 'watched' AND a.watched_at BETWEEN ? AND ? GROUP BY m.id ORDER BY n DESC, m.title LIMIT 1`,
    )
    .get(from, toEnd) as { id: number; type: MediaType; title: string; n: number } | undefined;
  const activeDays = n(
    `SELECT COUNT(*) n FROM (
       SELECT substr(watched_at, 1, 10) d FROM episode_assessment WHERE state = 'watched' AND watched_at BETWEEN ? AND ?
       UNION SELECT r.watched_on FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_on BETWEEN ? AND ?
       UNION SELECT watched_on FROM watch_log WHERE watched_on BETWEEN ? AND ?)`,
    from, toEnd, from, to, from, to,
  );
  return {
    label, movies, theater, episodes, rewatches, minutes: movieMin + rewatchMin + epMin, titles: titleRows.length,
    averageRating: rated.length ? Math.round((rated.reduce((a, r) => a + r.rating!, 0) / rated.length) * 100) / 100 : null,
    best, busiestDay: busy ? { date: busy.d, episodes: busy.n } : null,
    topShow: top ? { id: top.id, type: top.type, title: top.title, href: mediaHref(top), episodes: top.n } : null,
    activeDays,
  };
}
