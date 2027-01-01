import { getDb, type DB } from "../db";
import { ledger, timeZoneOf } from "../analytics/ledger";
import { summarize } from "../analytics/facts";
import { todayIn } from "../analytics/time";
import { mediaHref } from "../domain/links";
import { segmentCode } from "../domain/progress";
import type { MediaType } from "../domain/types";
import { listShowSections, listWatching } from "./media";
import { listAnticipated } from "./calendar";
import { listRecommendations } from "../recommend/job";
import { currentRun } from "./eco/runs";
import { nextUnit, unitProgress } from "./eco/units";
import { runningTimers } from "./eco/sessions";
import { plansBetween } from "./eco/plans";
import { listQueue } from "./eco/queue";
import { GOAL_LABEL, listGoals } from "./eco/prefs";
import { addDays } from "../analytics/time";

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
  /** What you do with it ("watch", "play", "read"), for the hero and buttons. */
  verb?: "watch" | "play" | "read";
  /** Last time you did anything with it (for picking the hero). */
  lastAt?: string | null;
}

export interface HomeData {
  hero: HomeCard | null;
  continueWatching: HomeCard[];
  /** Games in progress, with completion you set and recorded play time (never estimated). */
  continuePlaying: HomeCard[];
  /** Books, manga and comics in progress, with the next chapter/issue or page. */
  continueReading: HomeCard[];
  /** Session timers running now. */
  timers: { id: number; mediaId: number; title: string; type: MediaType; href: string; startedAt: string; kind: string }[];
  onAir: HomeCard[];
  comingUp: HomeCard[];
  watchlist: HomeCard[];
  recent: HomeCard[];
  onThisDay: (HomeCard & { yearsAgo: number })[];
  picks: { key: string; type: MediaType; title: string; year: number | null; posterUrl: string | null; match: number; because: string[] }[];
  /** `hours` = estimated screen hours; `recordedHours` = time you timed or logged. Never added together. */
  year: { year: number; movies: number; episodes: number; rewatches: number; hours: number; recordedHours: number; theater: number; books: number; games: number; chapters: number };
  empty: boolean;
}

/** The command-centre extras: today's plans, up next, the last 14 days, goals and shared spaces. */
export interface HomeCommand {
  today: string;
  todayPlans: { id: number; title: string; startTime: string | null; durationMin: number | null; kind: string; href: string | null; done: boolean }[];
  upNext: { mediaId: number; title: string; type: MediaType; href: string; remaining: string | null }[];
  /** One point per local day, oldest first: how many records (any format). */
  pulse: { day: string; entries: number }[];
  goals: { id: number; label: string; current: number; target: number; period: string }[];
  shared: { id: number; name: string; lastMark: string | null; active: number }[];
}

const today = () => todayIn(timeZoneOf(getDb()));

/** This year so far, from the shared ledger (the same numbers as Insights and Wrapped). */
function yearSnapshot(db: DB, year: number): HomeData["year"] {
  const f = summarize(ledger(db), { from: `${year}-01-01`, to: `${year}-12-31` });
  return {
    year, movies: f.films, episodes: f.episodes.tv + f.episodes.anime, rewatches: f.rewatches, theater: f.cinema,
    // Estimated screen time only (games/books are never estimated), from the shared time split.
    hours: Math.round(f.time.estimatedMin / 60),
    recordedHours: Math.round(f.time.recordedMin / 60), books: f.booksFinished, games: f.gamesFinished, chapters: f.chapters + f.issues,
  };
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
          -- real activity only: a new entry gets last_watched_at when it is created, so a title you
          -- only plan to watch/play/read must not look like history
          AND COALESCE(r.status, 'plan') <> 'plan'
          AND (r.watched_on IS NOT NULL OR r.rating IS NOT NULL OR r.status IN ('completed', 'dropped')
               OR EXISTS (SELECT 1 FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id AND a.state = 'watched')
               OR EXISTS (SELECT 1 FROM activity_session x WHERE x.media_id = m.id)
               OR EXISTS (SELECT 1 FROM reading_unit u JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = m.id AND k.state = 'read'))
        ORDER BY at DESC LIMIT 14`,
    )
    .all() as { id: number; type: MediaType; title: string; poster_url: string | null; backdrop_url: string | null; rating: number | null; watched_on: string | null; at: string }[];
  const recent: HomeCard[] = recentRows.map((r) => ({
    id: r.id, type: r.type, href: mediaHref(r), title: r.title, posterUrl: r.poster_url, backdropUrl: r.backdrop_url, rating: r.rating,
    line:
      r.type === "movie" ? (r.watched_on ? `Watched ${r.watched_on}` : "Watched")
      : r.type === "tv" || r.type === "anime" ? `Last episode ${r.at.slice(0, 10)}`
      : `${r.type === "game" ? "Played" : "Read"} ${r.at.slice(0, 10)}`,
    date: r.at.slice(0, 10),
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

  const { playing: continuePlaying, reading: continueReading } = otherInProgress(db);
  const timers = runningTimers(db).map((x) => ({ id: x.id, mediaId: x.mediaId, title: x.title, type: x.type as MediaType, href: mediaHref({ id: x.mediaId, type: x.type as MediaType, title: x.title }), startedAt: x.startedAt ?? "", kind: x.kind }));

  // The hero: whatever you touched most recently among the things you're in the middle of
  // (any format), else what you watched last, preferring one with artwork.
  const touched = lastActivity(db, [...continueWatching, ...continuePlaying, ...continueReading].map((c) => c.id));
  for (const c of continueWatching) c.lastAt = touched.get(c.id) ?? null;
  const inProgress = [...continueWatching.map((c) => ({ ...c, verb: "watch" as const })), ...continuePlaying, ...continueReading].sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
  const pool = [...inProgress, ...recent];
  const hero = pool.find((c) => c.backdropUrl || c.posterUrl) ?? pool[0] ?? null;
  return { hero, continueWatching, continuePlaying, continueReading, timers, onAir, comingUp, watchlist, recent, onThisDay, picks, year: (() => {
    // Early in a new year there's nothing yet: show last year until this one has something.
    const now = yearSnapshot(db, Number(t.slice(0, 4)));
    const any = (y: HomeData["year"]) => y.movies + y.episodes + y.rewatches + y.books + y.games + y.chapters > 0;
    if (any(now)) return now;
    const last = yearSnapshot(db, Number(t.slice(0, 4)) - 1);
    return any(last) ? last : now;
  })(), empty: total === 0 };
}

/** The last time you did anything with each title: episode, session, chapter or edit. */
function lastActivity(db: DB, ids: number[]): Map<number, string> {
  if (!ids.length) return new Map();
  const rows = db
    .prepare(
      `SELECT m.id, MAX(COALESCE(x, '')) at FROM media m JOIN (
         SELECT media_id mid, COALESCE(last_watched_at, updated_at) x FROM review
         UNION ALL SELECT media_id, COALESCE(ended_at, started_at, created_at) FROM activity_session
         UNION ALL SELECT u.media_id, k.read_at FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id
       ) a ON a.mid = m.id WHERE m.id IN (SELECT value FROM json_each(?)) GROUP BY m.id`,
    )
    .all(JSON.stringify(ids)) as { id: number; at: string }[];
  return new Map(rows.filter((r) => r.at).map((r) => [r.id, r.at]));
}

const hours = (min: number) => (min < 60 ? `${min} min` : `${Math.round((min / 60) * 10) / 10} h`);

/** Games, books, manga and comics marked in progress, each described in its own units. */
function otherInProgress(db: DB): { playing: HomeCard[]; reading: HomeCard[] } {
  const rows = db
    .prepare(
      `SELECT m.id, m.type, m.title, m.poster_url, m.backdrop_url FROM media m JOIN review r ON r.media_id = m.id
        WHERE r.status = 'watching' AND m.type IN ('game','book','manga','comic') ORDER BY r.updated_at DESC LIMIT 24`,
    )
    .all() as { id: number; type: MediaType; title: string; poster_url: string | null; backdrop_url: string | null }[];
  const touched = lastActivity(db, rows.map((r) => r.id));
  const playing: HomeCard[] = [];
  const reading: HomeCard[] = [];
  for (const r of rows) {
    const base = { id: r.id, type: r.type, href: mediaHref(r), title: r.title, posterUrl: r.poster_url, backdropUrl: r.backdrop_url, lastAt: touched.get(r.id) ?? null };
    const run = currentRun(r.id, db);
    if (r.type === "game") {
      const bits = [run?.percent != null ? `${run.percent}% complete` : null, run && run.minutes > 0 ? `${hours(run.minutes)} played (recorded)` : null, run && run.number > 1 ? `playthrough ${run.number}` : null].filter(Boolean);
      playing.push({ ...base, verb: "play", line: bits.length ? bits.join(" · ") : "In progress", progress: run?.percent != null ? { watched: run.percent, total: 100 } : null });
      continue;
    }
    const next = nextUnit(r.id, db);
    const prog = unitProgress(r.id, db).find((p) => p.kind === (next?.kind ?? "chapter")) ?? unitProgress(r.id, db)[0];
    let line = "In progress";
    let progress: HomeCard["progress"] = null;
    if (run?.position != null && run.positionUnit === "page") {
      line = `Page ${run.position}${run.editionPages ? ` of ${run.editionPages}` : ""}`;
      if (run.editionPages) progress = { watched: run.position, total: run.editionPages };
    } else if (run?.position != null && run.positionUnit === "minute") {
      line = `${hours(run.position)} in${run.editionMinutes ? ` of ${hours(run.editionMinutes)}` : ""}`;
      if (run.editionMinutes) progress = { watched: run.position, total: run.editionMinutes };
    } else if (next) {
      const word = next.kind === "issue" ? "Issue" : next.kind === "volume" ? "Volume" : next.kind === "part" ? "Part" : "Chapter";
      line = `Next: ${word} ${next.number}${next.title ? ` · ${next.title}` : ""}`;
    }
    if (!progress && prog && prog.total) progress = { watched: prog.read, total: prog.total - prog.skipped };
    reading.push({ ...base, verb: "read", line, progress });
  }
  return { playing: playing.slice(0, 12), reading: reading.slice(0, 12) };
}

/**
 * The parts of Home that answer "what now?": today's plans from your calendar, the top of your
 * queue, a 14-day pulse from the shared ledger, this period's goals and your Together spaces.
 * Everything is read from your own records; nothing is suggested or written here.
 */
export function homeCommand(db: DB = getDb()): HomeCommand {
  const tz = timeZoneOf(db);
  const t = todayIn(tz);
  const todayPlans = plansBetween(t, t, db).map((p) => ({
    id: p.id, title: p.title, startTime: p.startTime, durationMin: p.durationMin, kind: p.kind, done: Boolean(p.doneAt),
    href: p.mediaId && p.mediaType && p.mediaTitle ? mediaHref({ id: p.mediaId, type: p.mediaType as MediaType, title: p.mediaTitle }) : null,
  }));
  const upNext = listQueue(null, db)
    .filter((q) => q.lane === "up_next" || q.lane === "high")
    .slice(0, 5)
    .map((q) => ({ mediaId: q.mediaId, title: q.title, type: q.type as MediaType, href: mediaHref({ id: q.mediaId, type: q.type as MediaType, title: q.title }), remaining: q.remaining && q.remaining.amount ? (q.remaining.unit === "percent" ? `${q.remaining.amount}% to go` : `${q.remaining.amount.toLocaleString()} ${q.remaining.unit} left`) : null }));
  const from = addDays(t, -13);
  const counts = new Map<string, number>();
  for (const e of ledger(db, tz)) if (e.day && e.day >= from && e.day <= t) counts.set(e.day, (counts.get(e.day) ?? 0) + 1);
  const pulse = Array.from({ length: 14 }, (_, i) => { const day = addDays(from, i); return { day, entries: counts.get(day) ?? 0 }; });
  const goals = listGoals(db)
    .filter((g) => g.periodKey === (g.period === "year" ? t.slice(0, 4) : t.slice(0, 7)))
    .map((g) => ({ id: g.id, label: GOAL_LABEL[g.metric] ?? g.metric, current: g.current, target: g.target, period: g.period === "year" ? g.periodKey : "this month" }));
  const shared = (db
    .prepare(
      `SELECT s.id, s.name,
              (SELECT MAX(at) FROM (SELECT marked_at at FROM shared_episode WHERE space_id = s.id UNION ALL SELECT marked_at FROM shared_unit WHERE space_id = s.id)) lastMark,
              (SELECT COUNT(*) FROM space_item i WHERE i.space_id = s.id AND i.list = 'active') active
         FROM space s WHERE s.archived = 0 ORDER BY lastMark IS NULL, lastMark DESC, s.name LIMIT 4`,
    )
    .all() as { id: number; name: string; lastMark: string | null; active: number }[]).map((r) => ({ ...r, lastMark: r.lastMark ? r.lastMark.slice(0, 10) : null }));
  return { today: t, todayPlans, upNext, pulse, goals, shared };
}
