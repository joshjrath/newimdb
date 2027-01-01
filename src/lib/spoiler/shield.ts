import { getDb, type DB } from "../db";

/**
 * Spoiler Shield: one definition of "how far you've got", used everywhere that could reveal
 * something (characters, episode and chapter details, milestones, rankings, recommendations,
 * the Assistant, recaps).
 *
 * Progress is the CONTIGUOUS frontier: the furthest point up to which everything is watched or
 * read (or deliberately skipped). Watching episode 20 out of order does not unlock 2–19; reading
 * a later chapter ahead does not unlock the gap. Each title is its own progress: an adaptation
 * (the anime of a manga, the film of a book) never inherits the other's progress.
 *
 * Positions use the same numbers characters' first appearances use: for shows, the episode's
 * position across the main seasons/cours in order (1, 2, 3…); for manga/comics/books, the unit's
 * sort key in the main continuity.
 *
 * Uncertainty is treated conservatively: something without a known position is hidden on a title
 * you haven't finished unless it's plainly not a spoiler (e.g. a protagonist).
 */

export interface Progress {
  mediaId: number;
  /** Contiguous frontier position, or null if nothing is done from the start. */
  frontier: number | null;
  /** Furthest position touched at all (can be beyond the frontier; never used to unlock). */
  furthest: number | null;
  /** Total known positions (episodes / units). */
  total: number;
  finished: boolean;
  started: boolean;
  /** Reading order not certain for some units: be more careful. */
  orderUncertain: boolean;
}

const MAIN_SEGMENTS = `('season','cour')`;

export function progressFor(mediaIds: number[], db: DB = getDb()): Map<number, Progress> {
  const out = new Map<number, Progress>();
  const ids = [...new Set(mediaIds)].filter((x) => Number.isInteger(x));
  if (!ids.length) return out;
  const ph = ids.map(() => "?").join(",");
  const status = new Map((db.prepare(`SELECT media_id, status FROM review WHERE media_id IN (${ph})`).all(...ids) as { media_id: number; status: string | null }[]).map((r) => [r.media_id, r.status]));
  for (const id of ids) out.set(id, { mediaId: id, frontier: null, furthest: null, total: 0, finished: status.get(id) === "completed", started: false, orderUncertain: false });

  // Screen: episodes of the main seasons/cours, in order.
  const eps = db
    .prepare(
      `SELECT s.media_id AS mediaId, COALESCE(a.state, 'unwatched') AS state FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
        WHERE s.media_id IN (${ph}) AND s.kind IN ${MAIN_SEGMENTS} ORDER BY s.media_id, s.position, s.id, e.number, e.id`,
    )
    .all(...ids) as { mediaId: number; state: string }[];
  walk(out, eps.map((e, i, all) => ({ mediaId: e.mediaId, pos: 0, done: e.state !== "unwatched", touched: e.state === "watched", first: i === 0 || all[i - 1].mediaId !== e.mediaId })), true);

  // Reading: units of the main continuity (no continuity, or the one with the most units), by sort key.
  const units = db
    .prepare(
      `SELECT u.media_id AS mediaId, u.sort_key AS sortKey, COALESCE(u.continuity, '') AS cont, u.order_certain AS certain, COALESCE(k.state, 'unread') AS state
         FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id
        WHERE u.media_id IN (${ph}) AND u.kind IN ('chapter','issue','part') ORDER BY u.media_id, u.sort_key, u.id`,
    )
    .all(...ids) as { mediaId: number; sortKey: number; cont: string; certain: number; state: string }[];
  const byMedia = new Map<number, typeof units>();
  for (const u of units) byMedia.set(u.mediaId, [...(byMedia.get(u.mediaId) ?? []), u]);
  for (const [mediaId, list] of byMedia) {
    const counts = new Map<string, number>();
    for (const u of list) counts.set(u.cont, (counts.get(u.cont) ?? 0) + 1);
    const main = counts.has("") ? "" : [...counts].sort((a, b) => b[1] - a[1])[0][0];
    const mainList = list.filter((u) => u.cont === main);
    const p = out.get(mediaId)!;
    if (mainList.some((u) => !u.certain)) p.orderUncertain = true;
    walk(out, mainList.map((u, i) => ({ mediaId, pos: u.sortKey, done: u.state !== "unread", touched: u.state === "read", first: i === 0 })), false);
  }
  return out;
}

function walk(out: Map<number, Progress>, items: { mediaId: number; pos: number; done: boolean; touched: boolean; first: boolean }[], byIndex: boolean) {
  let idx = 0;
  let open = true;
  for (const it of items) {
    const p = out.get(it.mediaId)!;
    if (it.first) {
      idx = 0;
      open = true;
    }
    idx++;
    const pos = byIndex ? idx : it.pos;
    p.total++;
    if (it.touched) {
      p.started = true;
      p.furthest = p.furthest == null ? pos : Math.max(p.furthest, pos);
    }
    if (open && it.done) p.frontier = pos;
    else open = false;
  }
}

export type RevealReason = "finished" | "within-progress" | "shield-off" | "not-a-spoiler";
export type HideReason = "beyond-progress" | "position-unknown" | "order-uncertain";

/**
 * Should something positioned at `pos` in `mediaId` be hidden?
 * `harmless` marks things that are plainly safe without a position (e.g. a protagonist).
 */
export function shouldHide(
  p: Progress | undefined,
  pos: number | null | undefined,
  opts: { shield: boolean; harmless?: boolean },
): { hidden: boolean; reason: RevealReason | HideReason } {
  if (!opts.shield) return { hidden: false, reason: "shield-off" };
  if (p?.finished) return { hidden: false, reason: "finished" };
  if (pos == null) return opts.harmless ? { hidden: false, reason: "not-a-spoiler" } : { hidden: true, reason: "position-unknown" };
  const f = p?.frontier ?? null;
  if (f != null && pos <= f) return { hidden: false, reason: "within-progress" };
  return { hidden: true, reason: p?.orderUncertain ? "order-uncertain" : "beyond-progress" };
}

/** Human explanation, for "why is this hidden?". */
export function hideExplanation(reason: HideReason | RevealReason) {
  switch (reason) {
    case "beyond-progress": return "Hidden: it's after where you've got to.";
    case "position-unknown": return "Hidden: we don't know where it first appears, and you haven't finished this yet.";
    case "order-uncertain": return "Hidden: the reading order here isn't certain.";
    default: return "";
  }
}
