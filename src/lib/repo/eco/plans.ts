import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, day, mediaRef, newUid, now, one, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";
import { conflicts, duplicateOf } from "../../../components/eco/calendar/slots";

/**
 * Three kinds of date, never mixed:
 *  - release_event: official dates from a provider or you, with precision and status
 *    (a "2027" game is stored as year precision, never turned into 1 January);
 *  - plan_event: when you intend to do something (local date + optional local time, no time zone shift);
 *  - actual activity: sessions, marks and reviews (the Diary), recorded when you did it.
 */
export type PlanKind = "watch" | "play" | "read" | "listen" | "together" | "cinema" | "other";
export interface Plan {
  id: number;
  uid: string;
  mediaId: number | null;
  mediaTitle: string | null;
  mediaType: string | null;
  posterUrl: string | null;
  title: string;
  kind: PlanKind;
  startsOn: string;
  startTime: string | null;
  durationMin: number | null;
  target: string | null;
  note: string;
  spaceId: number | null;
  doneAt: string | null;
  updatedAt: string;
}
const PSQL = `SELECT p.*, m.title AS media_title, m.type AS media_type, m.poster_url FROM plan_event p LEFT JOIN media m ON m.id = p.media_id`;
const mapP = (r: Row): Plan => {
  const c = camel(r) as unknown as Plan & { createdAt?: string };
  delete c.createdAt;
  return c;
};
export const plansBetween = (from: string, to: string, db = getDb()): Plan[] => all(db, `${PSQL} WHERE p.starts_on BETWEEN ? AND ? ORDER BY p.starts_on, p.start_time IS NULL, p.start_time`, from, to).map(mapP);
export function getPlan(id: number, db = getDb()): Plan {
  const r = one(db, `${PSQL} WHERE p.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That plan no longer exists.");
  return mapP(r);
}
const time = (t: string | null | undefined) => {
  if (t == null || t === "") return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new RepoError("invalid", "Bad time: use HH:MM.");
  return t;
};
export interface PlanInput {
  mediaId?: number | null;
  title?: string;
  kind?: PlanKind;
  startsOn: string;
  startTime?: string | null;
  durationMin?: number | null;
  target?: string | null;
  note?: string;
  spaceId?: number | null;
}
const KIND_FOR: Record<string, PlanKind> = { movie: "watch", tv: "watch", anime: "watch", game: "play", book: "read", manga: "read", comic: "read" };
export function createPlan(p: PlanInput, db = getDb()): Plan {
  const m = p.mediaId ? mediaRef(db, p.mediaId) : null;
  const title = (p.title ?? m?.title ?? "").trim().slice(0, 200);
  if (!title) throw new RepoError("invalid", "Give the plan a title or pick a title.");
  const { id } = db
    .prepare(`INSERT INTO plan_event (uid, media_id, title, kind, starts_on, start_time, duration_min, target, note, space_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .get(newUid(), m?.id ?? null, title, p.kind ?? (m ? KIND_FOR[m.type] : "other"), day(p.startsOn, "day")!, time(p.startTime), p.durationMin ?? null, p.target ?? null, p.note ?? "", p.spaceId ?? null, now(), now()) as { id: number };
  audit(db, "create_plan", "plan_event", id, { on: p.startsOn });
  return getPlan(id, db);
}
/** Move or edit a plan (drag to another day uses this). Returns before/after for undo. */
export function updatePlan(id: number, patch: Partial<PlanInput> & { done?: boolean }, db = getDb()): { before: Plan; after: Plan } {
  const before = getPlan(id, db);
  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (c: string, v: unknown) => (sets.push(`${c} = ?`), vals.push(v));
  if (patch.startsOn !== undefined) put("starts_on", day(patch.startsOn, "day"));
  if (patch.startTime !== undefined) put("start_time", time(patch.startTime));
  if (patch.durationMin !== undefined) put("duration_min", patch.durationMin);
  if (patch.title !== undefined) put("title", patch.title.trim().slice(0, 200) || before.title);
  if (patch.kind !== undefined) put("kind", patch.kind);
  if (patch.target !== undefined) put("target", patch.target);
  if (patch.note !== undefined) put("note", patch.note);
  if (patch.done !== undefined) put("done_at", patch.done ? (before.doneAt ?? now()) : null);
  if (sets.length) db.prepare(`UPDATE plan_event SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
  return { before, after: getPlan(id, db) };
}
export function restorePlan(p: Plan, db = getDb()) {
  if (!one(db, `SELECT 1 FROM plan_event WHERE id = ?`, p.id)) {
    db.prepare(`INSERT INTO plan_event (id, uid, media_id, title, kind, starts_on, start_time, duration_min, target, note, space_id, done_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      p.id, p.uid, p.mediaId && one(db, `SELECT 1 FROM media WHERE id = ?`, p.mediaId) ? p.mediaId : null, p.title, p.kind, p.startsOn, p.startTime, p.durationMin, p.target, p.note, p.spaceId && one(db, `SELECT 1 FROM space WHERE id = ?`, p.spaceId) ? p.spaceId : null, p.doneAt, now(), p.updatedAt,
    );
  } else
    db.prepare(`UPDATE plan_event SET title = ?, kind = ?, starts_on = ?, start_time = ?, duration_min = ?, target = ?, note = ?, done_at = ?, updated_at = ? WHERE id = ?`).run(p.title, p.kind, p.startsOn, p.startTime, p.durationMin, p.target, p.note, p.doneAt, p.updatedAt, p.id);
  return getPlan(p.id, db);
}
export function deletePlan(id: number, db = getDb()): Plan | null {
  const p = one(db, `SELECT 1 FROM plan_event WHERE id = ?`, id) ? getPlan(id, db) : null;
  db.prepare(`DELETE FROM plan_event WHERE id = ?`).run(id);
  return p;
}

/**
 * Put a plan in a time slot (the week planner's drag, keyboard and "schedule" buttons). Creates a
 * plan when no id is given, else moves it. Same title, same day, overlapping time is refused as a
 * likely duplicate unless `force`; other overlaps are allowed and reported. Only plan_event is
 * touched: history (sessions, marks, reviews) can't be changed from here.
 */
export function schedulePlan(
  a: { id?: number; mediaId?: number | null; title?: string; kind?: PlanKind; startsOn: string; startTime: string | null; durationMin?: number | null; force?: boolean },
  db = getDb(),
): { plan: Plan; before: Plan | null; overlaps: Plan[] } {
  return db.transaction(() => {
    const before = a.id ? getPlan(a.id, db) : null;
    const m = !before && a.mediaId ? mediaRef(db, a.mediaId) : null;
    const cand = {
      id: a.id,
      startsOn: day(a.startsOn, "day")!,
      startTime: time(a.startTime),
      durationMin: a.durationMin !== undefined ? a.durationMin : (before?.durationMin ?? null),
      mediaId: before ? before.mediaId : (m?.id ?? null),
      title: before ? before.title : (a.title ?? m?.title ?? "").trim(),
    };
    const sameDay = plansBetween(cand.startsOn, cand.startsOn, db);
    const dup = duplicateOf(sameDay, cand);
    if (dup && !a.force)
      throw new RepoError("needs_confirmation", `“${dup.title}” is already planned that day${dup.startTime ? ` at ${dup.startTime}` : ""}.`, { duplicateId: dup.id });
    const overlaps = conflicts(sameDay, cand);
    const plan = before
      ? updatePlan(before.id, { startsOn: cand.startsOn, startTime: cand.startTime, ...(a.durationMin !== undefined ? { durationMin: a.durationMin } : {}) }, db).after
      : createPlan({ mediaId: m?.id ?? null, title: a.title, kind: a.kind, startsOn: cand.startsOn, startTime: cand.startTime, durationMin: cand.durationMin }, db);
    return { plan, before, overlaps };
  })();
}

/**
 * Plans that exist because you approved a suggestion (an applied assistant proposal that created a
 * plan). Used to mark them in the calendar and link back; never creates or changes anything.
 */
export function approvedPlanIds(db = getDb()): Map<number, string> {
  const out = new Map<number, string>();
  let rows: { token: string; action: string; result: string | null }[] = [];
  try {
    rows = db.prepare(`SELECT token, action, result FROM assistant_proposal WHERE status = 'applied' AND result IS NOT NULL`).all() as typeof rows;
  } catch {
    return out;
  }
  for (const r of rows) {
    if (!/plan/i.test(r.action)) continue;
    try {
      const res = JSON.parse(r.result!);
      const ids = [res?.id, res?.plan?.id, res?.after?.id, ...(Array.isArray(res?.plans) ? res.plans.map((p: { id?: number }) => p?.id) : [])];
      for (const id of ids) if (Number.isInteger(id)) out.set(id, r.token);
    } catch {}
  }
  return out;
}

// ---- official release dates -------------------------------------------------------------

export type ReleaseKind = "release" | "cinema" | "digital" | "premiere" | "episode" | "finale" | "launch" | "dlc" | "publication" | "volume" | "chapter" | "issue" | "other";
export type Precision = "day" | "month" | "quarter" | "year" | "unknown";
export type ReleaseStatus = "scheduled" | "delayed" | "released" | "cancelled" | "tba";
export interface ReleaseEvent {
  id: number;
  uid: string;
  mediaId: number;
  mediaTitle: string;
  mediaType: string;
  posterUrl: string | null;
  kind: ReleaseKind;
  title: string | null;
  /** YYYY-MM-DD, YYYY-MM, YYYY-Qn or YYYY as the precision says; null when unknown. */
  date: string | null;
  precision: Precision;
  status: ReleaseStatus;
  previousDate: string | null;
  source: string;
  note: string;
}
const RSQL = `SELECT e.*, m.title AS media_title, m.type AS media_type, m.poster_url FROM release_event e JOIN media m ON m.id = e.media_id`;
const mapR = (r: Row): ReleaseEvent => {
  const c = camel(r) as unknown as ReleaseEvent & { createdAt?: string; updatedAt?: string; providerRef?: string };
  delete c.createdAt;
  delete c.updatedAt;
  delete c.providerRef;
  return c;
};
export function validateDate(date: string | null, precision: Precision): string | null {
  if (precision === "unknown") return null;
  const ok = { day: /^\d{4}-\d{2}-\d{2}$/, month: /^\d{4}-(0[1-9]|1[0-2])$/, quarter: /^\d{4}-Q[1-4]$/, year: /^\d{4}$/ }[precision];
  if (!date || !ok.test(date)) throw new RepoError("invalid", `That date doesn't match its precision (${precision}).`);
  return date;
}
/** First day a fuzzy date could be (for placing it on a calendar as "sometime in …"). */
export function earliestDay(date: string | null, precision: Precision): string | null {
  if (!date) return null;
  if (precision === "day") return date;
  if (precision === "month") return `${date}-01`;
  if (precision === "quarter") return `${date.slice(0, 4)}-${String((Number(date.slice(6)) - 1) * 3 + 1).padStart(2, "0")}-01`;
  return `${date}-01-01`;
}
export function releasesBetween(from: string, to: string, db = getDb()): ReleaseEvent[] {
  // Fuzzy dates are included when their span overlaps the range.
  return all(db, `${RSQL} WHERE e.date IS NOT NULL AND e.status <> 'cancelled' AND substr(e.date, 1, 4) BETWEEN substr(?, 1, 4) AND substr(?, 1, 4) ORDER BY e.date`, from, to)
    .map(mapR)
    .filter((e) => {
      const start = earliestDay(e.date, e.precision)!;
      const span = e.precision === "day" ? start : e.precision === "month" ? `${e.date}-31` : e.precision === "quarter" ? `${e.date!.slice(0, 4)}-${String(Number(e.date!.slice(6)) * 3).padStart(2, "0")}-31` : `${e.date}-12-31`;
      return start <= to && span >= from;
    });
}
export const releasesFor = (mediaId: number, db = getDb()) => all(db, `${RSQL} WHERE e.media_id = ? ORDER BY e.date IS NULL, e.date`, mediaId).map(mapR);
export const undatedReleases = (db = getDb()) => all(db, `${RSQL} WHERE (e.date IS NULL OR e.precision = 'unknown' OR e.status = 'tba') AND e.status <> 'cancelled' ORDER BY m.title`).map(mapR);
export function addRelease(mediaId: number, e: { kind: ReleaseKind; title?: string | null; date?: string | null; precision?: Precision; status?: ReleaseStatus; source?: string; note?: string }, db = getDb()): ReleaseEvent[] {
  mediaRef(db, mediaId);
  const precision = e.precision ?? (e.date ? "day" : "unknown");
  db.prepare(`INSERT INTO release_event (uid, media_id, kind, title, date, precision, status, source, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    newUid(), mediaId, e.kind, e.title ?? null, validateDate(e.date ?? null, precision), precision, e.status ?? (precision === "unknown" ? "tba" : "scheduled"), e.source ?? "manual", e.note ?? "", now(), now(),
  );
  return releasesFor(mediaId, db);
}
/** Change a date: a moved date keeps the old one as previous_date and is marked delayed when it moves later. */
export function updateRelease(id: number, patch: { date?: string | null; precision?: Precision; status?: ReleaseStatus; title?: string | null; note?: string }, db = getDb()): ReleaseEvent[] {
  const cur = one(db, `SELECT * FROM release_event WHERE id = ?`, id);
  if (!cur) throw new RepoError("not_found", "That release date no longer exists.");
  const precision = (patch.precision ?? cur.precision) as Precision;
  const date = patch.date !== undefined ? validateDate(patch.date, precision) : (cur.date as string | null);
  const moved = date !== cur.date;
  const later = moved && cur.date && date && String(earliestDay(date, precision)) > String(earliestDay(String(cur.date), cur.precision as Precision));
  db.prepare(`UPDATE release_event SET date = ?, precision = ?, status = ?, previous_date = ?, title = COALESCE(?, title), note = COALESCE(?, note), updated_at = ? WHERE id = ?`).run(
    date, precision, patch.status ?? (later ? "delayed" : cur.status), moved ? cur.date : cur.previous_date, patch.title ?? null, patch.note ?? null, now(), id,
  );
  return releasesFor(Number(cur.media_id), db);
}
export function deleteRelease(id: number, db = getDb()) {
  return deleteUndoable(db, "release_event", { id }, "release date");
}
