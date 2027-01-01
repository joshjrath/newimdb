import { getDb, type DB } from "../../db";
import type { MediaType } from "../../domain/types";
import { mediaHref } from "../../domain/links";
import { LANE_LABEL, type Lane } from "../../repo/eco/queue";
import { timeZoneOf } from "../../analytics/ledger";
import { addDays, todayIn } from "../../analytics/time";
import type { Duration, Evidence, PlanMode, PlanOptions, PlanStep, PlanSuggestion, TitleCard } from "../contracts";
import { formatMinutes, getEstimate, labelled, remainingByEstimate, unitDuration, type Estimate } from "./duration";
import { hhmm, nextSlot } from "../together/slots";
import { dayCapacity, fromMin, getAvailability, toMin } from "./availability";
import { leisureHint, type LeisureHint } from "../../s5/bridge/leisure";

/** Minutes past local midnight now, in the library's time zone. */
function nowMinutes(tz: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz || "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    return h * 60 + m;
  } catch {
    return new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  }
}

/**
 * The intelligent planner. It reads your queue, what you're in the middle of, your calendar and
 * (for Together) the space's shared progress, and proposes realistic steps such as "2 episodes,
 * then a film". It never writes: a suggestion only reaches the calendar when you approve it
 * (see approve.ts), and then exactly once.
 *
 * Time is only ever claimed from a labelled Duration (verified / your estimate / assumed screen
 * length). Games and reading without your own estimate are never said to "fit": they appear as
 * an open session with "no length on record".
 */

export interface LifePlanStep extends PlanStep {
  /** Local calendar day this step is suggested for (null = not schedulable, e.g. a month-only release date). */
  on: string | null;
  startTime: string | null;
  /** Calendar kind the plan would be saved as. */
  kind: "watch" | "play" | "read" | "together";
  spaceId: number | null;
}
export interface LifePlan extends PlanSuggestion {
  steps: LifePlanStep[];
  /** The days the plan covers (local). */
  range: { from: string; to: string };
  /** Plain statement of what the plan is based on. */
  basis: string;
  /** Sprint 05 (bridge): an optional hint from AUTHORISED Ash HQ leisure windows. Never written anywhere. */
  ecosystem?: LeisureHint;
}

type Source = "queue" | "active" | "backlog" | "space" | "franchise" | "catch-up";
interface Unit {
  id: number;
  seg: string;
  label: string;
}
interface Cand {
  id: number;
  type: MediaType;
  title: string;
  year: number | null;
  posterUrl: string | null;
  runtimeMin: number | null;
  score: number;
  why: Evidence[];
  line: string;
  /** Remaining countable units (episodes, chapters/issues), in order; empty for films/games/books. */
  units: Unit[];
  unitDur: Duration;
  /** For a film: whether it's still to do. For games/books: remaining by your estimate. */
  whole: Duration | null;
  /** Done (no further steps). */
  done: boolean;
  sequentialIndex?: number;
}

const VERB: Record<MediaType, "watch" | "play" | "read"> = { movie: "watch", tv: "watch", anime: "watch", game: "play", book: "read", manga: "read", comic: "read" };
const UNIT_NAME: Partial<Record<MediaType, [string, string]>> = { tv: ["episode", "episodes"], anime: ["episode", "episodes"], manga: ["chapter", "chapters"], comic: ["issue", "issues"] };

interface ModeShape {
  days: number;
  perDay: number;
  stepsPerDay: number;
  maxUnits: number;
  pool: "personal" | "backlog" | "space" | "franchise" | "catch-up";
}
const SHAPE: Record<PlanMode, ModeShape> = {
  tonight: { days: 1, perDay: 180, stepsPerDay: 3, maxUnits: 4, pool: "personal" },
  "short-break": { days: 1, perDay: 30, stepsPerDay: 1, maxUnits: 2, pool: "personal" },
  "long-session": { days: 1, perDay: 300, stepsPerDay: 2, maxUnits: 12, pool: "personal" },
  weekend: { days: 2, perDay: 240, stepsPerDay: 3, maxUnits: 4, pool: "personal" },
  week: { days: 7, perDay: 90, stepsPerDay: 2, maxUnits: 3, pool: "personal" },
  month: { days: 30, perDay: 60, stepsPerDay: 1, maxUnits: 2, pool: "personal" },
  vacation: { days: 7, perDay: 240, stepsPerDay: 3, maxUnits: 5, pool: "personal" },
  backlog: { days: 14, perDay: 90, stepsPerDay: 2, maxUnits: 3, pool: "backlog" },
  together: { days: 1, perDay: 150, stepsPerDay: 2, maxUnits: 3, pool: "space" },
  franchise: { days: 30, perDay: 120, stepsPerDay: 2, maxUnits: 4, pool: "franchise" },
  "catch-up": { days: 30, perDay: 120, stepsPerDay: 2, maxUnits: 6, pool: "catch-up" },
};

const card = (c: Cand): TitleCard => ({ key: `media:${c.id}`, mediaId: c.id, type: c.type, title: c.title, year: c.year, posterUrl: c.posterUrl, href: mediaHref({ id: c.id, type: c.type, title: c.title }), origin: "library", line: c.line });
const isDay = (s: string | undefined) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

// ---- loading candidates -----------------------------------------------------------------------

interface MediaRow {
  id: number;
  type: MediaType;
  title: string;
  year: number | null;
  posterUrl: string | null;
  runtimeMin: number | null;
  status: string | null;
  last: string | null;
}
const MEDIA_SQL = `SELECT m.id, m.type, m.title, m.year, m.poster_url AS posterUrl, m.runtime_min AS runtimeMin, r.status, r.last_watched_at AS last FROM media m LEFT JOIN review r ON r.media_id = m.id`;

function episodesLeft(db: DB, mediaId: number, today: string, spaceId: number | null): { left: Unit[]; total: number; done: number } {
  const rows = db
    .prepare(
      spaceId == null
        ? `SELECT e.id, e.number, s.label seg, COALESCE(a.state, 'unwatched') st FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND (e.air_date IS NULL OR e.air_date <= ?) ORDER BY s.position, e.number`
        : `SELECT e.id, e.number, s.label seg, CASE WHEN se.episode_id IS NULL THEN 'unwatched' ELSE 'watched' END st FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN shared_episode se ON se.episode_id = e.id AND se.space_id = ? WHERE s.media_id = ? AND (e.air_date IS NULL OR e.air_date <= ?) ORDER BY s.position, e.number`,
    )
    .all(...(spaceId == null ? [mediaId, today] : [spaceId, mediaId, today])) as { id: number; number: number; seg: string; st: string }[];
  const left = rows.filter((r) => r.st === "unwatched").map((r) => ({ id: r.id, seg: r.seg, label: `E${r.number}` }));
  return { left, total: rows.length, done: rows.filter((r) => r.st === "watched").length };
}
function unitsLeft(db: DB, mediaId: number, spaceId: number | null): { left: Unit[]; total: number; done: number } {
  const rows = db
    .prepare(
      spaceId == null
        ? `SELECT u.id, u.number, COALESCE(k.state, 'unread') st FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ? AND u.kind IN ('chapter','issue') ORDER BY u.sort_key`
        : `SELECT u.id, u.number, CASE WHEN su.unit_id IS NULL THEN 'unread' ELSE 'read' END st FROM reading_unit u LEFT JOIN shared_unit su ON su.unit_id = u.id AND su.space_id = ? WHERE u.media_id = ? AND u.kind IN ('chapter','issue') ORDER BY u.sort_key`,
    )
    .all(...(spaceId == null ? [mediaId] : [spaceId, mediaId])) as { id: number; number: string; st: string }[];
  return { left: rows.filter((r) => r.st === "unread").map((r) => ({ id: r.id, seg: "", label: r.number })), total: rows.length, done: rows.filter((r) => r.st === "read").length };
}

function buildCand(db: DB, m: MediaRow, today: string, spaceId: number | null, score: number, why: Evidence[]): Cand {
  const est: Estimate | null = getEstimate(m.id, db);
  const unitDur = unitDuration(m, est);
  const c: Cand = { id: m.id, type: m.type, title: m.title, year: m.year, posterUrl: m.posterUrl, runtimeMin: m.runtimeMin, score, why: [...why], line: "", units: [], unitDur, whole: null, done: false };
  const together = spaceId == null ? "" : " together";
  if (m.type === "tv" || m.type === "anime") {
    const e = episodesLeft(db, m.id, today, spaceId);
    c.units = e.left;
    c.line = e.total ? `${e.done} of ${e.total} aired episodes watched${together}` : "No episode list yet";
    c.done = e.left.length === 0;
    if (e.total && e.left.length && e.left.length <= 3) (c.score += 15), c.why.push({ text: `Only ${e.left.length} aired episode${e.left.length === 1 ? "" : "s"} left${together}` });
  } else if (m.type === "manga" || m.type === "comic") {
    const u = unitsLeft(db, m.id, spaceId);
    c.units = u.left;
    c.line = u.total ? `${u.done} of ${u.total} ${UNIT_NAME[m.type]![1]} read${together}` : "No chapter list yet";
    if (!u.total) c.whole = remainingByEstimate(m.type, est, null);
    c.done = u.total > 0 && u.left.length === 0;
  } else if (m.type === "movie") {
    c.whole = unitDur;
    c.line = m.status === "completed" ? "Seen before (a rewatch)" : "Not seen yet";
  } else {
    const run = db.prepare(`SELECT percent, position, position_unit FROM run WHERE media_id = ? AND outcome IN ('active','paused') ORDER BY number DESC LIMIT 1`).get(m.id) as { percent: number | null; position: number | null; position_unit: string | null } | undefined;
    const pages = m.type === "book" ? ((db.prepare(`SELECT page_count FROM media_detail WHERE media_id = ?`).get(m.id) as { page_count: number | null } | undefined)?.page_count ?? null) : null;
    const at = run?.position_unit === "page" ? run.position : null;
    c.whole = remainingByEstimate(m.type, est, run?.percent ?? null, { total: pages, at });
    c.line = run?.percent != null ? `${Math.round(run.percent)}% done` : at != null && pages ? `Page ${at} of ${pages}` : run ? "In progress" : "Not started";
  }
  return c;
}

function personalPool(db: DB, today: string, backlog: boolean): Cand[] {
  const out = new Map<number, Cand>();
  const add = (m: MediaRow, score: number, why: Evidence[]) => {
    const prev = out.get(m.id);
    if (prev) {
      prev.score = Math.max(prev.score, score) + 5;
      prev.why.push(...why);
      return;
    }
    const c = buildCand(db, m, today, null, score, why);
    if (!c.done) out.set(m.id, c);
  };
  const laneScore: Record<Lane, number> = { up_next: 40, high: 30, normal: 15, someday: 5 };
  const queued = db.prepare(`${MEDIA_SQL} JOIN queue_item q ON q.media_id = m.id AND q.space_id IS NULL ORDER BY CASE q.lane WHEN 'up_next' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, q.position`).all() as (MediaRow & { lane?: Lane })[];
  const lanes = new Map((db.prepare(`SELECT media_id, lane, position FROM queue_item WHERE space_id IS NULL`).all() as { media_id: number; lane: Lane; position: number }[]).map((r) => [r.media_id, r]));
  for (const m of queued) {
    const l = lanes.get(m.id)!;
    add(m, laneScore[l.lane] - Math.min(10, l.position), [{ text: `In your queue: ${LANE_LABEL[l.lane]}`, href: "/queue" }]);
  }
  const daysSince = (iso: string | null) => (iso ? Math.floor((Date.parse(`${today}T12:00:00Z`) - Date.parse(iso)) / 86_400_000) : null);
  for (const m of db.prepare(`${MEDIA_SQL} WHERE r.status = 'watching' ORDER BY r.last_watched_at DESC LIMIT 60`).all() as MediaRow[]) {
    const d = daysSince(m.last);
    const why: Evidence[] = [{ text: "You're in the middle of it" }];
    if (d != null && d > 30) why.push({ text: `Last activity ${d} days ago` });
    add(m, 25 - Math.min(10, Math.floor((d ?? 60) / 14)), why);
  }
  if (backlog) {
    for (const m of db.prepare(`${MEDIA_SQL} WHERE r.status = 'plan' ORDER BY m.created_at LIMIT 80`).all() as (MediaRow & { created?: string })[]) add(m, 10, [{ text: "On your plan-to list" }]);
    for (const m of db.prepare(`${MEDIA_SQL} WHERE r.status = 'on_hold' ORDER BY r.last_watched_at LIMIT 30`).all() as MediaRow[]) add(m, 12, [{ text: "On hold" }]);
  }
  return [...out.values()];
}

function spacePool(db: DB, spaceId: number, today: string): Cand[] {
  const rows = db.prepare(`${MEDIA_SQL} JOIN space_item si ON si.media_id = m.id AND si.space_id = ? WHERE si.list IN ('active','watchlist') ORDER BY si.list = 'active' DESC, si.position`).all(spaceId) as MediaRow[];
  const lists = new Map((db.prepare(`SELECT media_id, list FROM space_item WHERE space_id = ?`).all(spaceId) as { media_id: number; list: string }[]).map((r) => [r.media_id, r.list]));
  const queued = db.prepare(`${MEDIA_SQL} JOIN queue_item q ON q.media_id = m.id AND q.space_id = ? ORDER BY q.position`).all(spaceId) as MediaRow[];
  const out = new Map<number, Cand>();
  rows.forEach((m, i) => {
    const active = lists.get(m.id) === "active";
    const c = buildCand(db, m, today, spaceId, (active ? 40 : 20) - Math.min(10, i), [{ text: active ? "In progress together" : "Planned together" }]);
    if (!c.done) out.set(m.id, c);
  });
  queued.forEach((m, i) => {
    if (out.has(m.id)) return void (out.get(m.id)!.score += 5);
    const c = buildCand(db, m, today, spaceId, 18 - Math.min(10, i), [{ text: "In the shared queue" }]);
    if (!c.done) out.set(m.id, c);
  });
  return [...out.values()];
}

function franchisePool(db: DB, franchiseId: number, today: string): { name: string; cands: Cand[] } | null {
  const f = db.prepare(`SELECT name FROM franchise WHERE id = ?`).get(franchiseId) as { name: string } | undefined;
  if (!f) return null;
  const rows = db.prepare(`${MEDIA_SQL} JOIN franchise_member fm ON fm.media_id = m.id AND fm.franchise_id = ? ORDER BY fm.order_position IS NULL, fm.order_position, m.year IS NULL, m.year, m.title`).all(franchiseId) as MediaRow[];
  const cands: Cand[] = [];
  rows.forEach((m, i) => {
    if (m.status === "completed" || m.status === "dropped") return;
    const c = buildCand(db, m, today, null, 100 - i, [{ text: `Part of ${f.name}, in its saved order`, href: `/franchises/${franchiseId}` }]);
    c.sequentialIndex = i;
    if (!c.done) cands.push(c);
  });
  return { name: f.name, cands };
}

// ---- allocation -------------------------------------------------------------------------------

function rangeLabel(c: Cand, from: number, to: number): string {
  const a = c.units[from];
  const b = c.units[to];
  const names = UNIT_NAME[c.type]!;
  const n = to - from + 1;
  if (c.type === "tv" || c.type === "anime") {
    if (a.seg === b.seg) return `${n} ${n === 1 ? names[0] : names[1]}: ${a.seg} · ${a.label}${n > 1 ? `–${b.label}` : ""}`;
    return `${n} ${names[1]}: ${a.seg} · ${a.label} – ${b.seg} · ${b.label}`;
  }
  return `${n} ${n === 1 ? names[0] : names[1]}: ${c.type === "comic" ? "#" : "Ch. "}${a.label}${n > 1 ? `–${b.label}` : ""}`;
}

interface Alloc {
  what: string;
  duration: Duration;
  minutes: number; // budget consumed (0 for unknown)
  why: Evidence[];
  finishes: boolean;
}

/** Take the next piece of a candidate that fits `cap` minutes. Mutates the candidate's remaining state. */
function take(c: Cand, cap: number, maxUnits: number, allowUnknown: boolean): Alloc | null {
  if (c.done) return null;
  if (c.units.length) {
    const per = c.unitDur.minutes;
    if (per == null) {
      if (!allowUnknown) return null;
      // Chapters with no time estimate: suggest where to pick up, never how long it takes.
      const n = Math.min(c.units.length, maxUnits);
      const what = `Pick up at ${rangeLabel(c, 0, 0).split(": ")[1]} (${c.units.length} ${UNIT_NAME[c.type]![1]} left)`;
      c.units = c.units.slice(n);
      c.done = true; // one open reading session per plan
      return { what, duration: labelled(null, "unknown"), minutes: 0, why: [], finishes: false };
    }
    let n = Math.min(c.units.length, maxUnits, Math.floor(cap / per));
    // Finishing is worth a little extra: allow up to two more units when that completes it.
    if (c.units.length - n <= 2 && c.units.length * per <= cap) n = c.units.length;
    if (n < 1) return null;
    const what = rangeLabel(c, 0, n - 1);
    const finishes = n === c.units.length;
    c.units = c.units.slice(n);
    if (!c.units.length) c.done = true;
    const d = labelled(n * per, c.unitDur.basis);
    return { what, duration: { ...d, label: `${d.label}${n > 1 ? `, ${n} × ${formatMinutes(per)}` : ""}` }, minutes: n * per, why: finishes ? [{ text: c.why.some((w) => w.text.includes("together")) ? "Finishes what's aired, together" : "Finishes what's aired" }] : [], finishes };
  }
  if (c.type === "movie") {
    const m = c.whole!.minutes!;
    if (m > cap) return null;
    c.done = true;
    return { what: "The whole film", duration: c.whole!, minutes: m, why: [], finishes: true };
  }
  // Games, books, manga/comics without a unit list.
  if (c.whole?.minutes != null) {
    const left = c.whole.minutes;
    if (left <= cap) {
      c.done = true;
      return { what: `${VERB[c.type] === "play" ? "Play" : "Read"} to the end by your estimate`, duration: c.whole, minutes: left, why: [{ text: "Your estimate says this finishes it" }], finishes: true };
    }
    if (cap < 30) return null;
    const mins = Math.min(cap, 180);
    c.whole = labelled(left - mins, "user");
    return { what: `${VERB[c.type] === "play" ? "Play" : "Read"} for ${formatMinutes(mins)} (about ${formatMinutes(left)} left by your estimate)`, duration: labelled(mins, "user"), minutes: mins, why: [], finishes: false };
  }
  if (!allowUnknown || cap < 20) return null;
  c.done = true;
  return {
    what: `A ${VERB[c.type] === "play" ? "play" : "reading"} session of up to ${formatMinutes(cap)}, if you like`,
    duration: labelled(null, "unknown"),
    minutes: 0,
    why: [{ text: "No length on record, so nothing is promised to finish. Add your own estimate to plan it by time." }],
    finishes: false,
  };
}

function days(from: string, n: number) {
  return Array.from({ length: n }, (_, i) => addDays(from, i));
}

function weekendDays(today: string): string[] {
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (wd === 6) return [today, addDays(today, 1)];
  if (wd === 0) return [today];
  return [addDays(today, 6 - wd), addDays(today, 7 - wd)];
}

// ---- the planner ------------------------------------------------------------------------------

/** Personal modes that may carry an Ash HQ leisure hint (only while that permission is granted). */
const ECO_MODES: ReadonlySet<PlanMode> = new Set(["tonight", "short-break", "long-session", "weekend", "week"]);
export function plan(mode: PlanMode, opts: PlanOptions = {}, db: DB = getDb(), clock: { nowMin?: number; now?: Date } = {}): LifePlan {
  const p = planCore(mode, opts, db, clock);
  if (!ECO_MODES.has(mode)) return p;
  let hint: LeisureHint | null = null;
  try {
    hint = leisureHint(clock.now ?? new Date(), db);
  } catch {
    hint = null; // a hint is optional; the plan never depends on it
  }
  return hint ? { ...p, ecosystem: hint } : p;
}

function planCore(mode: PlanMode, opts: PlanOptions = {}, db: DB = getDb(), clock: { nowMin?: number } = {}): LifePlan {
  const tz = timeZoneOf(db);
  const nowMin = clock.nowMin ?? nowMinutes(tz);
  const avail = getAvailability(db);
  const today = isDay(opts.from) && opts.from! >= todayIn(tz) ? opts.from! : todayIn(tz);
  const shape = { ...SHAPE[mode] };
  const empty = (state: LifePlan["state"], note: string, basis = ""): LifePlan => ({ mode, state, budgetMin: opts.budgetMin ?? null, steps: [], totals: { knownMin: 0, unknownSteps: 0 }, note, range: { from: today, to: today }, basis });

  let dayList: string[];
  if (mode === "weekend") dayList = weekendDays(today);
  else if (mode === "vacation") {
    const to = isDay(opts.to) && opts.to! >= today ? opts.to! : addDays(today, 6);
    const n = Math.min(60, Math.round((Date.parse(to) - Date.parse(today)) / 86_400_000) + 1);
    dayList = days(today, n);
  } else dayList = days(today, shape.days);

  let cands: Cand[] = [];
  let sequential = false;
  let spaceId: number | null = null;
  let startTime: string | null = null;
  let basis = "";
  const notes: string[] = [];

  if (shape.pool === "personal" || shape.pool === "backlog") {
    cands = personalPool(db, today, shape.pool === "backlog");
    basis = shape.pool === "backlog" ? "Your plan-to list, on-hold titles, queue and what you're in the middle of" : "Your queue and what you're in the middle of";
    if (shape.pool === "backlog") for (const c of cands) if (c.why.some((w) => w.text.startsWith("Only"))) c.score += 10; // nearly finished first
  } else if (shape.pool === "space") {
    if (!opts.spaceId) return empty("insufficient", "Pick a Together space to plan for.");
    const sp = db.prepare(`SELECT name FROM space WHERE id = ?`).get(opts.spaceId) as { name: string } | undefined;
    if (!sp) return empty("unavailable", "That space no longer exists.");
    spaceId = opts.spaceId;
    cands = spacePool(db, spaceId, today);
    basis = `${sp.name}: what's in progress and planned together, with shared progress only (your solo progress isn't counted as shared)`;
    const slot = nextSlot(spaceId, today, db);
    if (slot) {
      dayList = [slot.on];
      startTime = hhmm(slot.slot.startMin);
      if (opts.budgetMin == null) shape.perDay = slot.slot.endMin - slot.slot.startMin;
      notes.push(`Set for your next usual time together: ${slot.on} ${hhmm(slot.slot.startMin)}–${hhmm(slot.slot.endMin)}.`);
    }
  } else if (shape.pool === "franchise") {
    if (!opts.franchiseId) return empty("insufficient", "Pick a franchise to plan through.");
    const f = franchisePool(db, opts.franchiseId, today);
    if (!f) return empty("unavailable", "That franchise no longer exists.");
    cands = f.cands;
    sequential = true;
    basis = `${f.name}, in the order saved for it; titles you've completed or dropped are skipped`;
    if (!cands.length) return empty("empty", `Nothing left to do in ${f.name}.`, basis);
  } else {
    // catch-up: be ready for a release
    const r = catchUpTarget(db, opts.releaseEventId, today);
    if (!r) return empty("insufficient", opts.releaseEventId ? "That release isn't on record, or it has no title to catch up on." : "No upcoming release for something in your queue or in progress has anything left to catch up on.");
    const franchisePrev = (db.prepare(`SELECT fm2.media_id id FROM franchise_member fm JOIN franchise_member fm2 ON fm2.franchise_id = fm.franchise_id JOIN review rv ON rv.media_id = fm2.media_id WHERE fm.media_id = ? AND fm2.media_id <> fm.media_id AND fm2.order_position IS NOT NULL AND fm.order_position IS NOT NULL AND fm2.order_position < fm.order_position AND COALESCE(rv.status, '') NOT IN ('completed','dropped') ORDER BY fm2.order_position`).all(r.mediaId) as { id: number }[]).map((x) => x.id);
    const ids = [...franchisePrev, r.mediaId];
    cands = ids
      .map((id, i) => {
        const m = db.prepare(`${MEDIA_SQL} WHERE m.id = ?`).get(id) as MediaRow;
        const c = buildCand(db, m, today, null, 100 - i, [{ text: id === r.mediaId ? `${r.label} on ${r.dateLabel}` : `Comes before ${r.title} in its franchise order` }]);
        c.sequentialIndex = i;
        return c;
      })
      .filter((c) => !c.done && !(c.type === "movie" && c.id === r.mediaId));
    sequential = true;
    basis = `Getting ready for ${r.title}: ${r.label} (${r.dateLabel}, ${r.source})`;
    if (!cands.length) return empty("empty", `You're already caught up for ${r.title}.`, basis);
    if (r.precision !== "day") {
      notes.push(`The date is only known to the ${r.precision}, so nothing is put on specific days; here's what's left, in order.`);
      dayList = [];
    } else {
      const n = Math.round((Date.parse(r.date!) - Date.parse(today)) / 86_400_000);
      if (n <= 0) notes.push("It's out already (or today): this is simply what's left, in order.");
      dayList = days(today, Math.max(1, Math.min(90, n)));
      // How much a day it would take to be ready in time, from known lengths.
      const knownTotal = cands.reduce((s, c) => s + (c.units.length && c.unitDur.minutes ? c.units.length * c.unitDur.minutes : c.whole?.minutes ?? 0), 0);
      const need = Math.ceil(knownTotal / dayList.length);
      if (opts.budgetMin == null) shape.perDay = Math.max(30, need);
      else if (opts.budgetMin < need) notes.push(`Being ready in time needs about ${formatMinutes(need)} a day; at ${formatMinutes(opts.budgetMin)} a day you won't finish before it's out.`);
      shape.maxUnits = 50;
      shape.stepsPerDay = 3;
    }
  }

  if (opts.budgetMin != null) shape.perDay = dayList.length > 1 && mode !== "catch-up" ? Math.max(15, Math.floor(opts.budgetMin / dayList.length)) : opts.budgetMin;
  if (!cands.length) return empty("empty", shape.pool === "space" ? "Nothing is planned or in progress in this space yet." : "Your queue is empty and nothing is in progress. Add titles to your queue to get a plan.", basis);

  cands.sort((a, b) => (sequential ? (a.sequentialIndex ?? 0) - (b.sequentialIndex ?? 0) : b.score - a.score || a.id - b.id));
  const steps: LifePlanStep[] = [];
  const kindFor = (c: Cand): LifePlanStep["kind"] => (spaceId != null ? "together" : VERB[c.type]);
  const push = (c: Cand, a: Alloc, on: string | null, dayStartTime: string | null = null) =>
    steps.push({ card: card(c), what: a.what, duration: a.duration, why: [...c.why, ...a.why], on, startTime: on ? (startTime ?? dayStartTime) : null, kind: kindFor(c), spaceId });

  if (!dayList.length) {
    // Unscheduled ordering (e.g. catch-up with a month-only date): everything left, in order.
    for (const c of cands) {
      const a = take(c, Number.MAX_SAFE_INTEGER, 100_000, true);
      if (a) push(c, a, null);
    }
  } else {
    let untimedUsed = 0;
    const untimedMax = mode === "short-break" ? 0 : dayList.length > 2 ? 3 : 1;
    let blocked = false;
    for (const d of dayList) {
      if (blocked) break;
      // Confirmed plans already on the day use up time; with leisure windows set, only their free
      // part counts (and, today, only what's still ahead). Working hours are never planned over.
      // "Time already past" applies only to the real today, never to a later start date (opts.from).
      const capInfo = dayCapacity(d, shape.perDay, { today: todayIn(tz), nowMin }, db);
      for (const r of capInfo.reasons) if (!notes.includes(r)) notes.push(r);
      let cap = capInfo.freeMin;
      const dayStartTime = spaceId == null && avail.configured ? capInfo.firstFree : null;
      let count = 0;
      const dayStart = steps.length;
      // Timed pieces first; open sessions (no length on record) only get the time that's left.
      // A sequential plan (franchise, catch-up) keeps its order in a single pass instead.
      for (const pass of sequential ? ["seq"] : ["timed", "open"]) {
        for (const c of cands) {
          if (count >= shape.stepsPerDay || c.done || cap < 15) continue;
          if (capInfo.plannedMediaIds.has(c.id)) {
            const n = `${c.title} is already on your calendar for ${d}, so it isn't suggested again that day.`;
            if (!notes.includes(n)) notes.push(n);
            if (sequential) break;
            continue;
          }
          const a = take(c, cap, shape.maxUnits, pass !== "timed" && untimedUsed < untimedMax && cap >= 20);
          if (!a) {
            if (sequential && !c.done) break; // keep the order: don't skip ahead
            continue;
          }
          push(c, a, d);
          count++;
          cap -= a.minutes;
          if (a.minutes === 0) {
            untimedUsed++;
            if (sequential) {
              blocked = true;
              notes.push(`${c.title} has no length on record, so the rest isn't scheduled past it. Add your own estimate to plan further.`);
              break;
            }
          }
          if (sequential && !c.done) break;
        }
      }
      // Within a day: shorter screen pieces first (finish the episodes, then the film), open sessions last.
      const today_ = steps.splice(dayStart);
      today_.sort((a, b) => (a.duration.minutes == null ? 1 : 0) - (b.duration.minutes == null ? 1 : 0) || (sequential ? 0 : (a.card.type === "movie" ? 1 : 0) - (b.card.type === "movie" ? 1 : 0)));
      // With leisure windows set, give the day's steps consecutive start times from the first
      // free minute, stepping around plans already on the calendar.
      if (dayStartTime) {
        let cursor = toMin(dayStartTime);
        for (const st of today_) {
          for (const b of [...capInfo.busy].sort((x, y) => x.start - y.start)) if (cursor < b.end && cursor + (st.duration.minutes ?? 0) > b.start) cursor = b.end;
          st.startTime = cursor < 24 * 60 ? fromMin(cursor) : null;
          cursor += st.duration.minutes ?? 0;
        }
      }
      steps.push(...today_);
      if (cands.every((c) => c.done)) break;
    }
  }

  const knownMin = steps.reduce((s, x) => s + (x.duration.minutes ?? 0), 0);
  const unknownSteps = steps.filter((x) => x.duration.minutes == null).length;
  const assumed = steps.filter((x) => x.duration.basis === "assumed").length;
  if (assumed) notes.push(`${assumed} step${assumed === 1 ? " uses" : "s use"} a typical screen length because no runtime is on record.`);
  if (!steps.length) return { ...empty("insufficient", [`Nothing fits ${formatMinutes(shape.perDay)}${dayList.length > 1 ? " a day" : ""}${avail.configured ? " in your free time" : ""}. Try more time, or add your own estimates for games and books.`, ...notes].join(" "), basis), range: { from: dayList[0] ?? today, to: dayList.at(-1) ?? today } };
  return {
    mode,
    state: "ok",
    budgetMin: dayList.length > 1 ? shape.perDay * dayList.length : shape.perDay,
    steps,
    totals: { knownMin, unknownSteps },
    note: [summary(steps), ...notes].filter(Boolean).join(" "),
    range: { from: dayList[0] ?? today, to: dayList.at(-1) ?? today },
    basis,
  };
}

function summary(steps: LifePlanStep[]): string {
  const first = steps.filter((s) => s.on === steps[0].on);
  const timed = first.filter((s) => s.duration.minutes != null).map((s) => (s.card.type === "movie" ? s.card.title : /^\d/.test(s.what) ? `${s.what.split(":")[0]} of ${s.card.title}` : s.card.title));
  const open = first.filter((s) => s.duration.minutes == null).map((s) => s.card.title);
  const main = timed.length <= 1 ? (timed[0] ?? "") : `${timed.slice(0, -1).join(", ")}, then ${timed.at(-1)}`;
  const extra = open.length ? `${main ? "; plus " : ""}an open session of ${open.join(" and ")} (no length on record)` : "";
  const out = `${main}${extra}`;
  return out ? `${out[0].toUpperCase()}${out.slice(1)}.` : "";
}

interface CatchUp {
  mediaId: number;
  title: string;
  label: string;
  date: string | null;
  dateLabel: string;
  precision: string;
  source: string;
}
const RELEASE_LABEL: Record<string, string> = { release: "Release", cinema: "In cinemas", digital: "Digital release", premiere: "Season premiere", episode: "New episode", finale: "Finale", launch: "Launch", dlc: "DLC", publication: "Publication", volume: "New volume", chapter: "New chapter", issue: "New issue", other: "Release" };
function catchUpTarget(db: DB, releaseEventId: number | undefined, today: string): CatchUp | null {
  type R = { id: number; media_id: number; kind: string; date: string | null; precision: string; status: string; source: string; title: string };
  const sql = `SELECT e.id, e.media_id, e.kind, e.date, e.precision, e.status, e.source, m.title FROM release_event e JOIN media m ON m.id = e.media_id`;
  let r: R | undefined;
  if (releaseEventId) r = db.prepare(`${sql} WHERE e.id = ?`).get(releaseEventId) as R | undefined;
  else {
    const rows = db
      .prepare(`${sql} WHERE e.status IN ('scheduled','delayed') AND e.precision = 'day' AND e.date >= ? AND (e.media_id IN (SELECT media_id FROM queue_item) OR e.media_id IN (SELECT media_id FROM review WHERE status IN ('watching','on_hold'))) ORDER BY e.date LIMIT 20`)
      .all(today) as R[];
    r = rows.find((x) => {
      const m = db.prepare(`SELECT type FROM media WHERE id = ?`).get(x.media_id) as { type: MediaType };
      if (m.type === "tv" || m.type === "anime") return episodesLeft(db, x.media_id, today, null).left.length > 0;
      if (m.type === "manga" || m.type === "comic") return unitsLeft(db, x.media_id, null).left.length > 0;
      return false;
    });
  }
  if (!r) return null;
  const dateLabel = r.date ? (r.precision === "day" ? r.date : `${r.date.slice(0, r.precision === "year" ? 4 : 7)} (${r.precision} only)`) : "date not announced";
  return { mediaId: r.media_id, title: r.title, label: RELEASE_LABEL[r.kind] ?? "Release", date: r.date, dateLabel, precision: r.date ? r.precision : "unknown", source: r.source === "manual" ? "date you entered" : `date from ${r.source}` };
}

export { PLAN_MODES } from "../contracts";
export const PLAN_MODE_LABEL: Record<PlanMode, string> = {
  tonight: "Tonight",
  weekend: "This weekend",
  week: "This week",
  month: "This month",
  vacation: "Vacation",
  backlog: "Clear my backlog",
  "catch-up": "Catch up before a release",
  franchise: "Through a franchise",
  together: "Together",
  "short-break": "Short break",
  "long-session": "Long session",
};

/** Upcoming releases for titles you follow, for the catch-up picker (dates shown with their precision). */
export function catchUpChoices(db: DB = getDb()): { id: number; label: string }[] {
  const today = todayIn(timeZoneOf(db));
  const rows = db
    .prepare(
      `SELECT e.id, e.kind, e.date, e.precision, m.title FROM release_event e JOIN media m ON m.id = e.media_id
       WHERE e.status IN ('scheduled','delayed') AND e.date >= ? AND (m.id IN (SELECT media_id FROM queue_item) OR m.id IN (SELECT media_id FROM review WHERE status IN ('watching','on_hold','plan')) OR m.id IN (SELECT media_id FROM space_item WHERE list <> 'done'))
       ORDER BY e.date LIMIT 60`,
    )
    .all(today.slice(0, 4)) as { id: number; kind: string; date: string; precision: string; title: string }[];
  return rows
    .filter((r) => (r.precision === "day" ? r.date >= today : true))
    .map((r) => ({ id: r.id, label: `${r.title}: ${RELEASE_LABEL[r.kind] ?? "Release"}, ${r.precision === "day" ? r.date : `${r.date.slice(0, r.precision === "year" ? 4 : 7)} (${r.precision} only)`}` }));
}
