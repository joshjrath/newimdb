import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";

/**
 * Your availability, for the planner: working hours (never planned over), leisure windows per
 * weekday (when plans may go), and what is already on your calendar that day (confirmed plans use
 * up time). Stored as app settings with keys prefixed `planner.`; nothing is assumed when you
 * haven't set them (then the planner uses its per-mode budget, minus plans already on that day).
 */
export interface Window { start: string; end: string }
export interface Availability {
  /** Weekdays you work, 0 = Sunday … 6 = Saturday. */
  workDays: number[];
  work: Window | null;
  /** Leisure windows by weekday (0–6). A weekday with no entry has no leisure window set. */
  leisure: Record<string, Window[]>;
  /** The planner may suggest at most this much per day (minutes), if set. */
  dailyCapMin: number | null;
  /** True once you've saved anything here. */
  configured: boolean;
}

const KEY = "planner.availability";
const EMPTY: Availability = { workDays: [], work: null, leisure: {}, dailyCapMin: null, configured: false };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function getAvailability(db: DB = getDb()): Availability {
  const v = (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(KEY) as { value: string } | undefined)?.value;
  if (!v) return { ...EMPTY };
  try {
    const a = JSON.parse(v) as Partial<Availability>;
    return { workDays: a.workDays ?? [], work: a.work ?? null, leisure: a.leisure ?? {}, dailyCapMin: a.dailyCapMin ?? null, configured: true };
  } catch {
    return { ...EMPTY };
  }
}

const validWindow = (w: Window) => HHMM.test(w.start) && HHMM.test(w.end) && toMin(w.end) > toMin(w.start);

export function setAvailability(patch: Partial<Omit<Availability, "configured">>, db: DB = getDb()): { before: Availability; after: Availability } {
  const before = getAvailability(db);
  const next: Availability = { ...before, ...patch, configured: true };
  if (next.work && !validWindow(next.work)) throw new RepoError("invalid", "Working hours need a start before the end (HH:MM).");
  if (next.workDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new RepoError("invalid", "Weekdays are 0 (Sunday) to 6 (Saturday).");
  for (const [k, ws] of Object.entries(next.leisure)) {
    if (!/^[0-6]$/.test(k)) throw new RepoError("invalid", "Leisure windows are set per weekday, 0–6.");
    if (ws.length > 4 || ws.some((w) => !validWindow(w))) throw new RepoError("invalid", "Each leisure window needs a start before its end (HH:MM), up to 4 a day.");
  }
  if (next.dailyCapMin != null && (next.dailyCapMin < 15 || next.dailyCapMin > 24 * 60)) throw new RepoError("invalid", "A daily limit is between 15 minutes and 24 hours.");
  const { configured: _c, ...store } = next;
  void _c;
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, JSON.stringify(store), new Date().toISOString());
  return { before, after: getAvailability(db) };
}

/** Put a previous availability back (undo). `null` = never set. */
export function restoreAvailability(before: Availability | null, db: DB = getDb()) {
  if (!before || !before.configured) db.prepare(`DELETE FROM app_setting WHERE key = ?`).run(KEY);
  else setAvailability(before, db);
  return getAvailability(db);
}

export interface Busy { title: string; start: number; end: number; planId: number; mediaId: number | null }
export interface DayCapacity {
  day: string;
  /** Minutes still free for plans that day (after confirmed plans and the clock, within your windows). */
  freeMin: number;
  /** First free start time inside a leisure window, if windows are set. */
  firstFree: string | null;
  /** Confirmed plans that day: timed ones block their time; untimed ones count their duration. */
  plannedMin: number;
  plannedMediaIds: Set<number>;
  busy: Busy[];
  /** Why less time is available (shown as notes). */
  reasons: string[];
}

/**
 * What's left of a day. `budget` is the mode's per-day minutes; with leisure windows set, the
 * windows (minus timed plans, minus time already past when the day is today) are the limit.
 */
export function dayCapacity(day: string, budget: number, opts: { today: string; nowMin?: number | null; ignoreSpace?: boolean } , db: DB = getDb()): DayCapacity {
  const a = getAvailability(db);
  const plans = db
    .prepare(`SELECT id, media_id, title, start_time, duration_min FROM plan_event WHERE starts_on = ? AND done_at IS NULL ORDER BY start_time IS NULL, start_time`)
    .all(day) as { id: number; media_id: number | null; title: string; start_time: string | null; duration_min: number | null }[];
  const busy: Busy[] = plans.filter((p) => p.start_time).map((p) => ({ title: p.title, start: toMin(p.start_time!), end: toMin(p.start_time!) + (p.duration_min ?? 60), planId: p.id, mediaId: p.media_id }));
  const untimed = plans.filter((p) => !p.start_time).reduce((s, p) => s + (p.duration_min ?? 0), 0);
  const plannedMin = plans.reduce((s, p) => s + (p.duration_min ?? (p.start_time ? 60 : 0)), 0);
  const reasons: string[] = [];
  const wd = String(new Date(`${day}T12:00:00Z`).getUTCDay());
  const windows = a.leisure[wd];
  let free: number;
  let firstFree: string | null = null;
  if (a.configured && windows?.length) {
    // Free time inside each window, minus timed plans, minus time already gone today.
    const after = day === opts.today && opts.nowMin != null ? opts.nowMin : 0;
    const segs: [number, number][] = [];
    for (const w of windows) {
      let s = Math.max(toMin(w.start), after);
      const e = toMin(w.end);
      const inside = busy.filter((b) => b.end > s && b.start < e).sort((x, y) => x.start - y.start);
      for (const b of inside) {
        if (b.start > s) segs.push([s, Math.min(b.start, e)]);
        s = Math.max(s, b.end);
      }
      if (e > s) segs.push([s, e]);
    }
    free = segs.reduce((n, [s, e]) => n + (e - s), 0) - untimed;
    firstFree = segs.length ? fromMin(segs[0][0]) : null;
    if (after && windows.some((w) => toMin(w.start) < after)) reasons.push(`Part of today's leisure time has already passed.`);
    free = Math.min(free, budget);
  } else {
    free = budget - plannedMin;
    if (a.configured && a.workDays.includes(Number(wd)) && a.work && !windows?.length && day === opts.today && opts.nowMin != null && opts.nowMin < toMin(a.work.end)) {
      reasons.push(`You're working until ${a.work.end}.`);
    }
  }
  if (a.dailyCapMin != null) free = Math.min(free, a.dailyCapMin - plannedMin);
  if (plannedMin > 0) reasons.push(`${plans.length} plan${plans.length === 1 ? "" : "s"} already on ${day} (${plannedMin} min).`);
  return { day, freeMin: Math.max(0, Math.floor(free)), firstFree, plannedMin, plannedMediaIds: new Set(plans.map((p) => p.media_id).filter((x): x is number => x != null)), busy, reasons };
}

export interface Conflict { reason: string; with?: { planId: number; title: string; at: string } }

/** Would a plan at this time clash with working hours or another timed plan? */
export function conflictFor(day: string, startTime: string | null, minutes: number | null, db: DB = getDb()): Conflict | null {
  if (!startTime) return null;
  const a = getAvailability(db);
  const s = toMin(startTime);
  const e = s + (minutes ?? 60);
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (a.work && a.workDays.includes(wd) && s < toMin(a.work.end) && e > toMin(a.work.start)) return { reason: `during your working hours (${a.work.start}–${a.work.end})` };
  const cap = dayCapacity(day, 24 * 60, { today: "" }, db);
  const clash = cap.busy.find((b) => b.start < e && b.end > s);
  if (clash) return { reason: `overlaps “${clash.title}” at ${fromMin(clash.start)}`, with: { planId: clash.planId, title: clash.title, at: fromMin(clash.start) } };
  return null;
}
