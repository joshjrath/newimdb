import { getDb, type DB } from "../../db";
import type { MediaType } from "../../domain/types";
import { mediaHref } from "../../domain/links";
import { getEstimate, unitDuration } from "../../intel/planner/duration";
import type { Duration } from "../../intel/contracts";
import { authorizedBridgeRecords } from "./permissions";

/**
 * Leisure availability from Ash HQ (Workflow F). Only ACTIVELY AUTHORISED copies are used (scope
 * granted right now, connection active): revoking life.leisure_windows.read stops their influence on
 * the very next call. Windows are also dropped when stale: past their valid_until, a dated window in
 * the past, or not refreshed by Ash HQ for STALE_DAYS.
 *
 * Nothing here writes anything: windows only shape optional suggestions. No calendar entry, plan,
 * queue item, goal or notification is ever created from them.
 */
export const STALE_DAYS = 14;

export interface LeisureWindow {
  id: string;
  origin: string;
  provenance: "live" | "mock";
  weekday: number | null;
  date: string | null;
  start: string;
  end: string;
  tz: string;
  note: string | null;
  validUntil: string | null;
  receivedAt: string;
  /** The next (or current) occurrence, as UTC instants. */
  startsAt: string;
  endsAt: string;
  minutes: number;
  activeNow: boolean;
  /** Minutes left if active now, else the whole window (after Ash HQ time constraints). */
  usableMinutes: number;
}

type RawWindow = { weekday?: number | null; date?: string | null; start: string; end: string; tz: string; note?: string; valid_until?: string };
type Constraint = { kind: "no_sessions_after" | "no_sessions_before" | "max_session_minutes" | "quiet_day"; time?: string; minutes?: number; weekday?: number; tz: string; valid_until?: string };

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
function parts(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), wd: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
const offset = (ms: number, tz: string) => {
  const p = parts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
};
/** UTC instant of a local wall-clock time on a local date in `tz` (DST-safe to the minute). */
export function zonedToUtc(y: number, m: number, d: number, minutes: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  let t = guess - offset(guess, tz);
  t = guess - offset(t, tz);
  return t;
}
const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

function constraints(db: DB, nowMs: number): Constraint[] {
  return authorizedBridgeRecords<Constraint>("time_constraint", db)
    .map((r) => r.data)
    .filter((c) => !c.valid_until || Date.parse(c.valid_until) > nowMs);
}

/** Authorised, non-stale leisure windows with their next occurrence (within 7 days), soonest first. */
export function activeLeisureWindows(now: Date = new Date(), db: DB = getDb()): LeisureWindow[] {
  const nowMs = now.getTime();
  const cons = constraints(db, nowMs);
  const out: LeisureWindow[] = [];
  for (const r of authorizedBridgeRecords<RawWindow>("leisure_window", db)) {
    const w = r.data;
    if (!validTz(w.tz)) continue;
    if (w.valid_until && Date.parse(w.valid_until) <= nowMs) continue; // stale: past valid-until
    if (!w.valid_until && Date.parse(r.updatedAt) < nowMs - STALE_DAYS * 86_400_000) continue; // stale: not refreshed
    const today = parts(nowMs, w.tz);
    for (let i = 0; i <= 7; i++) {
      const base = new Date(Date.UTC(today.y, today.m - 1, today.d + i, 12));
      const y = base.getUTCFullYear(), m = base.getUTCMonth() + 1, d = base.getUTCDate(), wd = base.getUTCDay();
      const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (w.date && w.date !== iso) continue;
      if (!w.date && w.weekday != null && w.weekday !== wd) continue;
      if (cons.some((c) => c.kind === "quiet_day" && c.weekday === wd)) continue;
      let sMin = toMin(w.start), eMin = toMin(w.end);
      if (eMin <= sMin) eMin += 24 * 60; // crosses midnight
      for (const c of cons) {
        if (c.kind === "no_sessions_after" && c.time) eMin = Math.min(eMin, toMin(c.time) <= sMin ? toMin(c.time) + 24 * 60 : toMin(c.time));
        if (c.kind === "no_sessions_before" && c.time) sMin = Math.max(sMin, toMin(c.time));
      }
      if (eMin <= sMin) continue;
      const startsAt = zonedToUtc(y, m, d, sMin, w.tz);
      const endsAt = zonedToUtc(y, m, d, eMin, w.tz);
      if (endsAt <= nowMs) continue;
      const activeNow = startsAt <= nowMs;
      const full = Math.round((endsAt - startsAt) / 60_000);
      const cap = cons.find((c) => c.kind === "max_session_minutes" && c.minutes)?.minutes ?? Infinity;
      const usable = Math.min(cap, activeNow ? Math.round((endsAt - nowMs) / 60_000) : full);
      out.push({ id: r.originId, origin: r.originApp, provenance: r.provenance, weekday: w.weekday ?? null, date: w.date ?? null, start: w.start, end: w.end, tz: w.tz, note: w.note ?? null, validUntil: w.valid_until ?? null, receivedAt: r.receivedAt, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(), minutes: full, activeNow, usableMinutes: usable });
      break;
    }
  }
  return out.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export interface LeisureHint {
  window: LeisureWindow;
  /** "short": under 90 minutes → an episode; "long": 90+ → a film. */
  size: "short" | "long";
  suggestion: { mediaId: number; title: string; type: MediaType; what: string; duration: Duration; href: string } | null;
  note: string;
  /** Always true: a hint never creates a calendar entry or any other record. */
  suggestionOnly: true;
}

type Row = { id: number; type: MediaType; title: string; runtimeMin: number | null; inProgress: number; queued: number; qpos: number | null };

/**
 * One optional suggestion for the next authorised leisure window in the coming 24 hours: a short
 * window suggests the next episode of something you're watching or have queued; a long one a film
 * from your queue. Uses only lengths on record or your own estimates (labelled).
 */
export function leisureHint(now: Date = new Date(), db: DB = getDb()): LeisureHint | null {
  const w = activeLeisureWindows(now, db).find((x) => Date.parse(x.startsAt) - now.getTime() <= 24 * 3_600_000);
  if (!w || w.usableMinutes < 10) return null;
  const size: LeisureHint["size"] = w.usableMinutes >= 90 ? "long" : "short";
  const rows = db.prepare(`
    SELECT m.id, m.type, m.title, m.runtime_min AS runtimeMin, (r.status = 'watching') AS inProgress, (q.id IS NOT NULL) AS queued, q.position AS qpos
    FROM media m LEFT JOIN review r ON r.media_id = m.id LEFT JOIN queue_item q ON q.media_id = m.id AND q.space_id IS NULL
    WHERE (r.status = 'watching' OR q.id IS NOT NULL) AND (r.status IS NULL OR r.status NOT IN ('completed','dropped') OR m.type = 'movie' AND q.id IS NOT NULL)
    ORDER BY inProgress DESC, CASE q.lane WHEN 'up_next' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, q.position LIMIT 200`).all() as Row[];
  const fits = (r: Row) => {
    const d = unitDuration(r, getEstimate(r.id, db));
    return d.minutes != null && d.minutes <= w.usableMinutes ? d : null;
  };
  const nextEp = (id: number) => db.prepare(`SELECT s.label seg, e.number FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND COALESCE(a.state, 'unwatched') = 'unwatched' AND (e.air_date IS NULL OR e.air_date <= ?) ORDER BY s.position, e.number LIMIT 1`).get(id, now.toISOString().slice(0, 10)) as { seg: string; number: number } | undefined;
  const episodic = rows.filter((r) => r.type === "tv" || r.type === "anime");
  const films = rows.filter((r) => r.type === "movie");
  let pick: LeisureHint["suggestion"] = null;
  const tryEpisode = () => {
    for (const r of episodic) {
      const d = fits(r);
      const ep = nextEp(r.id);
      if (d && ep) return { mediaId: r.id, title: r.title, type: r.type, what: `Next episode (${ep.seg} E${ep.number})`, duration: d, href: mediaHref(r) };
    }
    return null;
  };
  const tryFilm = () => {
    for (const r of films) {
      const d = fits(r);
      if (d) return { mediaId: r.id, title: r.title, type: r.type, what: "A film from your queue", duration: d, href: mediaHref(r) };
    }
    return null;
  };
  pick = size === "long" ? (tryFilm() ?? tryEpisode()) : (tryEpisode() ?? tryFilm());
  const when = w.activeNow ? "now" : `from ${w.start} (${w.tz})`;
  const src = w.provenance === "mock" ? "a synthetic Ash HQ counterpart (mock)" : "Ash HQ";
  const note = pick
    ? `${src} says you're free ${when} for about ${w.usableMinutes} min: ${size === "long" ? "room for a film" : "a short window, so an episode"}. A suggestion only; nothing is added to your calendar.`
    : `${src} says you're free ${when} for about ${w.usableMinutes} min, but nothing in your queue has a length that fits.`;
  return { window: w, size, suggestion: pick, note, suggestionOnly: true };
}
