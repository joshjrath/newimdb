import { getDb, type DB } from "../db";
import { mediaHref } from "../domain/links";
import { segmentCode } from "../domain/progress";
import type { MediaType } from "../domain/types";
import { listShowSections, listWatching } from "./media";
import { listAnticipated } from "./calendar";
import { listRecommendations } from "../recommend/job";

/** A card on the homepage: always a real title from your library (or a real pick). */
export interface HomeCard {
  id: number;
  type: MediaType;
  href: string;
  title: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  /** The short line under the title ("S2 E5 · The Bridge", "Out Friday"). */
  line: string;
  date?: string | null;
  /** For quick log: the next episode to mark watched. */
  next?: { episodeId: number; code: string; title: string | null } | null;
  progress?: { watched: number; total: number } | null;
  rating?: number | null;
}

export interface HomeData {
  hero: HomeCard | null;
  continueWatching: HomeCard[];
  onAir: HomeCard[];
  comingUp: HomeCard[];
  watchlist: HomeCard[];
  recent: HomeCard[];
  onThisDay: (HomeCard & { yearsAgo: number })[];
  picks: { key: string; type: MediaType; title: string; year: number | null; posterUrl: string | null; match: number; because: string[] }[];
  year: { year: number; movies: number; episodes: number; rewatches: number; hours: number; theater: number };
  empty: boolean;
}

const today = () => new Date().toISOString().slice(0, 10);

function yearSnapshot(db: DB, year: number): HomeData["year"] {
  const y = String(year);
  const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number | null }).n ?? 0;
  const movies = one(`SELECT COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND substr(r.watched_on, 1, 4) = ?`, y);
  const theater = one(`SELECT COUNT(*) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND r.watched_in = 'theater' AND substr(r.watched_on, 1, 4) = ?`, y);
  const episodes = one(`SELECT COUNT(*) n FROM episode_assessment WHERE state = 'watched' AND substr(watched_at, 1, 4) = ?`, y);
  const rewatches = one(`SELECT COUNT(*) n FROM watch_log WHERE substr(watched_on, 1, 4) = ?`, y);
  const movieMin = one(`SELECT SUM(COALESCE(m.runtime_min, 110)) n FROM review r JOIN media m ON m.id = r.media_id WHERE m.type = 'movie' AND substr(r.watched_on, 1, 4) = ?`, y);
  const epMin = one(
    `SELECT SUM(COALESCE(m.runtime_min, CASE m.type WHEN 'anime' THEN 24 ELSE 45 END)) n FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE a.state = 'watched' AND substr(a.watched_at, 1, 4) = ?`,
    y,
  );
  return { year, movies, episodes, rewatches, theater, hours: Math.round((movieMin + epMin) / 60) };
}

/** Everything the homepage shows, from your own library. Sections with nothing in them are empty. */
export function homeData(db = getDb()): HomeData {
  const t = today();
  const total = (db.prepare(`SELECT COUNT(*) n FROM media`).get() as { n: number }).n;

  const watching = listWatching(undefined, db);
  const continueWatching: HomeCard[] = watching
    .filter((m) => m.type === "tv" || m.type === "anime")
    .slice(0, 12)
    .map((m) => ({
      id: m.id, type: m.type, href: mediaHref(m), title: m.title, posterUrl: m.posterUrl, backdropUrl: m.backdropUrl,
      line: m.pointer.nextEpisode
        ? `${m.pointer.segment ? segmentCode(m.pointer.segment) + " · " : ""}E${m.pointer.nextEpisode.number}${m.pointer.nextEpisode.title ? ` · ${m.pointer.nextEpisode.title}` : ""}`
        : m.pointer.caughtUp ? "Caught up" : "Pick up where you left off",
      next: m.pointer.nextEpisode ? { episodeId: m.pointer.nextEpisode.id, code: `${m.pointer.segment ? segmentCode(m.pointer.segment) : ""} E${m.pointer.nextEpisode.number}`.trim(), title: m.pointer.nextEpisode.title } : null,
      progress: m.progress ? { watched: m.progress.watched, total: m.progress.denominator } : null,
    }));

  const sections = (["tv", "anime"] as const).map((k) => listShowSections(k, db));
  const onAir: HomeCard[] = sections
    .flatMap((s) => s.airing)
    .sort((a, b) => (a.airing.nextAirDate ?? "9999").localeCompare(b.airing.nextAirDate ?? "9999"))
    .slice(0, 12)
    .map((m) => ({ id: m.id, type: m.type, href: mediaHref(m), title: m.title, posterUrl: m.posterUrl, backdropUrl: m.backdropUrl, line: `${segmentCode(m.airing.segment)} E${m.airing.nextEpisode.number}`, date: m.airing.nextAirDate }));
  const comingUp: HomeCard[] = [
    ...sections.flatMap((s) => s.returning).map((m) => ({
      id: m.id, type: m.type, href: mediaHref(m), title: m.title, posterUrl: m.posterUrl, backdropUrl: m.backdropUrl,
      line: m.returning.state === "out" ? `${segmentCode(m.returning.segment)} is out` : `${segmentCode(m.returning.segment)} returns`,
      date: m.returning.state === "out" ? null : m.returning.nextAirDate,
    })),
    ...sections.flatMap((s) => s.upcoming).map((m) => ({ id: m.id, type: m.type, href: mediaHref(m), title: m.title, posterUrl: m.posterUrl, backdropUrl: m.backdropUrl, line: "Premieres", date: m.upcoming.premiere })),
  ]
    .sort((a, b) => (a.date ?? "0000").localeCompare(b.date ?? "0000"))
    .slice(0, 12);

  const watchlist: HomeCard[] = listAnticipated(t, db)
    .filter((a) => a.state !== "watched" && a.state !== "skipped")
    .sort((a, b) => (a.releaseDate ?? "9999").localeCompare(b.releaseDate ?? "9999"))
    .slice(0, 12)
    .map((a) => ({ id: a.mediaId, type: "movie" as const, href: a.href, title: a.title, posterUrl: a.posterUrl, backdropUrl: null, line: a.releaseDate ? (a.releaseDate > t ? "In cinemas" : "Out now") : "Date to be announced", date: a.releaseDate }));

  const recentRows = db
    .prepare(
      `SELECT m.id, m.type, m.title, m.poster_url, m.backdrop_url, r.rating, r.watched_on,
              COALESCE(r.last_watched_at, r.watched_on) AS at
         FROM media m JOIN review r ON r.media_id = m.id
        WHERE COALESCE(r.last_watched_at, r.watched_on) IS NOT NULL
        ORDER BY at DESC LIMIT 14`,
    )
    .all() as { id: number; type: MediaType; title: string; poster_url: string | null; backdrop_url: string | null; rating: number | null; watched_on: string | null; at: string }[];
  const recent: HomeCard[] = recentRows.map((r) => ({
    id: r.id, type: r.type, href: mediaHref(r), title: r.title, posterUrl: r.poster_url, backdropUrl: r.backdrop_url, rating: r.rating,
    line: r.type === "movie" ? (r.watched_on ? `Watched ${r.watched_on}` : "Watched") : `Last episode ${r.at.slice(0, 10)}`, date: r.at.slice(0, 10),
  }));

  const md = t.slice(5);
  const onThisDay = (db
    .prepare(
      `SELECT m.id, m.type, m.title, m.poster_url, m.backdrop_url, r.rating, r.watched_on FROM media m JOIN review r ON r.media_id = m.id
        WHERE substr(r.watched_on, 6, 5) = ? AND substr(r.watched_on, 1, 4) < ? ORDER BY r.watched_on DESC LIMIT 6`,
    )
    .all(md, t.slice(0, 4)) as { id: number; type: MediaType; title: string; poster_url: string | null; backdrop_url: string | null; rating: number | null; watched_on: string }[]).map((r) => ({
    id: r.id, type: r.type, href: mediaHref(r), title: r.title, posterUrl: r.poster_url, backdropUrl: r.backdrop_url, rating: r.rating,
    line: r.watched_on.slice(0, 4), date: r.watched_on, yearsAgo: Number(t.slice(0, 4)) - Number(r.watched_on.slice(0, 4)),
  }));

  let picks: HomeData["picks"] = [];
  try {
    const rec = listRecommendations(db);
    picks = Object.values(rec.byType)
      .flat()
      .sort((a, b) => b.match - a.match)
      .slice(0, 10)
      .map((r) => ({ key: r.key, type: r.type, title: r.title, year: r.year, posterUrl: r.posterUrl, match: r.match, because: r.because.slice(0, 2) }));
  } catch {
    picks = [];
  }

  // The hero: what you're in the middle of, else what you watched last (preferring one with artwork).
  const pool = [...continueWatching, ...recent];
  const hero = pool.find((c) => c.backdropUrl || c.posterUrl) ?? pool[0] ?? null;
  return { hero, continueWatching, onAir, comingUp, watchlist, recent, onThisDay, picks, year: (() => {
    // Early in a new year there's nothing yet: show last year until this one has something.
    const now = yearSnapshot(db, Number(t.slice(0, 4)));
    if (now.movies + now.episodes + now.rewatches > 0) return now;
    const last = yearSnapshot(db, Number(t.slice(0, 4)) - 1);
    return last.movies + last.episodes + last.rewatches > 0 ? last : now;
  })(), empty: total === 0 };
}
