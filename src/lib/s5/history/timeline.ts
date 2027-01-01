import { getDb, type DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { ledger, timeZoneOf, type LedgerEntry } from "../../analytics/ledger";
import { addDays, localDay, todayIn } from "../../analytics/time";
import { visibleMask } from "../../s4/memory/visibility";

/**
 * Entertainment Time Machine — the timeline.
 *
 * Built ONLY from dates that were actually recorded: the activity ledger (films, rewatches,
 * episodes, chapters, sessions, finished runs), plus dated records in other tables (seasons whose
 * last episode you watched, playthroughs started, reviews of episodes, Rating Lab history, awards,
 * Hall of Fame inductions, arena matches, tournaments, memories, moments, journal entries,
 * achievements, challenges) and the append-only `history_event` log from Sprint 05 onwards.
 *
 * Every entry carries a `basis` so the page can say exactly what kind of fact it is:
 *   recorded       happened at this time and was recorded then (or dated by you at the time)
 *   derived        computed from recorded dates (e.g. a season completed = its last episode's date)
 *   correction     a later correction of an earlier record (history_event source 'correction'
 *                  or a Diary date correction)
 *   retrospective  you entered it later about the past (memories, back-dated journal entries)
 *   import / sync  arrived from an import or another device
 * Nothing is ever invented: a period with no records is shown as empty, and the earliest
 * recorded date is reported so "not recorded before <date>" can be said plainly.
 */

export type TimelineCategory =
  | "watched" | "read" | "played" | "session" | "started" | "completed" | "season" | "rewatch"
  | "rating" | "review" | "status" | "favourite" | "character" | "franchise" | "award" | "ranking"
  | "arena" | "tournament" | "memory" | "moment" | "journal" | "achievement" | "challenge";

export type TimelineBasis = "recorded" | "derived" | "correction" | "retrospective" | "import" | "sync";

export interface TimelineEntry {
  key: string;
  /** Local day it happened (or the start of the period, for month/year precision). */
  day: string;
  /** Sortable instant when known (ISO); otherwise the day at noon. */
  at: string;
  precision: "time" | "day" | "month" | "year" | "approximate";
  category: TimelineCategory;
  title: string;
  detail: string;
  href?: string;
  mediaId?: number;
  mediaType?: MediaType;
  posterUrl?: string | null;
  basis: TimelineBasis;
  /** Extra honesty labels, e.g. "rating as of now", "date corrected". */
  labels: string[];
  /** How many underlying records this entry groups (e.g. 5 episodes on one day). */
  count: number;
}

export type Zoom = "day" | "week" | "month" | "year" | "custom" | "lifetime";
export const ZOOMS: Zoom[] = ["day", "week", "month", "year", "custom", "lifetime"];

export const CATEGORY_GROUPS: { key: string; label: string; cats: TimelineCategory[] }[] = [
  { key: "all", label: "Everything", cats: [] },
  { key: "watching", label: "Watching", cats: ["watched", "rewatch", "season", "session"] },
  { key: "reading", label: "Reading", cats: ["read"] },
  { key: "gaming", label: "Gaming", cats: ["played"] },
  { key: "milestones", label: "Started & completed", cats: ["started", "completed", "season", "franchise", "achievement", "challenge"] },
  { key: "opinions", label: "Ratings & reviews", cats: ["rating", "review", "status", "favourite", "character"] },
  { key: "memories", label: "Memories & journal", cats: ["memory", "moment", "journal"] },
  { key: "honours", label: "Awards & rankings", cats: ["award", "ranking", "arena", "tournament"] },
];

export interface Range {
  from: string;
  to: string;
  label: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const lastDayOf = (ym: string) => `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;
const validDay = (s: string | undefined | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));

/** The range a zoom level covers around an anchor day. Lifetime returns null (no bounds). */
export function rangeFor(zoom: Zoom, anchor: string, custom?: { from?: string; to?: string }): Range | null {
  const a = validDay(anchor) ? anchor : new Date().toISOString().slice(0, 10);
  switch (zoom) {
    case "day":
      return { from: a, to: a, label: new Date(`${a}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) };
    case "week": {
      // Monday to Sunday.
      const dow = (new Date(`${a}T12:00:00Z`).getUTCDay() + 6) % 7;
      const from = addDays(a, -dow);
      return { from, to: addDays(from, 6), label: `Week of ${new Date(`${from}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}` };
    }
    case "month": {
      const ym = a.slice(0, 7);
      return { from: `${ym}-01`, to: lastDayOf(ym), label: `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` };
    }
    case "year":
      return { from: `${a.slice(0, 4)}-01-01`, to: `${a.slice(0, 4)}-12-31`, label: a.slice(0, 4) };
    case "custom": {
      let from = validDay(custom?.from) ? custom!.from! : addDays(a, -29);
      let to = validDay(custom?.to) ? custom!.to! : a;
      if (from > to) [from, to] = [to, from];
      return { from, to, label: `${from} – ${to}` };
    }
    case "lifetime":
      return null;
  }
}

/** The anchors for "previous" and "next" at a zoom level. */
export function stepAnchor(zoom: Zoom, anchor: string, dir: -1 | 1): string {
  switch (zoom) {
    case "day": return addDays(anchor, dir);
    case "week": return addDays(anchor, 7 * dir);
    case "month": {
      const d = new Date(Date.UTC(Number(anchor.slice(0, 4)), Number(anchor.slice(5, 7)) - 1 + dir, 1));
      return d.toISOString().slice(0, 10);
    }
    case "year": return `${Number(anchor.slice(0, 4)) + dir}-${anchor.slice(5, 10)}`;
    default: return anchor;
  }
}

interface MediaLite {
  id: number;
  type: MediaType;
  title: string;
  poster: string | null;
}
function mediaMap(db: DB, ids: number[]): Map<number, MediaLite> {
  const out = new Map<number, MediaLite>();
  const uniq = [...new Set(ids.filter((x) => Number.isInteger(x)))];
  for (let i = 0; i < uniq.length; i += 500) {
    const chunk = uniq.slice(i, i + 500);
    for (const r of db.prepare(`SELECT id, type, title, poster_url AS poster FROM media WHERE id IN (${chunk.map(() => "?").join(",")})`).all(...chunk) as MediaLite[]) out.set(r.id, r);
  }
  return out;
}

const has = (db: DB, table: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table);

/** SQL bounds that surely contain the local range (timestamps are UTC; allow a day either side). */
function sqlBounds(r: Range | null): [string, string] {
  if (!r) return ["0000", "9999"];
  return [addDays(r.from, -1), `${addDays(r.to, 1)}T23:59:59.999Z`];
}

const noon = (day: string) => `${day}T12:00:00.000Z`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface BuildOpts {
  range: Range | null;
  cats?: TimelineCategory[];
  tz?: string;
}

/**
 * Every timeline entry in a range (unpaged). Grouped per title per day where a day holds many
 * records of one kind (episodes, chapters, sessions), so a binge reads as one line.
 */
/** Moment rows whose visibility is settled in `finalize` (only for the entries actually shown). */
type PendingMoment = { id: number; mediaId: number; episodeId: number | null; unitId: number | null; title: string; spoiler: "none" | "auto" | "minor" | "major" };
const pendingMoments = new WeakMap<TimelineEntry, PendingMoment>();

export function timelineEntries(opts: BuildOpts & { limit?: number }, db: DB = getDb()): TimelineEntry[] {
  const all = buildEntries(opts, db);
  return finalize(opts.limit != null ? all.slice(0, opts.limit) : all, db);
}

/**
 * Titles, posters, links and moment visibility for the given entries. Until this runs, a moment
 * entry carries only the hidden placeholder, so nothing beyond your progress can leak.
 */
function finalize(entries: TimelineEntry[], db: DB): TimelineEntry[] {
  const moments = entries.filter((e) => pendingMoments.has(e));
  if (moments.length) {
    const rows = moments.map((e) => pendingMoments.get(e)!);
    const mask = visibleMask(rows.map((m) => ({ mediaId: m.mediaId, episodeId: m.episodeId, unitId: m.unitId, spoiler: m.spoiler })), db);
    moments.forEach((e, i) => {
      const m = rows[i];
      if (mask[i]) {
        e.detail = `Saved a moment: ${m.title}`;
        e.href = `/moments?m=${m.id}#moment-${m.id}`;
      }
      pendingMoments.delete(e);
    });
  }
  const mm = mediaMap(db, entries.filter((e) => e.mediaId).map((e) => e.mediaId!));
  for (const e of entries) {
    if (!e.mediaId) continue;
    const m = mm.get(e.mediaId);
    if (!m) continue;
    if (!e.title) e.title = m.title;
    e.mediaType = m.type;
    e.posterUrl = m.poster;
    e.href ??= mediaHref(m);
  }
  return entries;
}

const byTime = (a: TimelineEntry, b: TimelineEntry) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function buildEntries(opts: BuildOpts, db: DB = getDb()): TimelineEntry[] {
  const tz = opts.tz ?? timeZoneOf(db);
  const r = opts.range;
  const want = (c: TimelineCategory) => !opts.cats?.length || opts.cats.includes(c);
  const inR = (day: string | null): day is string => !!day && (!r || (day >= r.from && day <= r.to));
  const [lo, hi] = sqlBounds(r);
  const out: TimelineEntry[] = [];
  const mediaIds: number[] = [];

  // ---- 1. The activity ledger --------------------------------------------------------------
  const led = ledger(db, tz);
  const grouped = new Map<string, { e: LedgerEntry; n: number; corrected: boolean; rec: number; pages: number; ratings: number[] }>();
  for (const e of led) {
    if (!inR(e.day)) continue;
    const cat: TimelineCategory = e.source === "film" ? "watched" : e.source === "rewatch" ? "rewatch" : e.source === "episode" ? "watched" : e.source === "unit" ? "read" : e.source === "finish" ? "completed" : e.type === "game" ? "played" : e.sessionKind === "read" ? "read" : "session";
    if (!want(cat)) continue;
    const k = e.source === "episode" || e.source === "unit" || e.source === "session" ? `${e.source}|${e.mediaId}|${e.day}|${e.sessionKind ?? ""}` : e.key;
    const g = grouped.get(k);
    if (g) {
      g.n++;
      g.corrected ||= !!e.corrected;
      g.rec += e.recordedMin;
      g.pages += e.pages ?? 0;
      if (e.rating != null) g.ratings.push(e.rating);
    } else grouped.set(k, { e, n: 1, corrected: !!e.corrected, rec: e.recordedMin, pages: e.pages ?? 0, ratings: e.rating != null ? [e.rating] : [] });
  }
  for (const [k, g] of grouped) {
    const e = g.e;
    mediaIds.push(e.mediaId);
    const labels: string[] = [];
    if (g.corrected) labels.push("date corrected");
    if (e.shared) labels.push("watched together");
    let title = e.title;
    let detail = "";
    let cat: TimelineCategory;
    switch (e.source) {
      case "film":
        cat = "watched";
        detail = e.theater ? "Watched in a cinema" : "Watched";
        break;
      case "rewatch":
        cat = "rewatch";
        detail = e.type === "game" ? "Replayed" : e.type === "book" || e.type === "manga" || e.type === "comic" ? "Reread" : "Rewatched";
        if (e.rating != null) detail += ` · rated ${e.rating}★ at the time`;
        break;
      case "episode":
        cat = "watched";
        detail = `${plural(g.n, "episode")} watched`;
        if (g.ratings.length) detail += ` · ${plural(g.ratings.length, "episode rating")}`;
        break;
      case "unit":
        cat = "read";
        detail = `${plural(g.n, e.unitKind ?? "chapter")} read`;
        break;
      case "finish":
        cat = "completed";
        detail = e.outcome === "abandoned" || e.outcome === "dropped" ? "Stopped a playthrough / read (abandoned)" : e.type === "game" ? "Finished a playthrough" : e.type === "book" || e.type === "manga" || e.type === "comic" ? "Finished reading" : "Finished";
        break;
      default:
        cat = e.type === "game" ? "played" : e.sessionKind === "read" ? "read" : "session";
        detail = `${plural(g.n, e.type === "game" ? "play session" : e.sessionKind === "read" ? "reading session" : "session")}${g.rec ? ` · ${Math.round(g.rec)} min recorded` : ""}${g.pages ? ` · ${g.pages} pages` : ""}`;
    }
    out.push({ key: `l:${k}`, day: e.day!, at: noon(e.day!), precision: "day", category: cat, title, detail, mediaId: e.mediaId, mediaType: e.type, basis: g.corrected ? "correction" : "recorded", labels, count: g.n });
  }

  // First recorded activity for each title ("started"), only when that first day is in range.
  if (want("started")) {
    const first = new Map<number, LedgerEntry>();
    for (const e of led) if (e.day && e.source !== "finish" && (!first.has(e.mediaId) || e.day < first.get(e.mediaId)!.day!)) first.set(e.mediaId, e);
    for (const e of first.values()) {
      if (!inR(e.day) || e.type === "movie") continue; // a film's first watch is already its own entry
      mediaIds.push(e.mediaId);
      out.push({ key: `start:${e.mediaId}`, day: e.day!, at: noon(e.day!), precision: "day", category: "started", title: e.title, detail: "First recorded activity", mediaId: e.mediaId, mediaType: e.type, basis: "derived", labels: ["first recorded, may have started earlier"], count: 1 });
    }
  }

  // ---- 2. Seasons completed (the day you watched the last aired episode of a season) ----------
  if (want("season") || want("completed")) {
    const rows = db
      .prepare(
        `SELECT s.id, s.media_id AS mediaId, s.label, s.season_number AS sn, COUNT(*) AS total, SUM(a.state = 'watched') AS watched, MAX(a.watched_at) AS last
           FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
          WHERE s.kind IN ('season','cour')
          GROUP BY s.id HAVING watched = total AND total > 0 AND last BETWEEN ? AND ?`,
      )
      .all(lo, hi) as { id: number; mediaId: number; label: string; sn: number | null; total: number; watched: number; last: string }[];
    for (const s of rows) {
      const day = localDay(s.last, tz);
      if (!inR(day) || !want("season")) continue;
      mediaIds.push(s.mediaId);
      out.push({ key: `season:${s.id}`, day, at: s.last, precision: "time", category: "season", title: "", detail: `Completed ${s.label || (s.sn != null ? `Season ${s.sn}` : "a season")} (${plural(s.total, "episode")})`, mediaId: s.mediaId, basis: "derived", labels: ["dated by its last episode"], count: 1 });
    }
  }

  // ---- 3. Playthroughs and reads started ----------------------------------------------------
  if (want("started")) {
    for (const x of db.prepare(`SELECT id, media_id AS mediaId, label, number, started_on AS d FROM run WHERE started_on BETWEEN ? AND ?`).all(lo, hi) as { id: number; mediaId: number; label: string | null; number: number; d: string }[]) {
      const day = localDay(x.d, tz);
      if (!inR(day)) continue;
      mediaIds.push(x.mediaId);
      out.push({ key: `run:${x.id}`, day, at: x.d.length > 10 ? x.d : noon(day), precision: x.d.length > 10 ? "time" : "day", category: "started", title: "", detail: `Started ${x.label || (x.number > 1 ? `run #${x.number}` : "a run")}`, mediaId: x.mediaId, basis: "recorded", labels: [], count: 1 });
    }
  }

  // ---- 4. Episode rewatches and episode reviews ----------------------------------------------
  if (want("rewatch") && has(db, "episode_rewatch")) {
    const rows = db.prepare(`SELECT er.watched_on AS d, s.media_id AS mediaId, COUNT(*) AS n FROM episode_rewatch er JOIN episode e ON e.id = er.episode_id JOIN segment s ON s.id = e.segment_id WHERE er.watched_on BETWEEN ? AND ? GROUP BY s.media_id, er.watched_on`).all(lo, hi) as { d: string; mediaId: number; n: number }[];
    for (const x of rows) {
      const day = localDay(x.d, tz);
      if (!inR(day)) continue;
      mediaIds.push(x.mediaId);
      out.push({ key: `erw:${x.mediaId}:${day}`, day, at: noon(day), precision: "day", category: "rewatch", title: "", detail: `Rewatched ${plural(x.n, "episode")}`, mediaId: x.mediaId, basis: "recorded", labels: [], count: x.n });
    }
  }
  if (want("review")) {
    const rows = db.prepare(`SELECT s.media_id AS mediaId, MIN(er.created_at) AS d, COUNT(*) AS n FROM episode_review er JOIN episode e ON e.id = er.episode_id JOIN segment s ON s.id = e.segment_id WHERE er.created_at BETWEEN ? AND ? GROUP BY s.media_id, substr(er.created_at, 1, 10)`).all(lo, hi) as { mediaId: number; d: string; n: number }[];
    for (const x of rows) {
      const day = localDay(x.d, tz);
      if (!inR(day)) continue;
      mediaIds.push(x.mediaId);
      out.push({ key: `erev:${x.mediaId}:${day}`, day, at: x.d, precision: "time", category: "review", title: "", detail: `Wrote ${plural(x.n, "episode review")}`, mediaId: x.mediaId, basis: "recorded", labels: [], count: x.n });
    }
  }

  // ---- 5. Rating Lab history (recorded from Sprint 04) and Sprint 05 history events ---------
  const seenRating = new Set<string>();
  const tournamentsSeen = new Set<number>();
  {
    const hist = has(db, "history_event")
      ? (db.prepare(`SELECT id, occurred_at AS at, recorded_at AS rec, kind, subject, subject_id AS sid, media_id AS mediaId, before_json AS b, after_json AS a, source, note FROM history_event WHERE occurred_at BETWEEN ? AND ? ORDER BY occurred_at`).all(lo, hi) as {
          id: number; at: string; rec: string; kind: string; subject: string; sid: number | null; mediaId: number | null; b: string | null; a: string | null; source: TimelineBasis | "recorded"; note: string;
        }[])
      : [];
    const parse = (s: string | null): unknown => {
      try {
        return s == null ? null : JSON.parse(s);
      } catch {
        return null;
      }
    };
    const val = (v: unknown, k: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : v);
    const charNames = new Map<number, string>();
    const charIds = hist.filter((h) => h.subject === "character" && h.sid).map((h) => h.sid!);
    if (charIds.length) for (const c of db.prepare(`SELECT id, name FROM character WHERE id IN (${[...new Set(charIds)].map(() => "?").join(",")})`).all(...new Set(charIds)) as { id: number; name: string }[]) charNames.set(c.id, c.name);
    const goneCache = new Map<string, boolean>();
    const playGone = (t: "tournament" | "draft", id: number) => {
      const k = `${t}:${id}`;
      if (!goneCache.has(k)) goneCache.set(k, !has(db, t) || !db.prepare(`SELECT 1 FROM ${t} WHERE id = ? AND deleted_at IS NULL`).get(id));
      return goneCache.get(k)!;
    };
    for (const h of hist) {
      // Tables below are authoritative for these (no double entries).
      if (h.kind === "journal_written" || h.kind === "moment_recorded" || h.kind === "award_finalized" || h.kind === "rewatch_logged") continue;
      const day = localDay(h.at, tz);
      if (!inR(day)) continue;
      const before = parse(h.b);
      const after = parse(h.a);
      let cat: TimelineCategory = "status";
      let detail = h.note || h.kind.replace(/_/g, " ");
      const name = h.subject === "character" && h.sid ? charNames.get(h.sid) ?? "A character" : "";
      switch (h.kind) {
        case "rating_changed": {
          cat = h.subject === "character" ? "character" : "rating";
          const b = val(before, "rating"), a = val(after, "rating");
          detail = `${name ? `${name}: ` : ""}${b == null ? "Rated" : "Rating changed"}${b != null ? ` ${b}★ →` : ""} ${a == null ? "cleared" : `${a}★`}`;
          if (h.subject === "character" && h.sid && typeof a === "number") seenRating.add(`character:${h.sid}:${a}:${h.at.slice(0, 16)}`);
          if (h.subject === "media" && h.mediaId && typeof a === "number") seenRating.add(`media:${h.mediaId}:${a}:${h.at.slice(0, 16)}`);
          break;
        }
        case "character_rated": {
          cat = "character";
          const a = val(after, "rating");
          detail = `${name}: ${a == null ? "rating cleared" : `rated ${a}★`}`;
          if (h.sid && typeof a === "number") seenRating.add(`character:${h.sid}:${a}:${h.at.slice(0, 16)}`);
          break;
        }
        case "status_changed": {
          cat = "status";
          detail = `Status: ${String(val(before, "status") ?? "none").replace(/_/g, " ")} → ${String(val(after, "status") ?? "none").replace(/_/g, " ")}`;
          break;
        }
        case "started": cat = "started"; detail = "Started"; break;
        case "completed": cat = "completed"; detail = "Marked completed"; break;
        case "review_edited": cat = "review"; detail = "Review written or edited"; break;
        case "favourite_added": cat = h.subject === "character" ? "character" : "favourite"; detail = `${name ? `${name}: ` : ""}added to favourites`; break;
        case "favourite_removed": cat = h.subject === "character" ? "character" : "favourite"; detail = `${name ? `${name}: ` : ""}removed from favourites`; break;
        case "rank_changed": {
          cat = "ranking";
          const b = val(before, "position"), a = val(after, "position"), board = val(after, "board") ?? val(before, "board");
          detail = `${board ? `${board}: ` : "Ranking: "}${b == null ? `entered at #${a}` : a == null ? `left (was #${b})` : `#${b} → #${a}`}`;
          break;
        }
        case "franchise_milestone": cat = "franchise"; detail = h.note || "Franchise milestone"; break;
        case "challenge_completed": cat = "challenge"; detail = h.note || "Challenge completed"; break;
        case "tournament_completed": cat = "tournament"; detail = "Tournament completed (results never change your ratings)"; if (h.sid) tournamentsSeen.add(h.sid); break;
        case "draft_completed": cat = "tournament"; detail = "Draft completed"; break;
      }
      if (!want(cat)) continue;
      if (h.mediaId) mediaIds.push(h.mediaId);
      const basis: TimelineBasis = h.source === "recorded" ? "recorded" : (h.source as TimelineBasis);
      const labels: string[] = [];
      if (h.source === "correction") labels.push("later correction");
      if (h.source === "retrospective") labels.push(`entered ${h.rec.slice(0, 10)}`);
      const play = h.subject === "tournament" || h.subject === "draft";
      const gone = play && h.sid ? playGone(h.subject as "tournament" | "draft", h.sid) : false;
      if (gone) labels.push("since deleted");
      const href = h.subject === "character" && h.sid ? `/characters/${h.sid}` : play && h.sid && !gone ? `/arena/${h.subject}s/${h.sid}` : undefined;
      out.push({ key: `h:${h.id}`, day, at: h.at, precision: "time", category: cat, title: h.subject === "character" ? name : play ? h.note || (h.subject === "draft" ? "Draft" : "Tournament") : "", detail, href, mediaId: h.mediaId ?? undefined, basis, labels, count: 1 });
    }
  }
  if (want("rating") || want("character")) {
    const rows = db.prepare(`SELECT rh.id, rh.subject, rh.subject_id AS sid, rh.criterion, rh.score, rh.context, rh.recorded_at AS at FROM rating_history rh WHERE rh.recorded_at BETWEEN ? AND ? ORDER BY rh.recorded_at`).all(lo, hi) as { id: number; subject: string; sid: number; criterion: string | null; score: number | null; context: string; at: string }[];
    // One line per subject per minute (criteria saved together read as one change).
    const byKey = new Map<string, typeof rows>();
    for (const x of rows) {
      if (x.subject !== "media" && x.subject !== "character") continue;
      const k = `${x.subject}:${x.sid}:${x.at.slice(0, 16)}`;
      { const arr = byKey.get(k); if (arr) arr.push(x); else byKey.set(k, [x]); }
    }
    const charIds = [...new Set(rows.filter((x) => x.subject === "character").map((x) => x.sid))];
    const names = new Map<number, string>();
    if (charIds.length) for (const c of db.prepare(`SELECT id, name FROM character WHERE id IN (${charIds.map(() => "?").join(",")})`).all(...charIds) as { id: number; name: string }[]) names.set(c.id, c.name);
    for (const [k, xs] of byKey) {
      const x = xs[0];
      const day = localDay(x.at, tz);
      if (!inR(day)) continue;
      const overall = xs.find((y) => y.criterion == null);
      if (overall && overall.score != null && seenRating.has(`${x.subject}:${x.sid}:${overall.score}:${x.at.slice(0, 16)}`) && xs.length === 1) continue;
      const cat: TimelineCategory = x.subject === "character" ? "character" : "rating";
      if (!want(cat)) continue;
      const crit = xs.filter((y) => y.criterion != null);
      const parts: string[] = [];
      if (overall) parts.push(overall.score == null ? "overall rating cleared" : `overall ${overall.score}★${overall.context !== "update" ? ` (${overall.context})` : ""}`);
      if (crit.length) parts.push(`${plural(crit.length, "criterion score")} in the Rating Lab`);
      const mediaId = x.subject === "media" ? x.sid : undefined;
      if (mediaId) mediaIds.push(mediaId);
      out.push({ key: `rh:${k}`, day, at: x.at, precision: "time", category: cat, title: x.subject === "character" ? names.get(x.sid) ?? "A character" : "", detail: `Rating Lab: ${parts.join(", ")}`, href: x.subject === "character" ? `/characters/${x.sid}` : undefined, mediaId, basis: "recorded", labels: [], count: xs.length });
    }
  }

  // ---- 6. Awards, Hall of Fame, arena, tournaments -----------------------------------------
  if (want("award")) {
    for (const c of db.prepare(`SELECT id, name, year, finalized_at AS at FROM award_ceremony WHERE finalized_at BETWEEN ? AND ?`).all(lo, hi) as { id: number; name: string; year: number | null; at: string }[]) {
      const day = localDay(c.at, tz);
      if (inR(day)) out.push({ key: `award:${c.id}`, day, at: c.at, precision: "time", category: "award", title: c.name, detail: "Awards finalised", href: `/awards/${c.id}`, basis: "recorded", labels: [], count: 1 });
    }
    for (const h of db.prepare(`SELECT id, category, subject, subject_id AS sid, inducted_on AS d FROM hall_of_fame WHERE inducted_on BETWEEN ? AND ?`).all(lo, hi) as { id: number; category: string; subject: string; sid: number; d: string }[]) {
      const day = localDay(h.d, tz);
      if (!inR(day)) continue;
      if (h.subject === "media") mediaIds.push(h.sid);
      out.push({ key: `hall:${h.id}`, day, at: h.d.length > 10 ? h.d : noon(day), precision: h.d.length > 10 ? "time" : "day", category: "award", title: "", detail: `Inducted into the Hall of Fame (${h.category})`, href: "/hall", mediaId: h.subject === "media" ? h.sid : undefined, basis: "recorded", labels: h.subject !== "media" ? [h.subject] : [], count: 1 });
    }
  }
  if (want("arena")) {
    for (const a of db.prepare(`SELECT substr(created_at, 1, 10) AS d, MIN(created_at) AS at, COUNT(*) AS n FROM arena_match WHERE undone_at IS NULL AND created_at BETWEEN ? AND ? GROUP BY d`).all(lo, hi) as { d: string; at: string; n: number }[]) {
      const day = localDay(a.at, tz);
      if (inR(day)) out.push({ key: `arena:${a.d}`, day, at: a.at, precision: "day", category: "arena", title: "Arena", detail: `${plural(a.n, "head-to-head pick")}`, href: "/arena", basis: "recorded", labels: [], count: a.n });
    }
  }
  if (want("tournament") && has(db, "tournament")) {
    for (const t of db.prepare(`SELECT id, name, completed_at AS at FROM tournament WHERE deleted_at IS NULL AND completed_at BETWEEN ? AND ?`).all(lo, hi) as { id: number; name: string; at: string }[]) {
      const day = localDay(t.at, tz);
      if (tournamentsSeen.has(t.id)) continue; // already shown from its history event
      if (inR(day)) out.push({ key: `tour:${t.id}`, day, at: t.at, precision: "time", category: "tournament", title: t.name, detail: "Tournament completed (results never change your ratings)", href: `/arena/tournaments/${t.id}`, basis: "recorded", labels: [], count: 1 });
    }
  }

  // ---- 7. Memories, moments, journal ------------------------------------------------------
  if (want("memory")) {
    for (const m of db.prepare(`SELECT id, title, kind, date_precision AS p, on_day AS d, created_at AS c FROM memory WHERE on_day IS NOT NULL AND on_day BETWEEN ? AND ?`).all(lo.slice(0, 10), hi) as { id: number; title: string; kind: string; p: string; d: string; c: string }[]) {
      const day = localDay(m.d, tz);
      if (!inR(day)) continue;
      const precision = (["day", "month", "year", "approximate"].includes(m.p) ? m.p : "approximate") as TimelineEntry["precision"];
      const enteredLater = (localDay(m.c, tz) ?? "") > addDays(day, 1);
      out.push({ key: `mem:${m.id}`, day, at: noon(day), precision, category: "memory", title: m.title, detail: `Memory${m.kind ? ` (${m.kind})` : ""}`, href: `/memories?m=${m.id}`, basis: enteredLater ? "retrospective" : "recorded", labels: [...(precision !== "day" ? [`${precision} date`] : []), ...(enteredLater ? [`written ${m.c.slice(0, 10)}`] : [])], count: 1 });
    }
  }
  if (want("moment")) {
    // A moment's title can give the story away: shown only when the Spoiler Shield rule (the same
    // visibleMask the Moments page uses) says it's within your progress.
    const rows = db.prepare(`SELECT id, media_id AS mediaId, episode_id AS episodeId, unit_id AS unitId, title, spoiler, favorite, created_at AS at FROM moment WHERE created_at BETWEEN ? AND ?`).all(lo, hi) as { id: number; mediaId: number; episodeId: number | null; unitId: number | null; title: string; spoiler: "none" | "auto" | "minor" | "major"; favorite: number; at: string }[];
    for (const m of rows) {
      const day = localDay(m.at, tz);
      if (!inR(day)) continue;
      const e: TimelineEntry = { key: `mo:${m.id}`, day, at: m.at, precision: "time", category: "moment", title: "", detail: "Saved a moment (hidden: beyond your progress)", mediaId: m.mediaId, basis: "recorded", labels: m.favorite ? ["favourite"] : [], count: 1 };
      pendingMoments.set(e, { id: m.id, mediaId: m.mediaId, episodeId: m.episodeId, unitId: m.unitId, title: m.title, spoiler: m.spoiler });
      out.push(e);
    }
  }
  if (want("journal") && has(db, "journal_entry")) {
    for (const j of db.prepare(`SELECT id, title, entry_date AS d, date_precision AS p, created_at AS c FROM journal_entry WHERE deleted_at IS NULL AND COALESCE(entry_date, created_at) BETWEEN ? AND ?`).all(lo.slice(0, 10), hi) as { id: number; title: string; d: string | null; p: string; c: string }[]) {
      const day = localDay(j.d ?? j.c, tz);
      if (!inR(day)) continue;
      const enteredLater = !!j.d && (localDay(j.c, tz) ?? "") > addDays(day, 1);
      const precision = (j.d ? (["day", "month", "year", "approximate"].includes(j.p) ? j.p : "approximate") : "time") as TimelineEntry["precision"];
      out.push({ key: `j:${j.id}`, day, at: j.d ? noon(day) : j.c, precision, category: "journal", title: j.title || "Journal entry", detail: "Journal", href: `/journal?entry=${j.id}`, basis: enteredLater ? "retrospective" : "recorded", labels: enteredLater ? [`written ${j.c.slice(0, 10)}`] : [], count: 1 });
    }
  }

  // ---- 8. Achievements, milestones, challenges ---------------------------------------------
  if (want("achievement")) {
    for (const g of db.prepare(`SELECT media_id AS mediaId, substr(done_at, 1, 10) AS d, MIN(done_at) AS at, COUNT(*) AS n, MAX(spoiler) AS sp, MIN(title) AS t FROM game_item WHERE done_at BETWEEN ? AND ? GROUP BY media_id, d`).all(lo, hi) as { mediaId: number; d: string; at: string; n: number; sp: number; t: string }[]) {
      const day = localDay(g.at, tz);
      if (!inR(day)) continue;
      mediaIds.push(g.mediaId);
      out.push({ key: `gi:${g.mediaId}:${g.d}`, day, at: g.at, precision: "time", category: "achievement", title: "", detail: g.n === 1 && !g.sp ? `Completed: ${g.t}` : `${plural(g.n, "objective/achievement")} completed`, mediaId: g.mediaId, basis: "recorded", labels: [], count: g.n });
    }
    for (const m of db.prepare(`SELECT id, media_id AS mediaId, title, spoiler, done_at AS at FROM milestone WHERE done_at BETWEEN ? AND ?`).all(lo, hi) as { id: number; mediaId: number; title: string; spoiler: number; at: string }[]) {
      const day = localDay(m.at, tz);
      if (!inR(day)) continue;
      mediaIds.push(m.mediaId);
      out.push({ key: `ms:${m.id}`, day, at: m.at, precision: "time", category: "achievement", title: "", detail: m.spoiler ? "Reached a milestone (spoiler, hidden here)" : `Milestone: ${m.title}`, mediaId: m.mediaId, basis: "recorded", labels: [], count: 1 });
    }
  }
  if (want("challenge")) {
    for (const g of db.prepare(`SELECT id, title, metric, target, completed_at AS at FROM goal WHERE completed_at BETWEEN ? AND ?`).all(lo, hi) as { id: number; title: string | null; metric: string; target: number; at: string }[]) {
      const day = localDay(g.at, tz);
      if (inR(day)) out.push({ key: `goal:${g.id}`, day, at: g.at, precision: "time", category: "challenge", title: g.title || `${g.target} ${g.metric}`, detail: "Challenge completed", href: "/challenges", basis: "recorded", labels: [], count: 1 });
    }
  }

  void mediaIds;
  return out.sort(byTime);
}

export interface Bucket {
  key: string;
  label: string;
  total: number;
  byCat: Partial<Record<TimelineCategory, number>>;
}

function bucketKey(day: string, unit: "day" | "month" | "year") {
  return unit === "day" ? day : unit === "month" ? day.slice(0, 7) : day.slice(0, 4);
}

export interface Coverage {
  /** The earliest dated personal record of any kind. Nothing earlier is known. */
  earliestRecorded: string | null;
  /** When change tracking (history_event) began recording; earlier changes were not kept. */
  changesTrackedSince: string | null;
  /** When Rating Lab history began (Sprint 04). */
  ratingHistorySince: string | null;
  /** Activity records with no valid date (never placed on the timeline). */
  undated: number;
}

export function coverage(db: DB = getDb(), tz = timeZoneOf(db)): Coverage {
  const led = ledger(db, tz);
  let earliest: string | null = null;
  let undated = 0;
  for (const e of led) {
    if (!e.day) {
      undated++;
      continue;
    }
    if (!earliest || e.day < earliest) earliest = e.day;
  }
  const h = has(db, "history_event") ? (db.prepare(`SELECT MIN(recorded_at) AS m FROM history_event`).get() as { m: string | null }).m : null;
  const rh = (db.prepare(`SELECT MIN(recorded_at) AS m FROM rating_history`).get() as { m: string | null }).m;
  return { earliestRecorded: earliest, changesTrackedSince: h ? localDay(h, tz) : null, ratingHistorySince: rh ? localDay(rh, tz) : null, undated };
}

export interface TimelineView {
  zoom: Zoom;
  anchor: string;
  range: Range | null;
  group: string;
  buckets: Bucket[];
  bucketUnit: "day" | "month" | "year";
  days: { day: string; entries: TimelineEntry[] }[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  counts: Partial<Record<TimelineCategory, number>>;
  byBasis: Partial<Record<TimelineBasis, number>>;
  coverage: Coverage;
  prev: string | null;
  next: string | null;
  today: string;
}

/** The Time Machine view: a histogram over the range and one page of entries, newest first. */
export function timeline(input: { zoom?: Zoom; anchor?: string; from?: string; to?: string; group?: string; page?: number; pageSize?: number } = {}, db: DB = getDb()): TimelineView {
  const tz = timeZoneOf(db);
  const today = todayIn(tz);
  const zoom: Zoom = ZOOMS.includes(input.zoom as Zoom) ? (input.zoom as Zoom) : "month";
  const anchor = validDay(input.anchor) ? input.anchor! : today;
  const range = rangeFor(zoom, anchor, { from: input.from, to: input.to });
  const group = CATEGORY_GROUPS.find((g) => g.key === input.group) ?? CATEGORY_GROUPS[0];
  // Build everything cheaply, but resolve titles and spoiler checks only for the page shown.
  const entries = buildEntries({ range, cats: group.cats, tz }, db);
  const span = range ? (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 : Infinity;
  const bucketUnit: TimelineView["bucketUnit"] = span <= 62 ? "day" : span <= 366 * 3 ? "month" : "year";
  const bmap = new Map<string, Bucket>();
  const counts: TimelineView["counts"] = {};
  const byBasis: TimelineView["byBasis"] = {};
  for (const e of entries) {
    const k = bucketKey(e.day, bucketUnit);
    const b = bmap.get(k) ?? { key: k, label: k, total: 0, byCat: {} };
    b.total += e.count;
    b.byCat[e.category] = (b.byCat[e.category] ?? 0) + e.count;
    bmap.set(k, b);
    counts[e.category] = (counts[e.category] ?? 0) + 1;
    byBasis[e.basis] = (byBasis[e.basis] ?? 0) + 1;
  }
  // Fill empty buckets so quiet periods are visible (empty = nothing recorded, not "nothing happened").
  const buckets: Bucket[] = [];
  if (range && bucketUnit === "day") for (let d = range.from; d <= range.to; d = addDays(d, 1)) buckets.push(bmap.get(d) ?? { key: d, label: d, total: 0, byCat: {} });
  else if (range && bucketUnit === "month") {
    for (let d = `${range.from.slice(0, 7)}-01`; d <= range.to; d = stepAnchor("month", d, 1)) buckets.push(bmap.get(d.slice(0, 7)) ?? { key: d.slice(0, 7), label: d.slice(0, 7), total: 0, byCat: {} });
  } else {
    const keys = [...bmap.keys()].sort();
    if (keys.length) for (let y = Number(keys[0]); y <= Number(keys[keys.length - 1]); y++) buckets.push(bmap.get(String(y)) ?? { key: String(y), label: String(y), total: 0, byCat: {} });
  }
  const pageSize = Math.max(10, Math.min(200, input.pageSize ?? 60));
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  const page = Math.max(1, Math.min(pages, input.page ?? 1));
  const slice = finalize(entries.slice((page - 1) * pageSize, page * pageSize), db);
  const days: TimelineView["days"] = [];
  for (const e of slice) {
    const last = days[days.length - 1];
    if (last && last.day === e.day) last.entries.push(e);
    else days.push({ day: e.day, entries: [e] });
  }
  const stepable = zoom !== "custom" && zoom !== "lifetime";
  return {
    zoom, anchor, range, group: group.key, buckets, bucketUnit, days, total: entries.length, page, pageSize, pages, counts, byBasis,
    coverage: coverage(db, tz),
    prev: stepable ? stepAnchor(zoom, anchor, -1) : null,
    next: stepable && range && range.to < today ? stepAnchor(zoom, anchor, 1) : null,
    today,
  };
}
