import { getDb, type DB } from "../db";
import type { MediaType } from "../domain/types";
import { ledger, timeZoneOf, type LedgerEntry } from "../analytics/ledger";
import { byMonth, summarize, streaks } from "../analytics/facts";
import { todayIn, addDays } from "../analytics/time";

/**
 * Everything the Statistics page shows, from your library. Runtimes come from each
 * title (per episode for shows); when a title has none, a typical length is assumed
 * (movie 110 min, TV episode 40, anime episode 24).
 */

/** Estimated screen runtimes. Games, books, manga and comics are never estimated: only recorded time counts. */
export const DEFAULT_RUNTIME: Record<MediaType, number> = { movie: 110, tv: 40, anime: 24, game: 0, book: 0, manga: 0, comic: 0 };
const rt = (type: MediaType) => `COALESCE(NULLIF(m.runtime_min, 0), CASE m.type WHEN 'movie' THEN 110 WHEN 'tv' THEN 40 ELSE 24 END)`;

export interface MonthCount {
  month: string; // YYYY-MM
  movies: number;
  episodes: number;
  minutes: number;
  /** Minutes split by kind, for the stacked chart. */
  byType: Record<MediaType, number>;
}

export interface TheaterVisit {
  id: number;
  title: string;
  /** The watch date, or (marked approximate) when you rated/logged it. Null if neither is known. */
  date: string | null;
  approximate: boolean;
  posterUrl: string | null;
  rating: number | null;
  /** A rewatch logged at the cinema (the title's first watch may be elsewhere). */
  rewatch?: boolean;
}

export interface TimeLeft {
  id: number;
  type: MediaType;
  title: string;
  posterUrl: string | null;
  episodesLeft: number;
  minutesLeft: number;
  percent: number;
}

export interface Stats {
  counts: Record<MediaType, number>;
  moviesWatched: number;
  episodesWatched: Record<"tv" | "anime", number>;
  minutesWatched: Record<MediaType, number>;
  averageRating: number | null;
  ratingHistogram: { rating: number; count: number }[];
  months: MonthCount[];
  /** Lifetime time, split honestly. minutesWatched = recorded + estimated per kind. */
  time: { recordedMin: number; estimatedMin: number; untimed: number };
  /** Films and shows only: how the screen-time total splits into estimated and logged minutes. */
  screenSplit: { estimatedMin: number; recordedMin: number };
  rewatches: number;
  undated: number;
  people: { id: number; name: string; titles: number; minutes: number }[];
  genres: { name: string; count: number; average: number | null }[];
  theater: TheaterVisit[];
  timeLeft: TimeLeft[];
  topRated: { id: number; type: MediaType; title: string; rating: number; posterUrl: string | null }[];
}

function months(db: DB, entries: LedgerEntry[], tz: string, back = 24): MonthCount[] {
  const today = todayIn(tz);
  const [y, mo] = today.split("-").map(Number);
  const start = new Date(Date.UTC(y, mo - 1 - (back - 1), 1)).toISOString().slice(0, 10);
  return byMonth(entries, { from: start, to: today }).map((b) => ({
    month: b.month,
    movies: b.films,
    episodes: b.episodes,
    minutes: Math.round(b.recordedMin + b.estimatedMin),
    byType: Object.fromEntries(Object.entries(b.byType).map(([k, v]) => [k, Math.round(v)])) as Record<MediaType, number>,
  }));
}

export function getStats(db = getDb()): Stats {
  const counts: Record<MediaType, number> = { movie: 0, tv: 0, anime: 0, game: 0, book: 0, manga: 0, comic: 0 };
  for (const r of db.prepare(`SELECT type, COUNT(*) n FROM media GROUP BY type`).all() as { type: MediaType; n: number }[]) counts[r.type] = r.n;

  // Counts and time come from the shared ledger: rewatches included, each record once.
  const tz = timeZoneOf(db);
  const entries = ledger(db, tz);
  const life = summarize(entries, null);
  const mv = { n: life.films };
  const episodesWatched = { ...life.episodes };
  // Screen time for films and shows: runtime estimates plus logged watch sessions (a logged session
  // replaces the estimate for that title and day, so nothing is counted twice). The split is kept
  // so the interface can say how much of it is estimated.
  const screenSplit = (["movie", "tv", "anime"] as const).reduce((a, k) => ({ estimatedMin: a.estimatedMin + (life.time.byType[k]?.estimatedMin ?? 0), recordedMin: a.recordedMin + (life.time.byType[k]?.recordedMin ?? 0) }), { estimatedMin: 0, recordedMin: 0 });
  const minutesWatched = Object.fromEntries(Object.entries(life.time.byType).map(([k, v]) => [k, Math.round(v.recordedMin + v.estimatedMin)])) as Record<MediaType, number>;

  const ratings = db.prepare(`SELECT rating, COUNT(*) n FROM review WHERE rating IS NOT NULL GROUP BY rating ORDER BY rating`).all() as { rating: number; n: number }[];
  const ratedTotal = ratings.reduce((a, r) => a + r.n, 0);
  const averageRating = ratedTotal ? Math.round((ratings.reduce((a, r) => a + r.rating * r.n, 0) / ratedTotal) * 100) / 100 : null;
  const ratingHistogram = Array.from({ length: 10 }, (_, i) => (i + 1) / 2).map((rating) => ({ rating, count: ratings.find((r) => r.rating === rating)?.n ?? 0 }));

  // Who you watch with: titles, and time (movies plus the episodes you've watched of each show).
  const people = db
    .prepare(
      `SELECT p.id, p.name, COUNT(DISTINCT m.id) titles,
              COALESCE(SUM(CASE WHEN m.type = 'movie' THEN ${rt("movie")} ELSE (SELECT COUNT(*) FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE s.media_id = m.id AND a.state = 'watched') * ${rt("tv")} END), 0) minutes
       FROM person p JOIN media_person mp ON mp.person_id = p.id JOIN media m ON m.id = mp.media_id GROUP BY p.id ORDER BY minutes DESC, titles DESC`,
    )
    .all() as Stats["people"];
  // "Alone": everything you watched with nobody marked.
  const alone = db
    .prepare(
      `SELECT 0 AS id, 'Alone' AS name, COUNT(*) titles,
              COALESCE(SUM(CASE WHEN m.type = 'movie' THEN ${rt("movie")} ELSE (SELECT COUNT(*) FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id WHERE s.media_id = m.id AND a.state = 'watched') * ${rt("tv")} END), 0) minutes
       FROM media m LEFT JOIN review r ON r.media_id = m.id
       WHERE COALESCE(r.status, '') != 'plan' AND NOT EXISTS (SELECT 1 FROM media_person mp WHERE mp.media_id = m.id)
         AND (r.rating IS NOT NULL OR r.watched_on IS NOT NULL OR r.status IS NOT NULL OR EXISTS (SELECT 1 FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id AND a.state = 'watched'))`,
    )
    .get() as Stats["people"][number];
  if (people.length && alone.titles) people.push(alone);
  people.sort((a, b) => b.minutes - a.minutes);

  const genres = db
    .prepare(
      `SELECT j.value AS name, COUNT(*) count, ROUND(AVG(r.rating), 2) average FROM media m, json_each(m.genres) j LEFT JOIN review r ON r.media_id = m.id
       GROUP BY lower(j.value) ORDER BY count DESC LIMIT 12`,
    )
    .all() as Stats["genres"];

  const theater = db
    .prepare(
      `SELECT * FROM (SELECT m.id, m.title, COALESCE(r.watched_on, substr(r.last_watched_at, 1, 10)) AS date, r.watched_on IS NULL AS approximate,
              m.poster_url AS posterUrl, r.rating
       FROM media m JOIN review r ON r.media_id = m.id
       WHERE m.type = 'movie' AND r.watched_in = 'theater'
       UNION ALL
       SELECT m.id, m.title, w.watched_on AS date, 0 AS approximate, m.poster_url AS posterUrl, COALESCE(w.rating, r.rating) AS rating
       FROM watch_log w JOIN media m ON m.id = w.media_id LEFT JOIN review r ON r.media_id = m.id
       WHERE w.watched_in = 'theater')
       ORDER BY date IS NULL, date`,
    )
    .all()
    .map((v, i, all) => {
      const x = v as Omit<TheaterVisit, "approximate"> & { approximate: number };
      // a second (or later) cinema trip to the same film is a rewatch
      const rewatch = all.slice(0, i).some((p) => (p as TheaterVisit).id === x.id);
      return { ...x, approximate: Boolean(x.approximate), rewatch };
    }) as TheaterVisit[];

  return { counts, moviesWatched: mv.n, episodesWatched, minutesWatched, averageRating, ratingHistogram, months: months(db, entries, tz), time: { recordedMin: life.time.recordedMin, estimatedMin: life.time.estimatedMin, untimed: life.time.untimed }, screenSplit: { estimatedMin: Math.round(screenSplit.estimatedMin), recordedMin: Math.round(screenSplit.recordedMin) }, rewatches: life.rewatches, undated: life.undated, people, genres, theater, timeLeft: timeLeft(db), topRated: topRated(db) };
}

/** Time left on shows you've started (not dropped): aired episodes you haven't watched or skipped. */
export function timeLeft(db = getDb()): TimeLeft[] {
  return (
    db
      .prepare(
        `SELECT m.id, m.type, m.title, m.poster_url AS posterUrl,
                SUM(a.state = 'watched') AS watched,
                SUM(COALESCE(a.state, 'unwatched') = 'unwatched' AND NOT (m.type = 'anime' AND COALESCE(a.filler, 0) = 1) AND NOT COALESCE(
                  e.air_date = 'TBA'
                  OR (length(e.air_date) = 4 AND (CAST(e.air_date AS INTEGER) > CAST(strftime('%Y', 'now') AS INTEGER) OR (CAST(e.air_date AS INTEGER) = CAST(strftime('%Y', 'now') AS INTEGER) AND (e.title IS NULL OR trim(e.title) = '' OR lower(e.title) GLOB 'episode*[0-9]*'))))
                  OR (length(e.air_date) >= 10 AND substr(e.air_date, 1, 10) > date('now')), 0)) AS episodesLeft,
                ${rt("tv")} AS per
         FROM media m LEFT JOIN review r ON r.media_id = m.id JOIN segment s ON s.media_id = m.id JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
         WHERE m.type IN ('tv', 'anime') AND COALESCE(r.status, '') != 'dropped'
         GROUP BY m.id HAVING watched > 0 AND episodesLeft > 0`,
      )
      .all() as { id: number; type: MediaType; title: string; posterUrl: string | null; watched: number; episodesLeft: number; per: number }[]
  )
    .map((r) => ({ id: r.id, type: r.type, title: r.title, posterUrl: r.posterUrl, episodesLeft: r.episodesLeft, minutesLeft: r.episodesLeft * r.per, percent: Math.round((r.watched / (r.watched + r.episodesLeft)) * 100) }))
    .sort((a, b) => b.minutesLeft - a.minutesLeft);
}

function topRated(db: DB): Stats["topRated"] {
  return db
    .prepare(`SELECT m.id, m.type, m.title, r.rating, m.poster_url AS posterUrl FROM media m JOIN review r ON r.media_id = m.id WHERE r.rating IS NOT NULL ORDER BY r.rating DESC, r.last_watched_at DESC LIMIT 10`)
    .all() as Stats["topRated"];
}

/** "2 h 15 m", or "45 min" under an hour. */
export function formatMinutes(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h >= 48) return `${Math.round(min / 60).toLocaleString("en-GB")} h`;
  return m ? `${h} h ${m} m` : `${h} h`;
}

/* ---------------- deeper insights ---------------- */

export interface PerfectRun {
  mediaId: number;
  title: string;
  type: MediaType;
  length: number;
  from: string;
  to: string;
}

export interface Insights {
  /** YYYY-MM-DD → things watched that day (last 53 weeks). */
  /** Active local days (last 53 weeks): episodes, films (incl. rewatches) and everything else. */
  days: { date: string; episodes: number; movies: number; other: number }[];
  streak: { longest: number; longestEnd: string | null; current: number };
  perfectRuns: PerfectRun[];
  bestSeasons: { mediaId: number; title: string; season: string; average: number; rated: number }[];
  bingeDays: { date: string; title: string; mediaId: number; episodes: number }[];
  vsImdb: { compared: number; averageGap: number | null; higher: number; lower: number };
  hotTakes: { loved: HotTake[]; disliked: HotTake[] };
  weekdays: number[];
  decades: { decade: number; count: number }[];
  showStatus: { status: string; count: number }[];
  favorites: { mediaId: number; title: string; type: MediaType; code: string; episodeTitle: string | null; rating: number | null }[];
}

export interface HotTake {
  id: number;
  type: MediaType;
  title: string;
  mine: number; // out of 5
  imdb: number; // out of 10
  gap: number; // in IMDb points (mine × 2 − IMDb)
}

const code = (seasonNumber: number | null, label: string, n: number) => (seasonNumber != null ? `S${seasonNumber}E${n}` : `${label} E${n}`);
const IMDB = `COALESCE(m.imdb_rating, CASE WHEN m.third_party_rating_source = 'IMDb' THEN m.third_party_rating END)`;

export function getInsights(db = getDb(), today = new Date()): Insights {
  // Every active day (local days in your time zone), from the shared ledger: each record once.
  const tz = timeZoneOf(db);
  const entries = ledger(db, tz);
  const todayStr = todayIn(tz, today);
  const since = addDays(todayStr, -371);
  const byDay = new Map<string, { episodes: number; movies: number; other: number }>();
  for (const e of entries) {
    if (!e.day || e.day > todayStr) continue;
    const d = byDay.get(e.day) ?? { episodes: 0, movies: 0, other: 0 };
    if (e.source === "episode") d.episodes++;
    else if (e.type === "movie" && (e.source === "film" || e.source === "rewatch")) d.movies++;
    else d.other++;
    byDay.set(e.day, d);
  }
  const days = [...byDay].filter(([d]) => d >= since).map(([date, v]) => ({ date, episodes: v.episodes, movies: v.movies, other: v.other })).sort((a, b) => a.date.localeCompare(b.date));
  const { longest, longestEnd, current } = streaks(entries, todayStr);

  // Longest runs of back-to-back 5/5 episodes, in watch order (an unrated or lower one ends a run).
  const eps = db
    .prepare(
      `SELECT m.id, m.title, m.type, s.season_number, s.label, s.position, e.number, a.rating
       FROM media m JOIN segment s ON s.media_id = m.id JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
       WHERE m.type IN ('tv', 'anime') AND s.kind IN ('season', 'cour')
       ORDER BY m.id, s.position, s.id, e.number`,
    )
    .all() as { id: number; title: string; type: MediaType; season_number: number | null; label: string; position: number; number: number; rating: number | null }[];
  const runs: PerfectRun[] = [];
  let cur: PerfectRun | null = null;
  let curId = -1;
  const close = () => {
    if (cur && cur.length >= 2) runs.push(cur);
    cur = null;
  };
  for (const e of eps) {
    if (e.id !== curId) {
      close();
      curId = e.id;
    }
    if (e.rating === 5) {
      const c = code(e.season_number, e.label, e.number);
      if (cur) Object.assign(cur, { length: cur.length + 1, to: c });
      else cur = { mediaId: e.id, title: e.title, type: e.type, length: 1, from: c, to: c };
    } else close();
  }
  close();
  runs.sort((a, b) => b.length - a.length);

  const bestSeasons = (db
    .prepare(
      `SELECT m.id AS mediaId, m.title, s.season_number, s.label, ROUND(AVG(a.rating), 2) AS average, COUNT(a.rating) AS rated
       FROM media m JOIN segment s ON s.media_id = m.id JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id
       WHERE m.type IN ('tv', 'anime') AND a.rating IS NOT NULL GROUP BY s.id HAVING rated >= 4 ORDER BY average DESC, rated DESC LIMIT 8`,
    )
    .all() as { mediaId: number; title: string; season_number: number | null; label: string; average: number; rated: number }[]).map((r) => ({
    mediaId: r.mediaId,
    title: r.title,
    season: r.season_number != null ? `Season ${r.season_number}` : r.label,
    average: r.average,
    rated: r.rated,
  }));

  const binge = new Map<string, Insights["bingeDays"][number]>();
  for (const e of entries)
    if (e.source === "episode" && e.day) {
      const k = `${e.day}|${e.mediaId}`;
      const b = binge.get(k) ?? { date: e.day, title: e.title, mediaId: e.mediaId, episodes: 0 };
      b.episodes++;
      binge.set(k, b);
    }
  const bingeDays = [...binge.values()].sort((a, b) => b.episodes - a.episodes || b.date.localeCompare(a.date)).slice(0, 6);

  // You vs IMDb (IMDb is out of 10; yours out of 5, so yours × 2).
  const pairs = db
    .prepare(`SELECT m.id, m.type, m.title, r.rating AS mine, ${IMDB} AS imdb FROM media m JOIN review r ON r.media_id = m.id WHERE r.rating IS NOT NULL AND ${IMDB} IS NOT NULL`)
    .all() as { id: number; type: MediaType; title: string; mine: number; imdb: number }[];
  const takes = pairs.map((p) => ({ ...p, gap: Math.round((p.mine * 2 - p.imdb) * 10) / 10 }));
  const vsImdb = {
    compared: takes.length,
    averageGap: takes.length ? Math.round((takes.reduce((a, t) => a + t.gap, 0) / takes.length) * 100) / 100 : null,
    higher: takes.filter((t) => t.gap > 0.5).length,
    lower: takes.filter((t) => t.gap < -0.5).length,
  };
  const hotTakes = {
    loved: [...takes].filter((t) => t.gap >= 1.5).sort((a, b) => b.gap - a.gap).slice(0, 6),
    disliked: [...takes].filter((t) => t.gap <= -1.5).sort((a, b) => a.gap - b.gap).slice(0, 6),
  };

  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  for (const [d, v] of byDay) weekdays[(new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7] += v.episodes + v.movies + v.other; // Monday first

  const decades = db
    .prepare(
      `SELECT (m.year / 10) * 10 AS decade, COUNT(*) AS count FROM media m LEFT JOIN review r ON r.media_id = m.id
       WHERE m.year IS NOT NULL AND COALESCE(r.status, '') != 'plan' GROUP BY decade ORDER BY decade`,
    )
    .all() as Insights["decades"];

  const showStatus = db
    .prepare(`SELECT COALESCE(r.status, 'none') AS status, COUNT(*) AS count FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type IN ('tv', 'anime') GROUP BY status ORDER BY count DESC`)
    .all() as Insights["showStatus"];

  const favorites = (db
    .prepare(
      `SELECT m.id AS mediaId, m.title, m.type, s.season_number, s.label, e.number, e.title AS episodeTitle, a.rating
       FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
       WHERE a.favorite = 1 ORDER BY m.title COLLATE NOCASE, s.position, e.number`,
    )
    .all() as { mediaId: number; title: string; type: MediaType; season_number: number | null; label: string; number: number; episodeTitle: string | null; rating: number | null }[]).map((f) => ({
    mediaId: f.mediaId,
    title: f.title,
    type: f.type,
    code: code(f.season_number, f.label, f.number),
    episodeTitle: f.episodeTitle,
    rating: f.rating,
  }));

  return { days, streak: { longest, longestEnd, current }, perfectRuns: runs.slice(0, 10), bestSeasons, bingeDays, vsImdb, hotTakes, weekdays, decades, showStatus, favorites };
}
