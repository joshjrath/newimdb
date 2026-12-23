import { getDb, nowIso } from "../db";
import { RepoError } from "../errors";
import { mediaHref } from "../domain/links";
import { peopleForMany } from "./people";
import { audit } from "./audit";
import {
  hypeScore,
  addDays,
  daysBetween,
  isoDay,
  type Anticipated,
  type AnticipationState,
  type AnticipationStats,
  type PlannedIn,
  type ReleaseMine,
  type ReleaseMovie,
  type ReleaseTimeline,
} from "../domain/releases";
import { imdbRatings } from "../imdb/datasets";
import { tmdbConfigured, tmdbDiscoverReleases, tmdbMovieGenres, tmdbReleaseDates, type RegionalDates, type TmdbRelease } from "../providers/tmdb";

/* ---------------------------------------------------------------- cache */

const HOUR = 3_600_000;

export function cacheGet<T>(key: string, maxAgeMs: number, db = getDb()): T | null {
  const r = db.prepare(`SELECT fetched_at, body FROM release_cache WHERE key = ?`).get(key) as { fetched_at: string; body: string } | undefined;
  if (!r || Date.now() - Date.parse(r.fetched_at) > maxAgeMs) return null;
  try {
    return JSON.parse(r.body) as T;
  } catch {
    return null;
  }
}

export function cacheSet(key: string, value: unknown, db = getDb()) {
  db.prepare(`INSERT INTO release_cache (key, fetched_at, body) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, body = excluded.body`).run(key, nowIso(), JSON.stringify(value));
}

/** Drop cache rows older than a week. */
export function pruneReleaseCache(db = getDb()) {
  db.prepare(`DELETE FROM release_cache WHERE fetched_at < ?`).run(new Date(Date.now() - 7 * 24 * HOUR).toISOString());
}

/* ---------------------------------------------------------------- fetching */

export interface ReleaseSource {
  discover: typeof tmdbDiscoverReleases;
  dates: (id: number, region: string) => Promise<RegionalDates>;
  genres: () => Promise<Record<number, string>>;
  /** IMDb rating and votes by IMDb id (IMDb's public ratings file). */
  imdb?: (ids: Set<string>) => Promise<Map<string, { rating: number; votes: number }>>;
}
const TMDB: ReleaseSource = { discover: tmdbDiscoverReleases, dates: tmdbReleaseDates, genres: tmdbMovieGenres, imdb: (ids) => imdbRatings(ids) };

/** How many pages (20 a page) of cinema and digital releases to read for a range. */
function pagesFor(days: number): { cinema: number; digital: number } {
  if (days <= 7) return { cinema: 2, digital: 1 };
  if (days <= 31) return { cinema: 4, digital: 2 };
  if (days <= 92) return { cinema: 8, digital: 3 };
  if (days <= 183) return { cinema: 12, digital: 4 };
  return { cinema: 18, digital: 5 };
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

/** The raw release list for a region and window (cached for 6 hours; per-movie dates for 3 days). */
export async function fetchReleases(region: string, from: string, to: string, src: ReleaseSource = TMDB, db = getDb()): Promise<ReleaseMovie[]> {
  const key = `timeline2:${region}:${from}:${to}`;
  const hit = cacheGet<ReleaseMovie[]>(key, 6 * HOUR, db);
  if (hit) return hit;

  const days = daysBetween(from, to);
  const pages = pagesFor(days);
  const found = new Map<number, TmdbRelease>();
  const read = async (types: string, max: number) => {
    for (let page = 1; page <= max; page++) {
      const r = await src.discover({ region, from, to, types, page });
      for (const m of r.results) if (!found.has(m.id)) found.set(m.id, m);
      if (page >= r.totalPages) break;
    }
  };
  await read("2|3", pages.cinema);
  await read("4", pages.digital);

  let genres = cacheGet<Record<number, string>>("genres:movie", 7 * 24 * HOUR, db);
  if (!genres) {
    genres = await src.genres().catch(() => ({}) as Record<number, string>);
    if (Object.keys(genres).length) cacheSet("genres:movie", genres, db);
  }

  // Regional dates for the most popular ones (the rest fall back to TMDB's primary date).
  const list = [...found.values()].sort((a, b) => b.popularity - a.popularity);
  const enrich = list.slice(0, 320);
  const dated = await pool(enrich, 8, async (m) => {
    const k = `rd2:${region}:${m.id}`;
    const c = cacheGet<RegionalDates>(k, 72 * HOUR, db);
    if (c) return c;
    try {
      const d = await src.dates(m.id, region);
      cacheSet(k, d, db);
      return d;
    } catch {
      return null;
    }
  });
  const dateOf = new Map(enrich.map((m, i) => [m.id, dated[i]]));

  // IMDb votes, for films that already have some (festival and early screenings).
  const imdbIds = new Set(dated.map((d) => d?.imdbId).filter((x): x is string => Boolean(x)));
  let imdb = new Map<string, { rating: number; votes: number }>();
  if (src.imdb && imdbIds.size) {
    try {
      imdb = await src.imdb(imdbIds);
    } catch {
      /* hype falls back to TMDB alone */
    }
  }

  const movies: ReleaseMovie[] = [];
  for (const m of list) {
    const d = dateOf.get(m.id) ?? null;
    const theater = d ? d.theater : m.primaryDate;
    const digital = d?.digital ?? null;
    const inRange = (x: string | null) => Boolean(x && x >= from && x <= to);
    if (!inRange(theater) && !inRange(digital)) continue;
    movies.push({
      tmdbId: m.id,
      title: m.title,
      originalTitle: m.originalTitle,
      posterUrl: m.posterUrl,
      backdropUrl: m.backdropUrl,
      overview: m.overview,
      genres: m.genreIds.map((g) => genres![g]).filter(Boolean),
      language: m.language,
      popularity: m.popularity,
      voteAverage: m.voteAverage,
      theater,
      limited: d?.limited ?? false,
      digital,
      physical: d?.physical ?? null,
      certification: d?.certification ?? null,
      ...hypeOf(m.popularity, d, imdb),
    });
  }
  cacheSet(key, movies, db);
  pruneReleaseCache(db);
  return movies;
}

function hypeOf(listPopularity: number, d: RegionalDates | null, imdb: Map<string, { rating: number; votes: number }>) {
  const i = d?.imdbId ? imdb.get(d.imdbId) : undefined;
  const tmdbVotes = d?.tmdbVotes ?? 0;
  return {
    hype: hypeScore(d?.popularity ?? listPopularity, Math.max(tmdbVotes, i?.votes ?? 0)),
    imdbId: d?.imdbId ?? null,
    imdbVotes: i?.votes ?? null,
    imdbRating: i?.rating ?? null,
    tmdbVotes,
  };
}

/* ---------------------------------------------------------------- your side */

const WATCHED_SQL = `(r.watched_on IS NOT NULL OR r.status = 'completed' OR r.rating IS NOT NULL OR EXISTS (SELECT 1 FROM watch_log w WHERE w.media_id = m.id))`;

/** What you already have for these TMDB ids. */
export function mineFor(tmdbIds: number[], db = getDb()): Record<number, ReleaseMine> {
  const out: Record<number, ReleaseMine> = {};
  if (!tmdbIds.length) return out;
  const rows = db
    .prepare(
      `SELECT m.id, m.title, m.type, m.tmdb_id, r.status, ${WATCHED_SQL} AS watched, a.media_id IS NOT NULL AS wanted, a.planned_in, COALESCE(a.priority, 0) AS priority
       FROM media m LEFT JOIN review r ON r.media_id = m.id LEFT JOIN anticipation a ON a.media_id = m.id
       WHERE m.type = 'movie' AND m.tmdb_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(tmdbIds)) as { id: number; title: string; type: "movie"; tmdb_id: number; status: string | null; watched: number; wanted: number; planned_in: PlannedIn | null; priority: number }[];
  const people = peopleForMany(db, rows.map((r) => r.id));
  for (const r of rows)
    out[r.tmdb_id] = {
      mediaId: r.id,
      href: mediaHref(r),
      wanted: Boolean(r.wanted),
      watched: Boolean(r.watched),
      status: r.status,
      plannedIn: r.planned_in,
      priority: r.priority,
      people: people.get(r.id) ?? [],
    };
  return out;
}

/** The release calendar for the next `days` days, with your wanted movies merged in. */
export async function getTimeline(region: string, days: number, opts: { today?: string; src?: ReleaseSource } = {}, db = getDb()): Promise<ReleaseTimeline> {
  const from = opts.today ?? isoDay(new Date());
  const to = addDays(from, days - 1);
  let movies: ReleaseMovie[] = [];
  let error: string | undefined;
  if (!opts.src && !tmdbConfigured()) {
    const cached = cacheGet<ReleaseMovie[]>(`timeline2:${region}:${from}:${to}`, 6 * HOUR, db);
    if (cached) movies = cached;
    else error = "Add a TMDB key (TMDB_READ_TOKEN or TMDB_API_KEY) to see upcoming releases.";
  } else {
    try {
      movies = await fetchReleases(region, from, to, opts.src ?? TMDB, db);
    } catch (e) {
      error = `Couldn't load releases from TMDB (${(e as Error).message}).`;
    }
  }

  // Keep your wanted movies' dates in step with TMDB (release dates move).
  const byId = new Map(movies.map((m) => [m.tmdbId, m]));
  const upd = db.prepare(`UPDATE anticipation SET release_date = COALESCE(?, release_date), digital_date = COALESCE(?, digital_date) WHERE media_id = (SELECT id FROM media WHERE type = 'movie' AND tmdb_id = ?)`);
  for (const m of movies) upd.run(m.theater, m.digital, m.tmdbId);

  // Wanted movies that TMDB's list missed still show up on your calendar.
  const extra = db
    .prepare(
      `SELECT m.tmdb_id, m.title, m.poster_url, m.backdrop_url, m.overview, a.release_date, a.digital_date
       FROM anticipation a JOIN media m ON m.id = a.media_id
       WHERE m.tmdb_id IS NOT NULL AND a.skipped_at IS NULL
         AND ((a.release_date BETWEEN ? AND ?) OR (a.digital_date BETWEEN ? AND ?))`,
    )
    .all(from, to, from, to) as { tmdb_id: number; title: string; poster_url: string | null; backdrop_url: string | null; overview: string | null; release_date: string | null; digital_date: string | null }[];
  for (const x of extra)
    if (!byId.has(x.tmdb_id))
      movies.push({
        tmdbId: x.tmdb_id,
        title: x.title,
        originalTitle: null,
        posterUrl: x.poster_url,
        backdropUrl: x.backdrop_url,
        overview: x.overview,
        genres: [],
        language: null,
        popularity: 0,
        voteAverage: 0,
        theater: x.release_date,
        limited: false,
        digital: x.digital_date,
        physical: null,
        certification: null,
        hype: 0,
        imdbId: null,
        imdbVotes: null,
        imdbRating: null,
        tmdbVotes: 0,
      });

  const fetched = db.prepare(`SELECT fetched_at FROM release_cache WHERE key = ?`).get(`timeline2:${region}:${from}:${to}`) as { fetched_at: string } | undefined;
  return { region, from, to, fetchedAt: fetched?.fetched_at ?? nowIso(), movies, mine: mineFor(movies.map((m) => m.tmdbId), db), ...(error ? { error } : {}) };
}

export interface WantInput {
  plannedIn?: PlannedIn | null;
  priority?: number;
  note?: string;
  releaseDate?: string | null;
  digitalDate?: string | null;
  people?: number[];
}

/** Put a movie (already in your library) on your want-to-watch list, or update it. */
export function setAnticipation(mediaId: number, input: WantInput, db = getDb()) {
  const m = db.prepare(`SELECT id, type, release_date FROM media WHERE id = ?`).get(mediaId) as { id: number; type: string; release_date: string | null } | undefined;
  if (!m) throw new RepoError("not_found", "That movie isn't in your library any more.");
  if (m.type !== "movie") throw new RepoError("invalid", "Only movies go on the release calendar.");
  db.transaction(() => {
    const had = db.prepare(`SELECT 1 FROM anticipation WHERE media_id = ?`).get(mediaId);
    if (!had)
      db.prepare(`INSERT INTO anticipation (media_id, added_at, release_date, digital_date, planned_in, priority, note) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        mediaId,
        nowIso(),
        input.releaseDate ?? m.release_date,
        input.digitalDate ?? null,
        input.plannedIn ?? null,
        input.priority ?? 0,
        input.note ?? "",
      );
    else {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (input.plannedIn !== undefined) (sets.push("planned_in = ?"), vals.push(input.plannedIn));
      if (input.priority !== undefined) (sets.push("priority = ?"), vals.push(input.priority));
      if (input.note !== undefined) (sets.push("note = ?"), vals.push(input.note));
      if (input.releaseDate) (sets.push("release_date = ?"), vals.push(input.releaseDate));
      if (input.digitalDate) (sets.push("digital_date = ?"), vals.push(input.digitalDate));
      sets.push("skipped_at = NULL");
      db.prepare(`UPDATE anticipation SET ${sets.join(", ")} WHERE media_id = ?`).run(...vals, mediaId);
    }
    if (input.people) {
      const ids = [...new Set(input.people)];
      db.prepare(`DELETE FROM media_person WHERE media_id = ?`).run(mediaId);
      const ok = db.prepare(`SELECT 1 FROM person WHERE id = ?`);
      for (const pid of ids) if (ok.get(pid)) db.prepare(`INSERT INTO media_person (media_id, person_id) VALUES (?, ?)`).run(mediaId, pid);
    }
    audit(db, had ? "update" : "create", "anticipation", mediaId, { plannedIn: input.plannedIn, people: input.people });
  })();
}

/** Gave up on it: stays in your history as a miss you chose. */
export function skipAnticipation(mediaId: number, skipped: boolean, db = getDb()) {
  const r = db.prepare(`UPDATE anticipation SET skipped_at = ? WHERE media_id = ?`).run(skipped ? nowIso() : null, mediaId);
  if (!r.changes) throw new RepoError("not_found", "That movie isn't on your watchlist.");
}

export function removeAnticipation(mediaId: number, db = getDb()) {
  db.prepare(`DELETE FROM anticipation WHERE media_id = ?`).run(mediaId);
  audit(db, "delete", "anticipation", mediaId, {});
}

type Row = {
  media_id: number;
  title: string;
  poster_url: string | null;
  tmdb_id: number | null;
  release_date: string | null;
  digital_date: string | null;
  planned_in: PlannedIn | null;
  priority: number;
  note: string;
  added_at: string;
  skipped_at: string | null;
  watched: number;
  watched_on: string | null;
  watched_in: PlannedIn | null;
  rating: number | null;
};

/** Every movie you've wanted, with where it stands. */
export function listAnticipated(today = isoDay(new Date()), db = getDb()): Anticipated[] {
  const rows = db
    .prepare(
      `SELECT a.media_id, m.title, m.poster_url, m.tmdb_id, COALESCE(a.release_date, m.release_date) AS release_date, a.digital_date, a.planned_in, a.priority, a.note, a.added_at, a.skipped_at,
              ${WATCHED_SQL} AS watched, COALESCE(r.watched_on, (SELECT MIN(w.watched_on) FROM watch_log w WHERE w.media_id = m.id)) AS watched_on, r.watched_in, r.rating
       FROM anticipation a JOIN media m ON m.id = a.media_id LEFT JOIN review r ON r.media_id = m.id`,
    )
    .all() as Row[];
  const people = peopleForMany(db, rows.map((r) => r.media_id));
  return rows
    .map((r): Anticipated => {
      const state: AnticipationState = r.watched ? "watched" : r.skipped_at ? "skipped" : r.release_date && r.release_date <= today ? "out" : "upcoming";
      const daysAfter = r.watched_on && r.release_date ? Math.max(0, daysBetween(r.release_date, r.watched_on)) : null;
      return {
        mediaId: r.media_id,
        href: mediaHref({ id: r.media_id, type: "movie", title: r.title }),
        title: r.title,
        posterUrl: r.poster_url,
        tmdbId: r.tmdb_id,
        releaseDate: r.release_date,
        digitalDate: r.digital_date,
        plannedIn: r.planned_in,
        priority: r.priority,
        note: r.note,
        addedAt: r.added_at,
        people: people.get(r.media_id) ?? [],
        state,
        watchedOn: r.watched_on,
        watchedIn: r.watched_in,
        rating: r.rating,
        daysAfter,
      };
    })
    .sort((a, b) => (a.releaseDate ?? "9999").localeCompare(b.releaseDate ?? "9999") || a.title.localeCompare(b.title));
}

/** How your want-to-watch list turned out. */
export function anticipationStats(today = isoDay(new Date()), db = getDb()): AnticipationStats {
  const all = listAnticipated(today, db);
  const n = (s: AnticipationState) => all.filter((a) => a.state === s).length;
  const watched = all.filter((a) => a.state === "watched");
  const released = all.filter((a) => a.state !== "upcoming").length;
  const theaterPlanned = all.filter((a) => a.plannedIn === "theater" && a.state !== "upcoming");
  const after = watched.map((a) => a.daysAfter).filter((d): d is number => d != null);
  const people = new Map<number, { id: number; name: string; wanted: number; watched: number }>();
  for (const a of all)
    for (const p of a.people) {
      const e = people.get(p.id) ?? { ...p, wanted: 0, watched: 0 };
      e.wanted++;
      if (a.state === "watched") e.watched++;
      people.set(p.id, e);
    }
  return {
    total: all.length,
    upcoming: n("upcoming"),
    out: n("out"),
    watched: watched.length,
    skipped: n("skipped"),
    hitRate: released ? Math.round((watched.length / released) * 100) : null,
    theaterPlanned: theaterPlanned.length,
    theaterKept: theaterPlanned.filter((a) => a.state === "watched" && a.watchedIn === "theater").length,
    averageDaysAfter: after.length ? Math.round(after.reduce((x, y) => x + y, 0) / after.length) : null,
    openingWeekend: after.filter((d) => d <= 3).length,
    byPerson: [...people.values()].sort((a, b) => b.wanted - a.wanted),
    nextUp: all.filter((a) => a.state === "upcoming").slice(0, 8),
  };
}

export function exportAnticipation(db = getDb()) {
  return db
    .prepare(`SELECT m.uid, a.added_at AS addedAt, a.release_date AS releaseDate, a.digital_date AS digitalDate, a.planned_in AS plannedIn, a.priority, a.note, a.skipped_at AS skippedAt FROM anticipation a JOIN media m ON m.id = a.media_id ORDER BY a.added_at`)
    .all() as { uid: string; addedAt: string; releaseDate: string | null; digitalDate: string | null; plannedIn: PlannedIn | null; priority: number; note: string; skippedAt: string | null }[];
}

export function restoreAnticipation(rows: ReturnType<typeof exportAnticipation>, db = getDb()) {
  const idOf = db.prepare(`SELECT id FROM media WHERE uid = ?`);
  const ins = db.prepare(`INSERT OR REPLACE INTO anticipation (media_id, added_at, release_date, digital_date, planned_in, priority, note, skipped_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of rows) {
    const m = idOf.get(r.uid) as { id: number } | undefined;
    if (m) ins.run(m.id, r.addedAt, r.releaseDate, r.digitalDate, r.plannedIn, r.priority, r.note, r.skippedAt);
  }
}

