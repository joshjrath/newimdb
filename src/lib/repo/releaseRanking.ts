import { getDb, type DB } from "../db";
import { RepoError } from "../errors";
import { audit } from "./audit";
import { RANKABLE_SQL } from "./rankings";

/**
 * Release-year rankings: the movies that came out in a year (by release date, not when you
 * watched them), ranked by your rating. Movies tied on a rating keep the order you give them;
 * a month is that same order, filtered to the month it released.
 */

export interface ReleaseItem {
  id: number;
  type: "movie";
  title: string;
  year: number | null;
  posterUrl: string | null;
  rating: number | null;
  imdb: number | null;
  releaseDate: string | null;
  /** 1–12, or null when only the year is known. */
  month: number | null;
  /** Where you watched it, as you marked it (a rewatch counts if the first watch isn't marked). */
  watchedIn: "theater" | "streaming" | null;
}

export interface ReleaseRanking {
  year: number;
  /** Rated, best first; ties in your order. */
  ranked: ReleaseItem[];
  /** Seen but not rated yet: not ranked until you rate them. */
  unrated: ReleaseItem[];
  /** Years with movies you've seen, newest first. */
  years: { year: number; count: number }[];
}

/** The year a movie came out: its release date's year, else the year on its entry. */
const RELEASE_YEAR = `CAST(COALESCE(CASE WHEN m.release_date GLOB '[0-9][0-9][0-9][0-9]*' THEN substr(m.release_date, 1, 4) END, m.year) AS INTEGER)`;

export function releaseYears(db = getDb()): { year: number; count: number }[] {
  return db
    .prepare(
      `SELECT ${RELEASE_YEAR} AS year, COUNT(*) AS count FROM media m LEFT JOIN review r ON r.media_id = m.id
       WHERE m.type = 'movie' AND ${RANKABLE_SQL} AND ${RELEASE_YEAR} IS NOT NULL GROUP BY 1 ORDER BY 1 DESC`,
    )
    .all() as { year: number; count: number }[];
}

export function getReleaseRanking(year: number, db = getDb()): ReleaseRanking {
  const rows = db
    .prepare(
      `SELECT m.id, m.type, m.title, m.year, m.poster_url AS posterUrl, r.rating, m.release_date AS releaseDate,
              COALESCE(m.imdb_rating, CASE WHEN m.third_party_rating_source = 'IMDb' THEN m.third_party_rating END) AS imdb,
              rr.position,
              COALESCE(r.watched_in, (SELECT w.watched_in FROM watch_log w WHERE w.media_id = m.id AND w.watched_in IS NOT NULL ORDER BY w.watched_on LIMIT 1)) AS watchedIn
       FROM media m LEFT JOIN review r ON r.media_id = m.id LEFT JOIN release_rank rr ON rr.media_id = m.id AND rr.year = ?
       WHERE m.type = 'movie' AND ${RANKABLE_SQL} AND ${RELEASE_YEAR} = ?
       ORDER BY r.rating IS NULL, r.rating DESC, rr.position IS NULL, rr.position, m.release_date, m.title COLLATE NOCASE`,
    )
    .all(year, year) as (Omit<ReleaseItem, "month"> & { position: number | null })[];
  const items = rows.map(({ position: _p, ...r }) => ({
    ...r,
    releaseDate: r.releaseDate && /^\d{4}-\d{2}/.test(r.releaseDate) ? r.releaseDate.slice(0, 10) : null,
    month: r.releaseDate && /^\d{4}-\d{2}/.test(r.releaseDate) && r.releaseDate.startsWith(String(year)) ? Number(r.releaseDate.slice(5, 7)) : null,
  }));
  return { year, ranked: items.filter((i) => i.rating != null), unrated: items.filter((i) => i.rating == null), years: releaseYears(db) };
}

/**
 * Your order for the year (the whole ranked list, best first). Only the order among movies with
 * the same rating matters: ratings still decide everything else, so re-rating a movie moves it.
 */
export function setReleaseOrder(year: number, mediaIds: number[], db = getDb()) {
  if (!Number.isInteger(year) || year < 1870 || year > 2200) throw new RepoError("invalid", "That isn't a year.");
  const ids = [...new Set(mediaIds)];
  db.transaction(() => {
    db.prepare(`DELETE FROM release_rank WHERE year = ?`).run(year);
    const ins = db.prepare(`INSERT INTO release_rank (year, media_id, position) SELECT ?, id, ? FROM media WHERE id = ? AND type = 'movie'`);
    ids.forEach((id, i) => ins.run(year, i + 1, id));
    audit(db, "set_release_order", "rankings", String(year), { count: ids.length });
  })();
}

/* backups */
export type ReleaseOrderBackup = { year: number; uids: string[] }[];

export function exportReleaseOrder(db = getDb()): ReleaseOrderBackup {
  const rows = db.prepare(`SELECT rr.year, m.uid FROM release_rank rr JOIN media m ON m.id = rr.media_id ORDER BY rr.year, rr.position`).all() as { year: number; uid: string }[];
  const by = new Map<number, string[]>();
  for (const r of rows) by.set(r.year, [...(by.get(r.year) ?? []), r.uid]);
  return [...by].map(([year, uids]) => ({ year, uids }));
}

export function restoreReleaseOrder(b: ReleaseOrderBackup, db: DB = getDb()) {
  const idOf = db.prepare(`SELECT id FROM media WHERE uid = ?`);
  for (const y of b) setReleaseOrder(y.year, y.uids.map((u) => (idOf.get(u) as { id: number } | undefined)?.id).filter((x): x is number => x != null), db);
}
