import type { DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { ledger, TYPICAL_RUNTIME, type LedgerEntry } from "../../analytics/ledger";
import type { Duration, Evidence } from "../contracts";
import type { AnswerCard, Kind } from "./types";

/**
 * Read-only views of the library the Assistant answers from. Every figure is computed from
 * records; durations say how they're known (verified runtime, your estimate, a typical length,
 * or unknown). Game, book, manga and comic lengths are never invented.
 */

export interface TitleRow {
  id: number;
  type: Kind;
  title: string;
  year: number | null;
  posterUrl: string | null;
  runtimeMin: number | null;
  status: string | null;
  rating: number | null;
  watchedOn: string | null;
  genres: string[];
  addedAt: string;
}

const TITLE_SQL = `SELECT m.id, m.type, m.title, m.year, m.poster_url AS posterUrl, m.runtime_min AS runtimeMin, m.genres, m.created_at AS addedAt,
  r.status, r.rating, r.watched_on AS watchedOn FROM media m LEFT JOIN review r ON r.media_id = m.id`;
type RawTitle = Omit<TitleRow, "genres"> & { genres: string };
const mapTitle = (r: RawTitle): TitleRow => {
  let genres: string[] = [];
  try {
    genres = (JSON.parse(r.genres) as unknown[]).filter((g): g is string => typeof g === "string");
  } catch {}
  return { ...r, genres };
};

export function allTitles(db: DB): TitleRow[] {
  return (db.prepare(`${TITLE_SQL} ORDER BY m.title COLLATE NOCASE`).all() as RawTitle[]).map(mapTitle);
}
export function titlesById(db: DB, ids: number[]): Map<number, TitleRow> {
  if (!ids.length) return new Map();
  const rows = (db.prepare(`${TITLE_SQL} WHERE m.id IN (${ids.map(() => "?").join(",")})`).all(...ids) as RawTitle[]).map(mapTitle);
  return new Map(rows.map((r) => [r.id, r]));
}

export interface Remaining {
  amount: number;
  unit: "episodes" | "chapters" | "issues" | "pages" | "percent" | "minutes";
  /** Watched/read so far and total, in the same unit (for "closest to finishing"). */
  done?: number;
  total?: number;
  next?: string;
}

/** What's left on each started title, in its own unit. Aired episodes only; main story only. */
export function remainingFor(db: DB, ids: number[]): Map<number, Remaining> {
  const out = new Map<number, Remaining>();
  if (!ids.length) return out;
  const ph = ids.map(() => "?").join(",");
  for (const r of db
    .prepare(
      `SELECT s.media_id AS id, SUM(COALESCE(a.state,'unwatched') = 'unwatched') AS left, SUM(COALESCE(a.state,'unwatched') <> 'unwatched') AS done, COUNT(*) AS total
         FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
        WHERE s.media_id IN (${ph}) AND s.kind IN ('season','cour') AND (e.air_date IS NULL OR e.air_date <= date('now')) GROUP BY s.media_id`,
    )
    .all(...ids) as { id: number; left: number; done: number; total: number }[]) {
    const next = db
      .prepare(
        `SELECT s.season_number AS sn, s.label, e.number FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
          WHERE s.media_id = ? AND s.kind IN ('season','cour') AND COALESCE(a.state,'unwatched') = 'unwatched' AND (e.air_date IS NULL OR e.air_date <= date('now'))
          ORDER BY s.position, s.id, e.number LIMIT 1`,
      )
      .get(r.id) as { sn: number | null; label: string; number: number } | undefined;
    // Only the episode's code, never its title: titles can give things away.
    out.set(r.id, { amount: r.left, unit: "episodes", done: r.done, total: r.total, next: next ? (next.sn != null ? `S${next.sn} E${next.number}` : `${next.label} E${next.number}`) : undefined });
  }
  for (const r of db
    .prepare(
      `SELECT u.media_id AS id, m.type, SUM(COALESCE(k.state,'unread') = 'unread') AS left, SUM(COALESCE(k.state,'unread') <> 'unread') AS done, COUNT(*) AS total
         FROM reading_unit u JOIN media m ON m.id = u.media_id LEFT JOIN reading_mark k ON k.unit_id = u.id
        WHERE u.media_id IN (${ph}) AND u.kind IN ('chapter','issue') GROUP BY u.media_id`,
    )
    .all(...ids) as { id: number; type: string; left: number; done: number; total: number }[])
    out.set(r.id, { amount: r.left, unit: r.type === "comic" ? "issues" : "chapters", done: r.done, total: r.total });
  for (const r of db
    .prepare(
      `SELECT r.media_id AS id, m.type, r.percent, r.position, r.position_unit AS unit, (SELECT page_count FROM media_detail WHERE media_id = m.id) AS pages
         FROM run r JOIN media m ON m.id = r.media_id WHERE r.media_id IN (${ph}) AND r.outcome IN ('active','paused')
           AND r.number = (SELECT MAX(number) FROM run x WHERE x.media_id = r.media_id AND x.outcome IN ('active','paused'))`,
    )
    .all(...ids) as { id: number; type: string; percent: number | null; position: number | null; unit: string | null; pages: number | null }[]) {
    if (out.has(r.id)) continue;
    if (r.type === "book" && r.pages && r.unit === "page" && r.position != null) out.set(r.id, { amount: Math.max(0, r.pages - r.position), unit: "pages", done: r.position, total: r.pages });
    else if (r.percent != null) out.set(r.id, { amount: 100 - r.percent, unit: "percent", done: r.percent, total: 100 });
  }
  return out;
}

const userEstimate = (db: DB, id: number) => db.prepare(`SELECT minutes, scope FROM duration_estimate WHERE media_id = ?`).get(id) as { minutes: number; scope: string } | undefined;

/** How long something will take, labelled by how it's known. */
export function durationFor(db: DB, t: TitleRow, rem?: Remaining | null): Duration {
  if (t.type === "movie") {
    if (t.runtimeMin && t.runtimeMin > 0) return { minutes: t.runtimeMin, basis: "verified", label: `${t.runtimeMin} min` };
    return { minutes: TYPICAL_RUNTIME.movie, basis: "assumed", label: `about ${TYPICAL_RUNTIME.movie} min (typical film length)` };
  }
  if (t.type === "tv" || t.type === "anime") {
    const eps = rem?.unit === "episodes" ? rem.amount : null;
    if (eps == null) return { minutes: null, basis: "unknown", label: "length unknown" };
    const per = t.runtimeMin && t.runtimeMin > 0 ? t.runtimeMin : TYPICAL_RUNTIME[t.type];
    const basis = t.runtimeMin && t.runtimeMin > 0 ? "verified" : "assumed";
    return { minutes: eps * per, basis, label: `${eps} episode${eps === 1 ? "" : "s"} × ${per} min${basis === "assumed" ? " (typical length)" : ""}` };
  }
  // Games, books, manga, comics: only your own estimate counts.
  const est = userEstimate(db, t.id);
  if (est && est.scope !== "per_unit") {
    const left = rem?.unit === "percent" ? est.minutes * (rem.amount / 100) : est.minutes;
    return { minutes: Math.round(left), basis: "user", label: `about ${hours(left)} (your estimate${rem?.unit === "percent" ? `, ${Math.round(rem.amount)}% left` : ""})` };
  }
  if (est && est.scope === "per_unit" && rem && (rem.unit === "chapters" || rem.unit === "issues")) {
    const m = est.minutes * rem.amount;
    return { minutes: Math.round(m), basis: "user", label: `about ${hours(m)} (your estimate per ${rem.unit === "issues" ? "issue" : "chapter"})` };
  }
  return { minutes: null, basis: "unknown", label: "length unknown (no estimate recorded)" };
}

export const hours = (min: number) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
};

/** The last local day with any activity, per title (from the shared ledger). */
export function lastActivity(entries: LedgerEntry[]): Map<number, string> {
  const last = new Map<number, string>();
  for (const e of entries) if (e.day && (last.get(e.mediaId) ?? "") < e.day) last.set(e.mediaId, e.day);
  return last;
}
export const ledgerOf = (db: DB) => ledger(db);

export function card(t: TitleRow, reasons: Evidence[] = [], line?: string): AnswerCard {
  return { key: `media:${t.id}`, mediaId: t.id, type: t.type as MediaType, title: t.title, year: t.year, posterUrl: t.posterUrl, href: mediaHref({ id: t.id, type: t.type as MediaType, title: t.title }), origin: "library", line, reasons };
}

export const unitLabel = (r: Remaining) => {
  const n = Math.round(r.amount);
  switch (r.unit) {
    case "percent": return `${n}% left`;
    case "minutes": return `${n} min left`;
    default: return `${n} ${n === 1 ? r.unit.replace(/s$/, "") : r.unit} left`;
  }
};

export const STARTED = new Set(["watching", "on_hold"]);
export const TYPE_WORD: Record<Kind, [string, string]> = {
  movie: ["film", "films"], tv: ["show", "shows"], anime: ["anime", "anime"], game: ["game", "games"], book: ["book", "books"], manga: ["manga", "manga"], comic: ["comic", "comics"],
};
export const stars = (r: number) => `${r.toFixed(1).replace(/\.0$/, "")}★`;
