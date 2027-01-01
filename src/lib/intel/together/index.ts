import { getDb, type DB } from "../../db";
import type { MediaType } from "../../domain/types";
import { mediaHref } from "../../domain/links";
import { timeZoneOf } from "../../analytics/ledger";
import { addDays, localDay, todayIn } from "../../analytics/time";
import type { DataState, Evidence, TitleCard } from "../contracts";
import { hhmm, listSlots, nextSlot, WEEKDAYS, type Slot } from "./slots";
import { plan, type LifePlan } from "../planner";

/**
 * Together intelligence for one space. Everything comes from records kept FOR the space:
 * shared episode/unit marks, shared sessions, the space's lists, shared ratings (the "together"
 * rating and any per-member ratings you entered), plans and free-time slots.
 *
 * It never infers what another person likes from having watched something with you: there is
 * no "they'd enjoy…" anywhere. Per-member ratings are shown only as the ratings you entered for
 * them, labelled that way. Shared records stay separate from your own; nothing here syncs them.
 */

export interface SharedTitle extends TitleCard {
  list: "watchlist" | "active" | "done";
  shared: { done: number; total: number };
  lastTogether: string | null;
}
export interface RankRow {
  mediaId: number;
  title: string;
  type: MediaType;
  href: string;
  together: number | null;
  /** Ratings you entered per member (rater name → rating). */
  byRater: { rater: string; rating: number }[];
  /** Mean of every shared rating for the title (together + per-member), 2 dp. */
  mean: number;
  n: number;
}
export interface Retro {
  mediaId: number;
  title: string;
  type: MediaType;
  href: string;
  firstTogether: string | null;
  lastTogether: string | null;
  days: number;
  marks: number;
  sessions: number;
  sessionMin: number;
  together: number | null;
  mine: number | null;
}
export interface TogetherInsight {
  state: DataState;
  spaceId: number;
  name: string;
  members: string[];
  today: string;
  next: LifePlan | null;
  continueWatching: SharedTitle[];
  planned: SharedTitle[];
  calendar: { on: string; time: string | null; title: string; kind: "plan" | "release"; href?: string; done?: boolean }[];
  favourites: RankRow[];
  recent: { day: string; mediaId: number; title: string; href: string; what: string }[];
  mutual: { mediaId: number; title: string; href: string; evidence: Evidence[] }[];
  rankings: RankRow[];
  retrospectives: Retro[];
  slots: (Slot & { label: string })[];
  nextSlot: { on: string; from: string; to: string } | null;
  counts: { active: number; planned: number; finished: number; marks30: number };
  rules: string[];
}

const RULES = [
  "Built only from what you've recorded for this space.",
  "Watching something together is never taken to mean anyone else likes it.",
  "Member ratings are the ones you entered for them, shown as such.",
  "Shared progress stays separate from your own unless you sync it yourself.",
];

export function togetherInsight(spaceId: number, db: DB = getDb()): TogetherInsight | { state: "unavailable"; spaceId: number } {
  const sp = db.prepare(`SELECT id, name FROM space WHERE id = ?`).get(spaceId) as { id: number; name: string } | undefined;
  if (!sp) return { state: "unavailable", spaceId };
  const tz = timeZoneOf(db);
  const today = todayIn(tz);
  const members = (db.prepare(`SELECT p.name FROM space_member sm JOIN person p ON p.id = sm.person_id WHERE sm.space_id = ? ORDER BY p.name`).all(spaceId) as { name: string }[]).map((r) => r.name);
  const items = db
    .prepare(`SELECT si.media_id id, si.list, si.position, m.title, m.type, m.year, m.poster_url posterUrl FROM space_item si JOIN media m ON m.id = si.media_id WHERE si.space_id = ? ORDER BY si.list, si.position`)
    .all(spaceId) as { id: number; list: SharedTitle["list"]; position: number; title: string; type: MediaType; year: number | null; posterUrl: string | null }[];

  // Shared marks and sessions, with their timestamps.
  const epMarks = db
    .prepare(`SELECT s.media_id mid, se.marked_at at FROM shared_episode se JOIN episode e ON e.id = se.episode_id JOIN segment s ON s.id = e.segment_id WHERE se.space_id = ?`)
    .all(spaceId) as { mid: number; at: string | null }[];
  const unitMarks = db.prepare(`SELECT u.media_id mid, su.marked_at at FROM shared_unit su JOIN reading_unit u ON u.id = su.unit_id WHERE su.space_id = ?`).all(spaceId) as { mid: number; at: string | null }[];
  const sessions = db.prepare(`SELECT media_id mid, COALESCE(ended_at, started_at) at, duration_min min, kind FROM activity_session WHERE space_id = ? AND ended_at IS NOT NULL`).all(spaceId) as { mid: number; at: string | null; min: number | null; kind: string }[];
  const marksBy = new Map<number, string[]>();
  for (const m of [...epMarks, ...unitMarks]) {
    const d = localDay(m.at, tz);
    if (d) (marksBy.get(m.mid) ?? marksBy.set(m.mid, []).get(m.mid)!).push(d);
  }
  const sessBy = new Map<number, { days: string[]; min: number }>();
  for (const s of sessions) {
    const d = localDay(s.at, tz);
    const v = sessBy.get(s.mid) ?? { days: [], min: 0 };
    if (d) v.days.push(d);
    v.min += s.min ?? 0;
    sessBy.set(s.mid, v);
  }
  const lastOf = (mid: number) => [...(marksBy.get(mid) ?? []), ...(sessBy.get(mid)?.days ?? [])].sort().at(-1) ?? null;
  const firstOf = (mid: number) => [...(marksBy.get(mid) ?? []), ...(sessBy.get(mid)?.days ?? [])].sort()[0] ?? null;

  const progress = (id: number, type: MediaType, list: string) => {
    if (type === "tv" || type === "anime") {
      const r = db.prepare(`SELECT COUNT(e.id) total, SUM(se.episode_id IS NOT NULL) done FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN shared_episode se ON se.episode_id = e.id AND se.space_id = ? WHERE s.media_id = ? AND (e.air_date IS NULL OR e.air_date <= ?)`).get(spaceId, id, today) as { total: number; done: number | null };
      if (r.total) return { done: r.done ?? 0, total: r.total };
    }
    if (type === "manga" || type === "comic" || type === "book") {
      const r = db.prepare(`SELECT COUNT(u.id) total, SUM(su.unit_id IS NOT NULL) done FROM reading_unit u LEFT JOIN shared_unit su ON su.unit_id = u.id AND su.space_id = ? WHERE u.media_id = ? AND u.kind IN ('chapter','issue')`).get(spaceId, id) as { total: number; done: number | null };
      if (r.total) return { done: r.done ?? 0, total: r.total };
    }
    return { done: list === "done" ? 1 : 0, total: 1 };
  };
  const shared = items.map((i): SharedTitle => {
    const p = progress(i.id, i.type, i.list);
    const unit = i.type === "tv" || i.type === "anime" ? "episodes" : i.type === "manga" ? "chapters" : i.type === "comic" ? "issues" : "";
    return {
      key: `media:${i.id}`, mediaId: i.id, type: i.type, title: i.title, year: i.year, posterUrl: i.posterUrl, href: mediaHref(i), origin: "library",
      line: unit && p.total > 1 ? `${p.done} of ${p.total} ${unit} together` : i.list === "done" ? "Finished together" : i.list === "active" ? "In progress together" : "Planned together",
      list: i.list, shared: p, lastTogether: lastOf(i.id),
    };
  });
  const continueWatching = shared.filter((s) => s.list === "active").sort((a, b) => (b.lastTogether ?? "").localeCompare(a.lastTogether ?? ""));
  const planned = shared.filter((s) => s.list === "watchlist");

  // Calendar: plans for this space and releases for its titles, next 30 days.
  const horizon = addDays(today, 30);
  const calendar: TogetherInsight["calendar"] = [
    ...(db.prepare(`SELECT p.starts_on on_, p.start_time t, p.title, p.done_at, p.media_id, m.type FROM plan_event p LEFT JOIN media m ON m.id = p.media_id WHERE p.space_id = ? AND p.starts_on BETWEEN ? AND ? ORDER BY p.starts_on, p.start_time`).all(spaceId, today, horizon) as { on_: string; t: string | null; title: string; done_at: string | null; media_id: number | null; type: MediaType | null }[]).map(
      (p) => ({ on: p.on_, time: p.t, title: p.title, kind: "plan" as const, href: p.media_id && p.type ? mediaHref({ id: p.media_id, type: p.type, title: p.title }) : undefined, done: !!p.done_at }),
    ),
    ...(db.prepare(`SELECT e.date, e.kind, m.id, m.title, m.type FROM release_event e JOIN media m ON m.id = e.media_id JOIN space_item si ON si.media_id = m.id AND si.space_id = ? WHERE si.list <> 'done' AND e.precision = 'day' AND e.status IN ('scheduled','delayed') AND e.date BETWEEN ? AND ? ORDER BY e.date`).all(spaceId, today, horizon) as { date: string; kind: string; id: number; title: string; type: MediaType }[]).map(
      (r) => ({ on: r.date, time: null, title: `${r.title}: ${r.kind === "episode" ? "new episode" : r.kind === "premiere" ? "premiere" : r.kind === "finale" ? "finale" : "release"}`, kind: "release" as const, href: mediaHref(r) }),
    ),
  ].sort((a, b) => a.on.localeCompare(b.on) || (a.time ?? "").localeCompare(b.time ?? ""));

  // Shared ratings: collaborative rankings and favourites.
  const ratingRows = db.prepare(`SELECT sr.media_id mid, sr.rater, sr.rating, m.title, m.type FROM shared_rating sr JOIN media m ON m.id = sr.media_id WHERE sr.space_id = ? AND sr.rating IS NOT NULL`).all(spaceId) as { mid: number; rater: string; rating: number; title: string; type: MediaType }[];
  const rankMap = new Map<number, RankRow>();
  for (const r of ratingRows) {
    const row = rankMap.get(r.mid) ?? { mediaId: r.mid, title: r.title, type: r.type, href: mediaHref({ id: r.mid, type: r.type, title: r.title }), together: null, byRater: [], mean: 0, n: 0 };
    if (r.rater === "together") row.together = r.rating;
    else row.byRater.push({ rater: r.rater, rating: r.rating });
    rankMap.set(r.mid, row);
  }
  const rankings = [...rankMap.values()]
    .map((r) => {
      const all = [...(r.together != null ? [r.together] : []), ...r.byRater.map((b) => b.rating)];
      return { ...r, n: all.length, mean: Math.round((all.reduce((s, x) => s + x, 0) / all.length) * 100) / 100 };
    })
    .sort((a, b) => b.mean - a.mean || b.n - a.n || a.title.localeCompare(b.title));
  const favourites = rankings.filter((r) => (r.together ?? 0) >= 4 || (r.byRater.length >= 2 && r.byRater.every((b) => b.rating >= 4))).slice(0, 8);

  // Mutual interest: only explicit signals (ratings you entered for 2+ raters, all ≥ 4; or titles
  // planned together that you've also queued personally).
  const mutual: TogetherInsight["mutual"] = [];
  for (const r of rankings) {
    if (r.byRater.length >= 2 && r.byRater.every((b) => b.rating >= 4)) mutual.push({ mediaId: r.mediaId, title: r.title, href: r.href, evidence: r.byRater.map((b) => ({ text: `${b.rater}: ${b.rating}★ (entered by you)` })) });
  }
  const myQueue = new Set((db.prepare(`SELECT media_id FROM queue_item WHERE space_id IS NULL UNION SELECT media_id FROM review WHERE status = 'plan'`).all() as { media_id: number }[]).map((r) => r.media_id));
  for (const p of planned) if (myQueue.has(p.mediaId!) && !mutual.some((m) => m.mediaId === p.mediaId)) mutual.push({ mediaId: p.mediaId!, title: p.title, href: p.href!, evidence: [{ text: "Planned in this space" }, { text: "Also on your own queue or plan-to list" }] });

  // Recent shared activity, last 30 days, grouped per title and day.
  const since = addDays(today, -29);
  const titleOf = new Map(items.map((i) => [i.id, i]));
  const extra = (mid: number) => titleOf.get(mid) ?? (db.prepare(`SELECT id, title, type FROM media WHERE id = ?`).get(mid) as { id: number; title: string; type: MediaType } | undefined);
  const recentMap = new Map<string, { day: string; mid: number; eps: number; units: number; sess: number; min: number }>();
  const bump = (mid: number, at: string | null, k: "eps" | "units" | "sess", min = 0) => {
    const d = localDay(at, tz);
    if (!d || d < since || d > today) return;
    const key = `${d}|${mid}`;
    const v = recentMap.get(key) ?? { day: d, mid, eps: 0, units: 0, sess: 0, min: 0 };
    v[k]++;
    v.min += min;
    recentMap.set(key, v);
  };
  for (const m of epMarks) bump(m.mid, m.at, "eps");
  for (const m of unitMarks) bump(m.mid, m.at, "units");
  for (const s of sessions) bump(s.mid, s.at, "sess", s.min ?? 0);
  const recent = [...recentMap.values()]
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, 20)
    .flatMap((v) => {
      const t = extra(v.mid);
      if (!t) return [];
      const parts = [v.eps && `${v.eps} episode${v.eps === 1 ? "" : "s"}`, v.units && `${v.units} chapter${v.units === 1 ? "" : "s"}/issue${v.units === 1 ? "" : "s"}`, v.sess && `${v.sess} session${v.sess === 1 ? "" : "s"}${v.min ? ` (${Math.round(v.min)} min recorded)` : ""}`].filter(Boolean);
      return [{ day: v.day, mediaId: v.mid, title: t.title, href: mediaHref(t), what: parts.join(", ") }];
    });
  const marks30 = [...recentMap.values()].reduce((s, v) => s + v.eps + v.units + v.sess, 0);

  // Retrospectives: finished together.
  const myRatings = new Map((db.prepare(`SELECT media_id, rating FROM review WHERE rating IS NOT NULL`).all() as { media_id: number; rating: number }[]).map((r) => [r.media_id, r.rating]));
  const retrospectives: Retro[] = items
    .filter((i) => i.list === "done")
    .map((i) => {
      const first = firstOf(i.id);
      const last = lastOf(i.id);
      const s = sessBy.get(i.id);
      return {
        mediaId: i.id, title: i.title, type: i.type, href: mediaHref(i), firstTogether: first, lastTogether: last,
        days: first && last ? Math.round((Date.parse(last) - Date.parse(first)) / 86_400_000) + 1 : 0,
        marks: marksBy.get(i.id)?.length ?? 0, sessions: s?.days.length ?? 0, sessionMin: Math.round(s?.min ?? 0),
        together: rankMap.get(i.id)?.together ?? null, mine: myRatings.get(i.id) ?? null,
      };
    })
    .sort((a, b) => (b.lastTogether ?? "").localeCompare(a.lastTogether ?? ""));

  const slots = listSlots(spaceId, db).map((s) => ({ ...s, label: `${WEEKDAYS[s.weekday]} ${hhmm(s.startMin)}–${hhmm(s.endMin)}` }));
  const ns = nextSlot(spaceId, today, db);
  const next = continueWatching.length || planned.length ? plan("together", { spaceId }, db) : null;
  const hasAny = items.length > 0 || ratingRows.length > 0 || sessions.length > 0;
  return {
    state: hasAny ? "ok" : "empty",
    spaceId, name: sp.name, members, today, next, continueWatching, planned, calendar, favourites, recent, mutual, rankings, retrospectives, slots,
    nextSlot: ns ? { on: ns.on, from: hhmm(ns.slot.startMin), to: hhmm(ns.slot.endMin) } : null,
    counts: { active: continueWatching.length, planned: planned.length, finished: retrospectives.length, marks30 },
    rules: RULES,
  };
}
