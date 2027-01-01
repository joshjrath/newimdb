import { getDb, type DB } from "../db";
import type { MediaType } from "../domain/types";
import { isTimeZone, localDay } from "./time";

/**
 * The activity ledger: the one source every statistic is computed from (Home, Insights,
 * Wrapped, Goals, the Assistant). Each personal record becomes exactly one entry, so nothing can
 * be counted twice:
 *
 *   film      first watch of a film            review.watched_on (or undated, if marked seen without a date)
 *   rewatch   any later watch                  watch_log
 *   episode   an episode you watched           episode_assessment (state = watched)
 *   unit      a chapter / issue / volume read  reading_mark (state = read)
 *   session   timed or logged activity         activity_session (finished; personal)
 *   finish    a finished or abandoned run      run.finished_on
 *
 * Shared (Together) marks are NOT entries: they belong to the space. A shared mark that was also
 * applied to your own progress appears once, as your episode, with `shared` set.
 *
 * Time is always labelled:
 *   recordedMin   minutes you timed or entered (sessions)
 *   estimatedMin  screen runtime: the title's runtime, else a typical length (film 110, TV 40,
 *                 anime 24). Games, books, manga and comics are never estimated.
 * When you logged a watch session for a title on a day, that recorded time replaces the
 * estimate for the same title and day (no double counting).
 *
 * Corrected dates (Diary corrections) are already applied to the records; entries show
 * `corrected` so it's visible. Dates that aren't real calendar dates are undated, never guessed.
 */

export type LedgerSource = "film" | "rewatch" | "episode" | "unit" | "session" | "finish";
export type UnitKind = "chapter" | "issue" | "volume" | "collected" | "part" | string;

export interface LedgerEntry {
  key: string;
  source: LedgerSource;
  sourceId: number;
  mediaId: number;
  type: MediaType;
  title: string;
  /** Local day (in the configured zone), or null when no valid date was recorded. */
  day: string | null;
  /** The stored value, when it wasn't a valid date (so it can be shown and fixed). */
  invalidDate?: string;
  recordedMin: number;
  estimatedMin: number;
  /** Rewatch of a whole show/book/game: counted, but its length isn't known. */
  lengthUnknown?: boolean;
  theater?: boolean;
  shared?: boolean;
  corrected?: boolean;
  unitKind?: UnitKind;
  sessionKind?: "play" | "read" | "listen" | "watch";
  pages?: number;
  outcome?: string;
  rating?: number | null;
}

export const TYPICAL_RUNTIME: Record<MediaType, number> = { movie: 110, tv: 40, anime: 24, game: 0, book: 0, manga: 0, comic: 0 };
const SCREEN = new Set<MediaType>(["movie", "tv", "anime"]);
const runtime = (type: MediaType, min: number | null) => (SCREEN.has(type) ? (min && min > 0 ? min : TYPICAL_RUNTIME[type]) : 0);

export function timeZoneOf(db: DB): string {
  const r = db.prepare(`SELECT value FROM app_setting WHERE key = 'timeZone'`).get() as { value: string } | undefined;
  try {
    const v = r ? JSON.parse(r.value) : null;
    if (isTimeZone(v)) return v;
  } catch {}
  return isTimeZone(process.env.TZ) ? process.env.TZ! : "UTC";
}

interface Row {
  source: LedgerSource;
  sourceId: number;
  mediaId: number;
  type: MediaType;
  title: string;
  at: string | null;
  runtime: number | null;
  theater: number | null;
  shared: number | null;
  unitKind: string | null;
  sessionKind: string | null;
  duration: number | null;
  pages: number | null;
  outcome: string | null;
  rating: number | null;
}

const SQL = `
  SELECT 'film' AS source, m.id AS sourceId, m.id AS mediaId, m.type, m.title, r.watched_on AS at, m.runtime_min AS runtime,
         r.watched_in = 'theater' AS theater, NULL AS shared, NULL AS unitKind, NULL AS sessionKind, NULL AS duration, NULL AS pages, NULL AS outcome, r.rating
    FROM review r JOIN media m ON m.id = r.media_id
   WHERE m.type = 'movie' AND (r.watched_on IS NOT NULL OR r.status IN ('completed') OR (r.rating IS NOT NULL AND r.status <> 'plan'))
  UNION ALL
  SELECT 'rewatch', w.id, m.id, m.type, m.title, w.watched_on, m.runtime_min, w.watched_in = 'theater', NULL, NULL, NULL, NULL, NULL, NULL, w.rating
    FROM watch_log w JOIN media m ON m.id = w.media_id
  UNION ALL
  SELECT 'episode', e.id, m.id, m.type, m.title, a.watched_at, m.runtime_min, NULL, EXISTS (SELECT 1 FROM shared_episode se WHERE se.episode_id = e.id), NULL, NULL, NULL, NULL, NULL, a.rating
    FROM episode_assessment a JOIN episode e ON e.id = a.episode_id JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id
   WHERE a.state = 'watched'
  UNION ALL
  SELECT 'unit', u.id, m.id, m.type, m.title, k.read_at, NULL, NULL, EXISTS (SELECT 1 FROM shared_unit su WHERE su.unit_id = u.id), u.kind, NULL, NULL, NULL, NULL, k.rating
    FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id JOIN media m ON m.id = u.media_id
   WHERE k.state = 'read'
  UNION ALL
  SELECT 'session', x.id, m.id, m.type, m.title, COALESCE(x.started_at, x.created_at), NULL, NULL, x.space_id IS NOT NULL, NULL, x.kind, x.duration_min,
         CASE WHEN x.unit = 'page' AND x.to_pos IS NOT NULL THEN MAX(0, x.to_pos - COALESCE(x.from_pos, 0)) END, NULL, NULL
    FROM activity_session x JOIN media m ON m.id = x.media_id
   WHERE x.also_personal = 1 AND NOT (x.source = 'timer' AND x.ended_at IS NULL)
  UNION ALL
  SELECT 'finish', r.id, m.id, m.type, m.title, r.finished_on, NULL, NULL, NULL, NULL, NULL, NULL, NULL, r.outcome, NULL
    FROM run r JOIN media m ON m.id = r.media_id
   WHERE r.outcome NOT IN ('active', 'paused') AND r.finished_on IS NOT NULL`;

/**
 * Every personal activity record, normalised. Memoised per connection: the cache key is SQLite's
 * own change counters (this connection's total_changes and the file's data_version), so any write
 * — here or from another connection — rebuilds it. Callers must not mutate the returned entries.
 */
const memo = new WeakMap<DB, { key: string; entries: LedgerEntry[] }>();
export function ledger(db: DB = getDb(), tz = timeZoneOf(db)): LedgerEntry[] {
  const v = db.prepare(`SELECT total_changes() AS c`).get() as { c: number };
  const key = `${tz}|${v.c}|${db.pragma("data_version", { simple: true })}`;
  const hit = memo.get(db);
  if (hit && hit.key === key) return hit.entries;
  const entries = buildLedger(db, tz);
  memo.set(db, { key, entries });
  return entries;
}

function buildLedger(db: DB, tz: string): LedgerEntry[] {
  const rows = db.prepare(SQL).all() as Row[];
  const corrected = new Set((db.prepare(`SELECT DISTINCT source || ':' || source_id AS k FROM activity_edit WHERE reverted_at IS NULL`).all() as { k: string }[]).map((r) => r.k));
  const out: LedgerEntry[] = rows.map((r) => {
    const day = localDay(r.at, tz);
    const e: LedgerEntry = { key: `${r.source}:${r.sourceId}`, source: r.source, sourceId: r.sourceId, mediaId: r.mediaId, type: r.type, title: r.title, day, recordedMin: 0, estimatedMin: 0 };
    if (r.at != null && day == null) e.invalidDate = String(r.at);
    if (corrected.has(e.key)) e.corrected = true;
    if (r.rating != null) e.rating = r.rating;
    switch (r.source) {
      case "film":
        e.estimatedMin = runtime(r.type, r.runtime);
        if (r.theater) e.theater = true;
        break;
      case "rewatch":
        // A film rewatch has a known length; a rewatch of a whole show/book/game doesn't.
        if (r.type === "movie") e.estimatedMin = runtime(r.type, r.runtime);
        else e.lengthUnknown = true;
        if (r.theater) e.theater = true;
        break;
      case "episode":
        e.estimatedMin = runtime(r.type, r.runtime);
        if (r.shared) e.shared = true;
        break;
      case "unit":
        e.unitKind = r.unitKind ?? "chapter";
        if (r.shared) e.shared = true;
        break;
      case "session":
        e.recordedMin = Math.max(0, r.duration ?? 0);
        e.sessionKind = (r.sessionKind ?? "watch") as LedgerEntry["sessionKind"];
        if (r.pages != null) e.pages = r.pages;
        if (r.shared) e.shared = true;
        break;
      case "finish":
        e.outcome = r.outcome ?? undefined;
        break;
    }
    return e;
  });
  // Recorded watch time for a title on a day replaces the runtime estimate for that title and day.
  const recordedScreen = new Set(out.filter((e) => e.source === "session" && e.sessionKind === "watch" && e.recordedMin > 0 && e.day).map((e) => `${e.mediaId}|${e.day}`));
  if (recordedScreen.size)
    for (const e of out) if (e.estimatedMin && e.day && recordedScreen.has(`${e.mediaId}|${e.day}`)) e.estimatedMin = 0;
  return out;
}
