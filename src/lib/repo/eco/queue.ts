import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, mediaRef, newUid, now, one } from "./util";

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
  remaining: { amount: number; unit: "episodes" | "chapters" | "pages" | "minutes" | "percent" } | null;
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
  if (r.units) return { amount: r.units, unit: "chapters" };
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
  db.prepare(`DELETE FROM queue_item WHERE media_id = ? AND space_id IS ?`).run(mediaId, spaceId);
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
