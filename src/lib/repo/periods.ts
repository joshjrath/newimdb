import { getDb, type DB } from "../db";
import { mediaHref } from "../domain/links";
import type { MediaType } from "../domain/types";
import { ledger, timeZoneOf } from "../analytics/ledger";
import { summarize } from "../analytics/facts";
import { todayIn } from "../analytics/time";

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
  range: { from: string; to: string };
  movies: number;
  theater: number;
  episodes: number;
  rewatches: number;
  /** Recorded + estimated (kept for older callers); show the two separately. */
  minutes: number;
  recordedMin: number;
  estimatedMin: number;
  /** Items counted whose length isn't known (e.g. a whole-series rewatch). */
  untimed: number;
  chapters: number;
  issues: number;
  gamesFinished: number;
  booksFinished: number;
  /** Titles with any activity in the period (any kind). */
  titles: number;
  averageRating: number | null;
  best: { id: number; type: MediaType; title: string; href: string; rating: number; posterUrl: string | null }[];
  busiestDay: { date: string; episodes: number } | null;
  topShow: { id: number; type: MediaType; title: string; href: string; episodes: number } | null;
  activeDays: number;
  /** Lifetime records with no valid date: never placed in a period. */
  undated: number;
}

/**
 * What you did between two dates, from the shared activity ledger (src/lib/analytics): one entry
 * per record, local days in your time zone, rewatches included, estimated time labelled.
 */
export function periodSummary(key: PeriodKey, db: DB = getDb(), today?: string): PeriodSummary {
  const tz = timeZoneOf(db);
  const { from, to, label } = periodRange(key, today ?? todayIn(tz));
  const entries = ledger(db, tz);
  const range = { from, to };
  const f = summarize(entries, range);
  const inside = entries.filter((e) => e.day && e.day >= from && e.day <= to);
  const ids = [...new Set(inside.map((e) => e.mediaId))];
  const titleRows = ids.length
    ? (db.prepare(`SELECT m.id, m.type, m.title, m.poster_url, r.rating FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id IN (${ids.map(() => "?").join(",")})`).all(...ids) as { id: number; type: MediaType; title: string; poster_url: string | null; rating: number | null }[])
    : [];
  const rated = titleRows.filter((r) => r.rating != null);
  const best = [...rated]
    .sort((a, b) => b.rating! - a.rating! || a.title.localeCompare(b.title))
    .slice(0, 6)
    .map((r) => ({ id: r.id, type: r.type, title: r.title, href: mediaHref(r), rating: r.rating!, posterUrl: r.poster_url }));
  const epDays = new Map<string, number>();
  const epTitles = new Map<number, { n: number; e: (typeof inside)[number] }>();
  for (const e of inside)
    if (e.source === "episode") {
      epDays.set(e.day!, (epDays.get(e.day!) ?? 0) + 1);
      const t = epTitles.get(e.mediaId) ?? { n: 0, e };
      t.n++;
      epTitles.set(e.mediaId, t);
    }
  const busy = [...epDays].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0];
  const top = [...epTitles.values()].sort((a, b) => b.n - a.n || a.e.title.localeCompare(b.e.title))[0];
  return {
    label, range, movies: f.films, theater: f.cinema, episodes: f.episodes.tv + f.episodes.anime, rewatches: f.rewatches,
    minutes: f.time.recordedMin + f.time.estimatedMin, recordedMin: f.time.recordedMin, estimatedMin: f.time.estimatedMin, untimed: f.time.untimed,
    chapters: f.chapters, issues: f.issues, gamesFinished: f.gamesFinished, booksFinished: f.booksFinished, titles: f.titles,
    averageRating: rated.length ? Math.round((rated.reduce((a, r) => a + r.rating!, 0) / rated.length) * 100) / 100 : null,
    best, busiestDay: busy ? { date: busy[0], episodes: busy[1] } : null,
    topShow: top ? { id: top.e.mediaId, type: top.e.type, title: top.e.title, href: mediaHref({ id: top.e.mediaId, type: top.e.type, title: top.e.title }), episodes: top.n } : null,
    activeDays: f.activeDays, undated: f.undated,
  };
}
