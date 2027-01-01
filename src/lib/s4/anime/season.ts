import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";

/**
 * Seasonal browse over the cached AniList catalogue (filled by the background crawler) matched
 * against your library. Offline-first: no network call is made here; results are labelled as
 * catalogue data ("cached"), and the fetch date is shown so stale data is visible.
 */
export const SEASONS = ["WINTER", "SPRING", "SUMMER", "FALL"] as const;
export type Season = (typeof SEASONS)[number];
export const SEASON_LABEL: Record<Season, string> = { WINTER: "Winter", SPRING: "Spring", SUMMER: "Summer", FALL: "Fall" };
export type DurationBand = "short" | "standard" | "long";

export interface SeasonQuery {
  year?: number;
  season?: Season;
  studio?: string;
  genre?: string;
  format?: string;
  duration?: DurationBand;
  status?: string;
  mine?: "only" | "hide";
  sort?: "popular" | "score" | "title";
  page?: number;
}
export interface SeasonCard {
  anilistId: number;
  title: string;
  format: string | null;
  status: string | null;
  season: string | null;
  year: number | null;
  episodes: number | null;
  duration: number | null;
  score: number | null;
  genres: string[];
  studios: string[];
  cover: string | null;
  /** In your library: link and your status. */
  mine: { id: number; href: string; status: string | null; rating: number | null } | null;
  /** When the date is not confirmed by the catalogue (not yet aired). */
  dateNote: string | null;
}
export interface SeasonResult {
  cards: SeasonCard[];
  total: number;
  page: number;
  pageSize: number;
  options: { years: number[]; studios: string[]; genres: string[]; formats: string[]; statuses: string[] };
  fetchedAt: string | null;
  empty: boolean;
}

const j = (s: unknown): string[] => {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

export function currentSeason(d = new Date()): { year: number; season: Season } {
  const m = d.getUTCMonth();
  return { year: d.getUTCFullYear(), season: SEASONS[Math.floor(m / 3)] };
}

export function seasonBrowse(q: SeasonQuery, db: DB = getDb()): SeasonResult {
  const pageSize = 48;
  const where: string[] = ["c.adult = 0"];
  const args: unknown[] = [];
  if (q.year) (where.push("c.year = ?"), args.push(q.year));
  if (q.season) (where.push("c.season = ?"), args.push(q.season));
  if (q.format) (where.push("c.format = ?"), args.push(q.format));
  if (q.status) (where.push("c.status = ?"), args.push(q.status));
  if (q.studio) (where.push("EXISTS (SELECT 1 FROM json_each(c.studios) WHERE value = ?)"), args.push(q.studio));
  if (q.genre) (where.push("EXISTS (SELECT 1 FROM json_each(c.genres) WHERE value = ?)"), args.push(q.genre));
  if (q.duration === "short") where.push("c.duration IS NOT NULL AND c.duration <= 15");
  else if (q.duration === "standard") where.push("c.duration > 15 AND c.duration < 40");
  else if (q.duration === "long") where.push("c.duration >= 40");
  const join = `LEFT JOIN media m ON m.type = 'anime' AND (m.anilist_id = c.anilist_id OR (m.anilist_id IS NULL AND lower(m.title) = lower(c.title))) LEFT JOIN review r ON r.media_id = m.id`;
  if (q.mine === "only") where.push("m.id IS NOT NULL");
  else if (q.mine === "hide") where.push("m.id IS NULL");
  const w = `WHERE ${where.join(" AND ")}`;
  const total = Number((db.prepare(`SELECT COUNT(DISTINCT c.anilist_id) n FROM anime_catalog c ${join} ${w}`).get(...args) as { n: number }).n);
  const page = Math.max(1, Math.min(Math.max(1, Math.ceil(total / pageSize)), q.page ?? 1));
  const order = q.sort === "score" ? "c.score IS NULL, c.score DESC" : q.sort === "title" ? "c.title COLLATE NOCASE" : "c.popularity IS NULL, c.popularity DESC";
  const rows = db
    .prepare(`SELECT c.*, MIN(m.id) AS mid, m.title AS mtitle, r.status AS mstatus, r.rating AS mrating FROM anime_catalog c ${join} ${w} GROUP BY c.anilist_id ORDER BY ${order}, c.anilist_id LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize) as Record<string, unknown>[];
  const cards = rows.map((r): SeasonCard => ({
    anilistId: Number(r.anilist_id), title: String(r.title), format: (r.format as string) ?? null, status: (r.status as string) ?? null, season: (r.season as string) ?? null, year: (r.year as number) ?? null,
    episodes: (r.episodes as number) ?? null, duration: (r.duration as number) ?? null, score: (r.score as number) ?? null, genres: j(r.genres).slice(0, 4), studios: j(r.studios).slice(0, 3), cover: (r.cover as string) ?? null,
    mine: r.mid ? { id: Number(r.mid), href: mediaHref({ id: Number(r.mid), type: "anime" as MediaType, title: String(r.mtitle) }), status: (r.mstatus as string) ?? null, rating: (r.mrating as number) ?? null } : null,
    dateNote: r.status === "NOT_YET_RELEASED" ? (r.season ? "Season announced — date unconfirmed" : "Date unconfirmed") : null,
  }));
  const distinct = (sql: string) => (db.prepare(sql).all() as { v: string | number }[]).map((x) => x.v).filter((x) => x != null && x !== "");
  const options = {
    years: distinct(`SELECT DISTINCT year AS v FROM anime_catalog WHERE year IS NOT NULL ORDER BY year DESC`) as number[],
    studios: distinct(`SELECT value AS v, COUNT(*) n FROM anime_catalog, json_each(anime_catalog.studios) GROUP BY value ORDER BY n DESC LIMIT 60`).map(String).sort((a, b) => a.localeCompare(b)),
    genres: distinct(`SELECT DISTINCT value AS v FROM anime_catalog, json_each(anime_catalog.genres) ORDER BY value`).map(String),
    formats: distinct(`SELECT DISTINCT format AS v FROM anime_catalog WHERE format IS NOT NULL ORDER BY format`).map(String),
    statuses: distinct(`SELECT DISTINCT status AS v FROM anime_catalog WHERE status IS NOT NULL ORDER BY status`).map(String),
  };
  const fetchedAt = (db.prepare(`SELECT MAX(fetched_at) AS f FROM anime_catalog`).get() as { f: string | null }).f;
  return { cards, total, page, pageSize, options, fetchedAt, empty: !fetchedAt };
}
