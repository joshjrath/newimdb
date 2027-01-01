import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, mediaRef, newUid, now, one } from "./util";
import { noteQueueChange } from "../../s5/bridge/hooks";

/** The queue: what to do next, in priority lanes, across every kind. space_id = a shared queue. */
export const LANES = ["up_next", "high", "normal", "someday"] as const;
export type Lane = (typeof LANES)[number];
export const LANE_LABEL: Record<Lane, string> = { up_next: "Up next", high: "High priority", normal: "Queue", someday: "Someday" };

export interface QueueItem {
  id: number;
  mediaId: number;
  spaceId: number | null;
  lane: Lane;
  position: number;
  note: string;
  addedAt: string;
  title: string;
  type: string;
  year: number | null;
  posterUrl: string | null;
  runtimeMin: number | null;
  status: string | null;
  rating: number | null;
  /** How much is left, in the title's own unit (never converted between kinds). */
  remaining: { amount: number; unit: "episodes" | "chapters" | "issues" | "pages" | "minutes" | "percent" } | null;
}
const SQL = `SELECT q.id, q.media_id AS mediaId, q.space_id AS spaceId, q.lane, q.position, q.note, q.added_at AS addedAt, m.title, m.type, m.year, m.poster_url AS posterUrl, m.runtime_min AS runtimeMin, r.status, r.rating,
  CASE WHEN m.type IN ('tv','anime') THEN (SELECT COUNT(*) FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = m.id AND COALESCE(a.state,'unwatched') = 'unwatched' AND (e.air_date IS NULL OR e.air_date <= date('now'))) END AS eps,
  CASE WHEN m.type IN ('manga','comic','book') THEN (SELECT COUNT(*) FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = m.id AND u.kind IN ('chapter','issue') AND COALESCE(k.state,'unread') = 'unread') END AS units,
  (SELECT page_count FROM media_detail WHERE media_id = m.id) AS pages,
  (SELECT position FROM run WHERE media_id = m.id AND outcome IN ('active','paused') AND position_unit = 'page' ORDER BY number DESC LIMIT 1) AS atPage,
  (SELECT percent FROM run WHERE media_id = m.id AND outcome IN ('active','paused') ORDER BY number DESC LIMIT 1) AS pct
  FROM queue_item q JOIN media m ON m.id = q.media_id LEFT JOIN review r ON r.media_id = m.id`;
type Raw = Omit<QueueItem, "remaining"> & { eps: number | null; units: number | null; pages: number | null; atPage: number | null; pct: number | null };
function remaining(r: Raw): QueueItem["remaining"] {
  if (r.type === "movie") return r.runtimeMin ? { amount: r.runtimeMin, unit: "minutes" } : null;
  if (r.eps != null) return { amount: r.eps, unit: "episodes" };
  if (r.units) return { amount: r.units, unit: r.type === "comic" ? "issues" : "chapters" };
  if (r.type === "book" && r.pages) return { amount: Math.max(0, r.pages - (r.atPage ?? 0)), unit: "pages" };
  if (r.type === "game" && r.pct != null) return { amount: 100 - r.pct, unit: "percent" };
  return null;
}
export function listQueue(spaceId: number | null = null, db = getDb()): QueueItem[] {
  return all<Raw>(db, `${SQL} WHERE q.space_id IS ? ORDER BY CASE q.lane WHEN 'up_next' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, q.position`, spaceId).map(({ eps, units, pages, atPage, pct, ...r }) => ({ ...r, remaining: remaining({ ...r, eps, units, pages, atPage, pct } as Raw) }));
}
export const queuedIds = (db = getDb()) => new Set(all<{ media_id: number }>(db, `SELECT media_id FROM queue_item WHERE space_id IS NULL`).map((r) => r.media_id));

export function enqueue(mediaId: number, lane: Lane = "normal", opts: { spaceId?: number | null; note?: string } = {}, db = getDb()): QueueItem[] {
  mediaRef(db, mediaId);
  if (!LANES.includes(lane)) throw new RepoError("invalid", "Unknown lane.");
  const space = opts.spaceId ?? null;
  db.transaction(() => {
    const pos = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(position), -1) + 1 n FROM queue_item WHERE space_id IS ? AND lane = ?`, space, lane)!.n);
    const cur = one(db, `SELECT id FROM queue_item WHERE media_id = ? AND space_id IS ?`, mediaId, space);
    if (cur) db.prepare(`UPDATE queue_item SET lane = ?, position = ?, updated_at = ? WHERE id = ?`).run(lane, pos, now(), cur.id);
    else db.prepare(`INSERT INTO queue_item (uid, media_id, space_id, lane, position, note, added_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(newUid(), mediaId, space, lane, pos, opts.note ?? "", now(), now());
    audit(db, "enqueue", "media", mediaId, { lane, space });
  })();
  return listQueue(space, db);
}
export function dequeue(mediaId: number, spaceId: number | null = null, db = getDb()) {
  const n = db.prepare(`DELETE FROM queue_item WHERE media_id = ? AND space_id IS ?`).run(mediaId, spaceId).changes;
  if (n && spaceId == null) noteQueueChange(mediaId, "delete", db); // bridge feeds see the removal

  return listQueue(spaceId, db);
}
export interface QueueLayout {
  lanes: Partial<Record<Lane, number[]>>;
}
/** Save the whole arrangement (drag and drop, or the move buttons). Returns the previous layout for undo. */
export function arrangeQueue(layout: QueueLayout, spaceId: number | null = null, db = getDb()): QueueLayout {
  const before: QueueLayout = { lanes: {} };
  for (const i of listQueue(spaceId, db)) (before.lanes[i.lane] ??= []).push(i.mediaId);
  db.transaction(() => {
    const up = db.prepare(`UPDATE queue_item SET lane = ?, position = ?, updated_at = ? WHERE media_id = ? AND space_id IS ?`);
    for (const lane of LANES) (layout.lanes[lane] ?? []).forEach((m, i) => up.run(lane, i, now(), m, spaceId));
  })();
  return before;
}
export const setQueueNote = (mediaId: number, note: string, spaceId: number | null = null, db = getDb()) =>
  void db.prepare(`UPDATE queue_item SET note = ?, updated_at = ? WHERE media_id = ? AND space_id IS ?`).run(note.slice(0, 500), now(), mediaId, spaceId);

// ---- "What should I do tonight?", backlog intelligence, travel planner ----------------------

export interface Suggestion {
  mediaId: number;
  title: string;
  type: string;
  posterUrl: string | null;
  plan: string;
  /** Known length of what's suggested; null when it can't be known (reading/playing time is never guessed). */
  minutes: number | null;
  reasons: string[];
}

const EP_MIN: Record<string, number> = { tv: 40, anime: 24 };

/**
 * Picks for tonight from your queue and what you're in the middle of. Length is only used when
 * it's actually known (a film's runtime, episodes × their runtime); games and reading are
 * suggested as a session of the time you have, never claimed to "fit".
 */
export function tonight(opts: { minutes: number; kinds?: string[]; spaceId?: number | null }, db = getDb()): Suggestion[] {
  const q = listQueue(opts.spaceId ?? null, db);
  const active = all<{ id: number; title: string; type: string; posterUrl: string | null; runtimeMin: number | null; last: string | null }>(
    db,
    `SELECT m.id, m.title, m.type, m.poster_url AS posterUrl, m.runtime_min AS runtimeMin, r.last_watched_at AS last FROM media m JOIN review r ON r.media_id = m.id WHERE r.status = 'watching' ORDER BY r.last_watched_at DESC LIMIT 40`,
  );
  const seen = new Set<number>();
  const out: (Suggestion & { score: number })[] = [];
  const consider = (m: { id: number; title: string; type: string; posterUrl: string | null; runtimeMin: number | null }, lane: Lane | "active", extra: string[] = []) => {
    if (seen.has(m.id) || (opts.kinds?.length && !opts.kinds.includes(m.type))) return;
    seen.add(m.id);
    const reasons = [...extra, lane === "active" ? "You're in the middle of it" : `In your ${LANE_LABEL[lane as Lane].toLowerCase()}`];
    let score = { up_next: 40, high: 30, active: 25, normal: 15, someday: 5 }[lane];
    let plan: string;
    let minutes: number | null = null;
    if (m.type === "movie") {
      minutes = m.runtimeMin;
      if (minutes && minutes > opts.minutes) return;
      plan = minutes ? `Watch it (${minutes} min)` : "Watch it (runtime unknown)";
      if (minutes) score += 10;
    } else if (m.type === "tv" || m.type === "anime") {
      const per = m.runtimeMin || EP_MIN[m.type];
      const left = (db.prepare(`SELECT COUNT(*) n FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE s.media_id = ? AND COALESCE(a.state, 'unwatched') = 'unwatched' AND e.air_date IS NOT NULL AND e.air_date <= date('now')`).get(m.id) as { n: number }).n;
      if (!left) return;
      const eps = Math.max(1, Math.min(left, Math.floor(opts.minutes / per)));
      if (per > opts.minutes) return;
      minutes = eps * per;
      plan = `${eps} episode${eps === 1 ? "" : "s"} (~${minutes} min${m.runtimeMin ? "" : ", typical length"})`;
      if (left <= eps) (reasons.push("You could finish it tonight"), (score += 15));
    } else if (m.type === "game") plan = `Play for ${opts.minutes} min`;
    else plan = `Read for ${opts.minutes} min`;
    out.push({ mediaId: m.id, title: m.title, type: m.type, posterUrl: m.posterUrl, plan, minutes, reasons, score });
  };
  for (const i of q) consider({ id: i.mediaId, title: i.title, type: i.type, posterUrl: i.posterUrl, runtimeMin: i.runtimeMin }, i.lane);
  for (const a of active) consider(a, "active", a.last && Date.now() - Date.parse(a.last) > 30 * 86_400_000 ? ["Not touched in a month"] : []);
  return out.sort((a, b) => b.score - a.score).slice(0, 6).map(({ score: _s, ...s }) => s);
}

/** Things worth a look: stalled, nearly done, long-planned. Suggestions only; nothing changes by itself. */
export function backlogInsights(db = getDb(), today = new Date().toISOString().slice(0, 10)) {
  const daysAgo = (d: number) => new Date(Date.parse(today) - d * 86_400_000).toISOString();
  const stalled = all<{ id: number; title: string; type: string; last: string }>(db, `SELECT m.id, m.title, m.type, r.last_watched_at AS last FROM media m JOIN review r ON r.media_id = m.id WHERE r.status = 'watching' AND r.last_watched_at < ? ORDER BY r.last_watched_at LIMIT 12`, daysAgo(60));
  const longPlanned = all<{ id: number; title: string; type: string; since: string }>(db, `SELECT m.id, m.title, m.type, m.created_at AS since FROM media m JOIN review r ON r.media_id = m.id WHERE r.status = 'plan' AND m.created_at < ? ORDER BY m.created_at LIMIT 12`, daysAgo(365));
  const nearlyDone = all<{ id: number; title: string; type: string; pct: number }>(
    db,
    `SELECT m.id, m.title, m.type, CAST(100.0 * SUM(COALESCE(a.state, '') = 'watched') / COUNT(e.id) AS INTEGER) AS pct FROM media m JOIN review r ON r.media_id = m.id JOIN segment s ON s.media_id = m.id JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
     WHERE r.status = 'watching' AND (e.air_date IS NULL OR e.air_date <= date('now')) GROUP BY m.id HAVING COUNT(e.id) > 0 AND pct >= 80 AND pct < 100
     UNION ALL
     SELECT m.id, m.title, m.type, CAST(100.0 * SUM(COALESCE(k.state, '') = 'read') / COUNT(u.id) AS INTEGER) FROM media m JOIN review r ON r.media_id = m.id JOIN reading_unit u ON u.media_id = m.id AND u.kind IN ('chapter', 'issue') LEFT JOIN reading_mark k ON k.unit_id = u.id
     WHERE r.status = 'watching' GROUP BY m.id HAVING COUNT(u.id) > 0 AND CAST(100.0 * SUM(COALESCE(k.state, '') = 'read') / COUNT(u.id) AS INTEGER) BETWEEN 80 AND 99
     UNION ALL
     SELECT m.id, m.title, m.type, CAST(r2.percent AS INTEGER) FROM media m JOIN run r2 ON r2.media_id = m.id WHERE r2.outcome = 'active' AND r2.percent BETWEEN 80 AND 99
     ORDER BY 4 DESC LIMIT 12`,
  );
  const counts = all<{ type: string; n: number }>(db, `SELECT m.type, COUNT(*) n FROM media m JOIN review r ON r.media_id = m.id WHERE r.status = 'plan' GROUP BY m.type`);
  return { stalled, longPlanned, nearlyDone, plannedByKind: counts };
}

/**
 * Travel planner: what to take for a trip of `hours`. Screen items are packed by known length;
 * games and reading are listed with what's left in their own unit (no time guessed for them).
 */
export function travelPlan(opts: { hours: number; kinds?: string[] }, db = getDb()) {
  let budget = Math.max(0, opts.hours * 60);
  const items = listQueue(null, db).filter((i) => !opts.kinds?.length || opts.kinds.includes(i.type));
  const screen: { mediaId: number; title: string; type: string; minutes: number; plan: string }[] = [];
  const untimed: { mediaId: number; title: string; type: string; left: string }[] = [];
  for (const i of items) {
    if (i.type === "movie" && i.runtimeMin && i.runtimeMin <= budget) {
      screen.push({ mediaId: i.mediaId, title: i.title, type: i.type, minutes: i.runtimeMin, plan: "Whole film" });
      budget -= i.runtimeMin;
    } else if ((i.type === "tv" || i.type === "anime") && i.remaining?.unit === "episodes" && i.remaining.amount) {
      const per = i.runtimeMin || EP_MIN[i.type];
      const eps = Math.min(i.remaining.amount, Math.floor(budget / per));
      if (eps > 0) {
        screen.push({ mediaId: i.mediaId, title: i.title, type: i.type, minutes: eps * per, plan: `${eps} episode${eps === 1 ? "" : "s"}` });
        budget -= eps * per;
      }
    } else if (["game", "book", "manga", "comic"].includes(i.type))
      untimed.push({ mediaId: i.mediaId, title: i.title, type: i.type, left: i.remaining ? `${i.remaining.amount} ${i.remaining.unit} left` : "length unknown" });
  }
  return { screen, untimed, minutesPlanned: opts.hours * 60 - budget, minutesFree: budget };
}
