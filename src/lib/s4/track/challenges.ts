/**
 * Challenges (Sprint 04, track area) — an extension of the existing goals, not a second system.
 *
 * Every challenge is a row in `goal`. The original period goals (kind 'metric': "24 books in
 * 2027") are untouched and keep working exactly as before; challenges add kinds:
 *  - 'range'      a goal metric over your own dates ("10 games this summer")
 *  - 'collection' finish a collection (all of it, or N of it)          ref 'list:<id>[:all]'
 *  - 'franchise'  finish a franchise (all of it, or N of it)           ref 'franchise:<uid>[:all]'
 *  - 'kind_count' N titles of one kind finished in a window            ref 'kind:<type>'
 * Non-metric rows store a unique period_key ('c:<uuid>') so they never collide with period goals.
 *
 * Progress comes only from your recorded activity (the shared ledger, local days). Nothing is
 * estimated, nothing is completed or archived automatically, and nothing nags: reminders exist only
 * for challenges you opt in to, and only via the notification centre when it is switched on.
 */
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { all, day, newUid, now, one } from "../../repo/eco/util";
import { ledger, timeZoneOf, type LedgerEntry } from "../../analytics/ledger";
import { inRange, todayIn } from "../../analytics/time";
import { GOAL_LABEL, GOAL_METRICS, measure, type GoalMetric } from "../../repo/eco/prefs";
import { mediaHref } from "../../domain/links";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "../../domain/types";

export const CHALLENGE_KINDS = ["metric", "range", "collection", "franchise", "kind_count"] as const;
export type ChallengeKind = (typeof CHALLENGE_KINDS)[number];

export interface Challenge {
  id: number;
  kind: ChallengeKind;
  title: string;
  metric: GoalMetric;
  ref: string | null;
  /** What it's measured over, for display ("2027", "1 Jun – 31 Aug 2027", "Any time"). */
  window: { from: string | null; to: string | null; label: string };
  target: number;
  current: number;
  /** For collection/franchise: how many titles it has in total now. */
  pool: number | null;
  reached: boolean;
  status: "active" | "completed" | "archived" | "ended";
  completedAt: string | null;
  archivedAt: string | null;
  note: string;
  createdAt: string;
  remind: boolean;
  /** What counted, for the retrospective (titles, up to 50). */
  counted: { mediaId: number; title: string; href: string; day: string | null }[];
  /** Where the target comes from, in words (never hidden). */
  basis: string;
}

interface GoalRow {
  id: number;
  metric: GoalMetric;
  period: "year" | "month";
  period_key: string;
  target: number;
  created_at: string;
  title: string | null;
  kind: ChallengeKind;
  ref: string | null;
  starts_on: string | null;
  ends_on: string | null;
  completed_at: string | null;
  archived_at: string | null;
  note: string;
}

const REMIND_KEY = "challenges.remind";
function remindSet(db: DB): Set<number> {
  const v = one<{ value: string }>(db, `SELECT value FROM app_setting WHERE key = ?`, REMIND_KEY)?.value;
  try {
    const a = v ? (JSON.parse(v) as unknown) : [];
    return new Set(Array.isArray(a) ? a.filter((x): x is number => Number.isInteger(x)) : []);
  } catch {
    return new Set();
  }
}
export function setReminder(id: number, on: boolean, db: DB = getDb()) {
  getRow(id, db);
  const s = remindSet(db);
  if (on) s.add(id);
  else s.delete(id);
  db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(REMIND_KEY, JSON.stringify([...s]), now());
  return getChallenge(id, db);
}

const lastDay = (ym: string) => `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;
const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function windowOf(g: GoalRow): Challenge["window"] {
  if (g.kind === "metric") {
    const [from, to] = g.period === "year" ? [`${g.period_key}-01-01`, `${g.period_key}-12-31`] : [`${g.period_key}-01`, lastDay(g.period_key)];
    return { from, to, label: g.period === "year" ? g.period_key : new Date(`${g.period_key}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) };
  }
  const from = g.starts_on, to = g.ends_on;
  const label = from && to ? `${fmt(from)} – ${fmt(to)}` : from ? `From ${fmt(from)}` : to ? `Until ${fmt(to)}` : "Any time";
  return { from, to, label };
}

/** Latest finishing day per title, from recorded activity only (films, finished runs, last episode/unit of completed titles). */
function finishDays(entries: LedgerEntry[], completed: Set<number>): Map<number, string> {
  const out = new Map<number, string>();
  const put = (id: number, d: string) => {
    if ((out.get(id) ?? "") < d) out.set(id, d);
  };
  for (const e of entries) {
    if (!e.day) continue;
    if (e.source === "film" || (e.source === "finish" && e.outcome !== "abandoned")) put(e.mediaId, e.day);
    else if ((e.source === "episode" || e.source === "unit") && completed.has(e.mediaId)) put(e.mediaId, e.day);
  }
  return out;
}

function poolOf(g: GoalRow, db: DB): { ids: number[]; all: boolean; label: string } | null {
  const ref = g.ref ?? "";
  const allMode = ref.endsWith(":all");
  if (g.kind === "collection") {
    const id = Number(ref.split(":")[1]);
    const l = one<{ name: string }>(db, `SELECT name FROM list WHERE id = ?`, id);
    if (!l) return { ids: [], all: allMode, label: "a collection that no longer exists" };
    return { ids: all<{ media_id: number }>(db, `SELECT media_id FROM list_item WHERE list_id = ?`, id).map((r) => r.media_id), all: allMode, label: `the collection “${l.name}”` };
  }
  if (g.kind === "franchise") {
    const uid = ref.split(":")[1];
    const f = one<{ id: number; name: string }>(db, `SELECT id, name FROM franchise WHERE uid = ?`, uid);
    if (!f) return { ids: [], all: allMode, label: "a franchise that no longer exists" };
    return { ids: all<{ media_id: number }>(db, `SELECT media_id FROM franchise_member WHERE franchise_id = ?`, f.id).map((r) => r.media_id), all: allMode, label: `the franchise “${f.name}”` };
  }
  return null;
}

function build(g: GoalRow, ctx: { entries: LedgerEntry[]; completed: Set<number>; finish: Map<number, string>; today: string; remind: Set<number>; titles: (ids: number[]) => Map<number, { title: string; type: MediaType }> }, db: DB): Challenge {
  const w = windowOf(g);
  const inWin = (d: string | null | undefined) => !!d && (!w.from || d >= w.from) && (!w.to || d <= w.to);
  let current = 0;
  let target = g.target;
  let pool: number | null = null;
  let counted: number[] = [];
  let basis = "";
  if (g.kind === "metric" || g.kind === "range") {
    const from = w.from ?? "0000-01-01", to = w.to ?? "9999-12-31";
    current = measure(g.metric, from, to, ctx.entries, ctx.completed);
    if (g.metric === "titles" || g.metric === "books" || g.metric === "games")
      counted = [...ctx.finish].filter(([id, d]) => inRange(d, { from, to }) && (g.metric === "titles" || ctx.entries.some((e) => e.mediaId === id && e.type === (g.metric === "books" ? "book" : "game")))).map(([id]) => id);
    basis = `${GOAL_LABEL[g.metric]}, from your recorded activity in this window.`;
  } else if (g.kind === "kind_count") {
    const type = (g.ref ?? "").split(":")[1] as MediaType;
    counted = [...ctx.finish].filter(([id, d]) => inWin(d) && ctx.entries.some((e) => e.mediaId === id && e.type === type)).map(([id]) => id);
    current = counted.length;
    basis = `${TYPE_LABEL[type] ?? type} titles you finished in this window (by the date you recorded finishing them).`;
  } else {
    const p = poolOf(g, db)!;
    pool = p.ids.length;
    const windowed = !!(w.from || w.to);
    counted = p.ids.filter((id) => (windowed ? inWin(ctx.finish.get(id)) : ctx.completed.has(id) || ctx.finish.has(id)));
    current = counted.length;
    if (p.all) target = Math.max(1, pool);
    basis = `Titles in ${p.label} you've ${windowed ? "finished in this window" : "completed"}${p.all ? " — the target follows the collection as it grows" : ""}.`;
  }
  const names = ctx.titles(counted.slice(0, 50));
  const status: Challenge["status"] = g.archived_at ? "archived" : g.completed_at ? "completed" : w.to && w.to < ctx.today ? "ended" : "active";
  const title = g.title?.trim() || (g.kind === "metric" ? `${GOAL_LABEL[g.metric]} · ${w.label}` : `Challenge`);
  return {
    id: g.id, kind: g.kind, title, metric: g.metric, ref: g.ref, window: w, target, current, pool, reached: current >= target, status,
    completedAt: g.completed_at, archivedAt: g.archived_at, note: g.note ?? "", createdAt: g.created_at, remind: ctx.remind.has(g.id), basis,
    counted: counted.slice(0, 50).flatMap((id) => {
      const n = names.get(id);
      return n ? [{ mediaId: id, title: n.title, href: mediaHref({ id, type: n.type, title: n.title }), day: ctx.finish.get(id) ?? null }] : [];
    }),
  };
}

function context(db: DB) {
  const entries = ledger(db);
  const completed = new Set(all<{ id: number }>(db, `SELECT media_id AS id FROM review WHERE status = 'completed'`).map((x) => x.id));
  return {
    entries,
    completed,
    finish: finishDays(entries, completed),
    today: todayIn(timeZoneOf(db)),
    remind: remindSet(db),
    titles: (ids: number[]) => {
      if (!ids.length) return new Map<number, { title: string; type: MediaType }>();
      return new Map(all<{ id: number; title: string; type: MediaType }>(db, `SELECT id, title, type FROM media WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids).map((r) => [r.id, { title: r.title, type: r.type }]));
    },
  };
}

function getRow(id: number, db: DB): GoalRow {
  const g = one<GoalRow>(db, `SELECT * FROM goal WHERE id = ?`, id);
  if (!g) throw new RepoError("not_found", "That challenge doesn't exist.");
  return g;
}
export function getChallenge(id: number, db: DB = getDb()): Challenge {
  return build(getRow(id, db), context(db), db);
}
/** Every goal and challenge: active first, then the history (completed, ended, archived). */
export function listChallenges(db: DB = getDb()): { active: Challenge[]; history: Challenge[] } {
  const ctx = context(db);
  const rows = all<GoalRow>(db, `SELECT * FROM goal ORDER BY created_at DESC, id DESC`).map((g) => build(g, ctx, db));
  return { active: rows.filter((c) => c.status === "active"), history: rows.filter((c) => c.status !== "active") };
}

export interface ChallengeInput {
  kind: Exclude<ChallengeKind, "metric">;
  title: string;
  metric?: GoalMetric;
  target?: number | null;
  startsOn?: string | null;
  endsOn?: string | null;
  listId?: number;
  franchiseId?: number;
  mediaType?: MediaType;
  /** Collection/franchise: finish every title in it (target follows it). */
  everything?: boolean;
  note?: string;
}

export function createChallenge(i: ChallengeInput, db: DB = getDb()): Challenge {
  const title = i.title.trim().slice(0, 120);
  if (!title) throw new RepoError("invalid", "Give the challenge a name.");
  const startsOn = day(i.startsOn, "start date"), endsOn = day(i.endsOn, "end date");
  if (startsOn && endsOn && endsOn < startsOn) throw new RepoError("invalid", "The end date is before the start date.");
  let metric: GoalMetric = "titles";
  let ref: string | null = null;
  let target = i.target ?? null;
  switch (i.kind) {
    case "range":
      if (!i.metric || !GOAL_METRICS.includes(i.metric)) throw new RepoError("invalid", "Pick what to count.");
      if (!startsOn || !endsOn) throw new RepoError("invalid", "A dated challenge needs a start and an end.");
      metric = i.metric;
      break;
    case "kind_count":
      if (!i.mediaType || !MEDIA_TYPES.includes(i.mediaType)) throw new RepoError("invalid", "Pick a kind.");
      ref = `kind:${i.mediaType}`;
      break;
    case "collection": {
      const n = one<{ n: number }>(db, `SELECT (SELECT COUNT(*) FROM list_item WHERE list_id = l.id) n FROM list l WHERE l.id = ?`, i.listId ?? 0);
      if (!n) throw new RepoError("invalid", "Pick one of your collections.");
      ref = `list:${i.listId}${i.everything ? ":all" : ""}`;
      if (i.everything) target = Math.max(1, n.n);
      break;
    }
    case "franchise": {
      const f = one<{ uid: string; n: number }>(db, `SELECT uid, (SELECT COUNT(*) FROM franchise_member WHERE franchise_id = f.id) n FROM franchise f WHERE f.id = ?`, i.franchiseId ?? 0);
      if (!f) throw new RepoError("invalid", "Pick one of your franchises.");
      ref = `franchise:${f.uid}${i.everything ? ":all" : ""}`;
      if (i.everything) target = Math.max(1, f.n);
      break;
    }
    default:
      throw new RepoError("invalid", "Unknown kind of challenge.");
  }
  if (!(target != null && target > 0 && target < 1e7)) throw new RepoError("invalid", "Pick a target above zero.");
  const r = db
    .prepare(`INSERT INTO goal (metric, period, period_key, target, created_at, title, kind, ref, starts_on, ends_on, note) VALUES (?, 'year', ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(metric, `c:${newUid()}`, target, now(), title, i.kind, ref, startsOn, endsOn, (i.note ?? "").slice(0, 4000)) as { id: number };
  audit(db, "challenge_create", "goal", r.id, { kind: i.kind });
  return getChallenge(r.id, db);
}

/** Edit name, target, dates or the retrospective note. Period goals only take a title/note here. */
export function updateChallenge(id: number, patch: { title?: string; target?: number; startsOn?: string | null; endsOn?: string | null; note?: string }, db: DB = getDb()): { before: Challenge; after: Challenge } {
  const g = getRow(id, db);
  const before = getChallenge(id, db);
  const sets: [string, unknown][] = [];
  if (patch.title !== undefined) sets.push(["title", patch.title.trim().slice(0, 120) || null]);
  if (patch.note !== undefined) sets.push(["note", patch.note.slice(0, 4000)]);
  if (patch.target !== undefined) {
    if (!(patch.target > 0 && patch.target < 1e7)) throw new RepoError("invalid", "Pick a target above zero.");
    if ((g.ref ?? "").endsWith(":all")) throw new RepoError("invalid", "This challenge follows its collection; its target can't be set.");
    sets.push(["target", patch.target]);
  }
  if (g.kind !== "metric") {
    if (patch.startsOn !== undefined) sets.push(["starts_on", day(patch.startsOn, "start date")]);
    if (patch.endsOn !== undefined) sets.push(["ends_on", day(patch.endsOn, "end date")]);
  }
  if (sets.length) db.prepare(`UPDATE goal SET ${sets.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...sets.map(([, v]) => v), id);
  return { before, after: getChallenge(id, db) };
}

/** Mark complete / reopen, archive / unarchive. Only ever by your choice. */
export function setChallengeState(id: number, s: { completed?: boolean; archived?: boolean }, db: DB = getDb()): Challenge {
  getRow(id, db);
  if (s.completed !== undefined) db.prepare(`UPDATE goal SET completed_at = ? WHERE id = ?`).run(s.completed ? now() : null, id);
  if (s.archived !== undefined) db.prepare(`UPDATE goal SET archived_at = ? WHERE id = ?`).run(s.archived ? now() : null, id);
  return getChallenge(id, db);
}

/** Restore exactly what updateChallenge changed. */
export function restoreChallenge(before: Pick<Challenge, "id" | "title" | "target" | "note" | "window" | "kind">, db: DB = getDb()): Challenge {
  const g = getRow(before.id, db);
  db.prepare(`UPDATE goal SET title = ?, target = ?, note = ?, starts_on = ?, ends_on = ? WHERE id = ?`).run(
    g.title == null && before.kind === "metric" ? null : before.title, before.target, before.note, g.kind === "metric" ? g.starts_on : before.window.from, g.kind === "metric" ? g.ends_on : before.window.to, before.id,
  );
  return getChallenge(before.id, db);
}

/**
 * Reminder candidates for challenges you opted in to: ending within a week and not reached.
 * Nothing is sent from here: the notification centre (when switched on) decides.
 */
export function challengeReminders(db: DB = getDb(), days = 7) {
  const { active } = listChallenges(db);
  const today = todayIn(timeZoneOf(db));
  const limit = new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return active
    .filter((c) => c.remind && !c.reached && c.window.to && c.window.to >= today && c.window.to <= limit)
    .map((c) => ({ key: `challenge:${c.id}:${c.window.to}`, title: `${c.title}: ${c.current} of ${c.target}, ends ${fmt(c.window.to!)}`, href: "/challenges" }));
}
