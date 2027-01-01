import { getDb, type DB } from "../db";

/**
 * Spoiler Shield: one definition of "how far you've got", used everywhere that could reveal
 * something (characters, episode and chapter details, milestones, rankings, recommendations,
 * the Assistant, search, notifications, recaps). See docs/sprint04/SPOILER_ARCHITECTURE.md.
 *
 * Progress is the CONTIGUOUS frontier: the furthest point up to which everything is watched or
 * read (or deliberately skipped). Watching episode 20 out of order does not unlock 2–19; reading
 * a later chapter ahead does not unlock the gap. Each title is its own progress: an adaptation
 * (the anime of a manga, the film of a book) never inherits the other's progress, and each
 * reading continuity (main story, alternate universe…) has its own frontier.
 *
 * Positions: for shows, the episode's index across the main seasons/cours in order (1, 2, 3…);
 * for manga/comics/books, the unit's sort key in its continuity.
 *
 * "Completed" is not "reveal everything": a title you marked completed reveals what has been
 * released (undated parts count as released) — episodes or chapters dated in the future (an
 * airing show) stay hidden — and, when you track per episode/chapter, only up to your own
 * contiguous frontier (a completed status contradicted by gaps is not trusted). Anything without a known position stays hidden on a title you haven't fully
 * completed — no role (not even protagonist) is assumed safe.
 */

export interface ContinuityProgress {
  frontier: number | null;
  total: number;
  orderUncertain: boolean;
}

export interface Progress {
  mediaId: number;
  /** Contiguous frontier position, or null if nothing is done from the start. */
  frontier: number | null;
  /** Furthest position touched at all (can be beyond the frontier; never used to unlock on its own). */
  furthest: number | null;
  /** Total known positions (episodes / units). */
  total: number;
  /** The title's status is "completed". */
  finished: boolean;
  started: boolean;
  /** Reading order not certain for some units: be more careful. */
  orderUncertain: boolean;
  /** Effective reveal limit (≥ frontier): on a completed title, the last watched/aired position. */
  limit: number | null;
  /** Everything about this title may be shown (completed, nothing known beyond the limit). */
  revealAll: boolean;
  /** Some main-run position is marked watched/read/skipped (per-episode tracking exists). */
  tracked?: boolean;
  /**
   * Marked completed, but your own tracking stops before the last released part (e.g. only
   * episode 1 ticked on a 24-episode show marked completed). Contradictory progress is treated
   * conservatively: only the contiguous frontier counts, as if the title weren't completed.
   */
  completionUnverified?: boolean;
  /** Which continuity `frontier` describes ('main' for shows and the main reading continuity). */
  continuity: string;
  /** Other reading continuities, each with its own frontier. */
  continuities: Record<string, ContinuityProgress>;
}

const MAIN_SEGMENTS = `('season','cour')`;

export function progressFor(mediaIds: number[], db: DB = getDb(), today = new Date().toISOString().slice(0, 10)): Map<number, Progress> {
  const out = new Map<number, Progress>();
  const ids = [...new Set(mediaIds)].filter((x) => Number.isInteger(x));
  if (!ids.length) return out;
  const ph = ids.map(() => "?").join(",");
  const status = new Map((db.prepare(`SELECT media_id, status FROM review WHERE media_id IN (${ph})`).all(...ids) as { media_id: number; status: string | null }[]).map((r) => [r.media_id, r.status]));
  for (const id of ids)
    out.set(id, { mediaId: id, frontier: null, furthest: null, total: 0, finished: status.get(id) === "completed", started: false, orderUncertain: false, limit: null, revealAll: false, tracked: false, completionUnverified: false, continuity: "main", continuities: {} });

  // Screen: episodes of the main seasons/cours, in order.
  const eps = db
    .prepare(
      `SELECT s.media_id AS mediaId, COALESCE(a.state, 'unwatched') AS state, e.air_date AS air FROM segment s JOIN episode e ON e.segment_id = s.id LEFT JOIN episode_assessment a ON a.episode_id = e.id
        WHERE s.media_id IN (${ph}) AND s.kind IN ${MAIN_SEGMENTS} ORDER BY s.media_id, s.position, s.id, e.number, e.id`,
    )
    .all(...ids) as { mediaId: number; state: string; air: string | null }[];
  const aired = new Map<number, number>();
  {
    let idx = 0;
    let prev = -1;
    for (const e of eps) {
      if (e.mediaId !== prev) { idx = 0; prev = e.mediaId; }
      idx++;
      // Aired (or undated) episodes form a prefix: an undated one after a future one isn't "aired".
      if ((e.air == null || e.air <= today) && (aired.get(e.mediaId) ?? 0) === idx - 1) aired.set(e.mediaId, idx);
    }
  }
  walk(out, eps.map((e, i, all) => ({ mediaId: e.mediaId, pos: 0, done: e.state !== "unwatched", touched: e.state === "watched", first: i === 0 || all[i - 1].mediaId !== e.mediaId })), true);
  const screenIds = new Set(eps.map((e) => e.mediaId));

  // Reading: units by continuity. The main continuity is the unnamed one, or the one with most units.
  const units = db
    .prepare(
      `SELECT u.media_id AS mediaId, u.sort_key AS sortKey, COALESCE(NULLIF(TRIM(u.continuity), ''), 'main') AS cont, u.order_certain AS certain, COALESCE(k.state, 'unread') AS state, u.released_on AS rel
         FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id
        WHERE u.media_id IN (${ph}) AND u.kind IN ('chapter','issue','part') ORDER BY u.media_id, u.sort_key, u.id`,
    )
    .all(...ids) as { mediaId: number; sortKey: number; cont: string; certain: number; state: string; rel: string | null }[];
  const byMedia = new Map<number, typeof units>();
  for (const u of units) {
    const l = byMedia.get(u.mediaId);
    if (l) l.push(u);
    else byMedia.set(u.mediaId, [u]);
  }
  for (const [mediaId, list] of byMedia) {
    const main = mainContinuityOf(list);
    const p = out.get(mediaId)!;
    const groups = new Map<string, typeof list>();
    for (const u of list) groups.set(u.cont, [...(groups.get(u.cont) ?? []), u]);
    for (const [cont, g] of groups) {
      const tmp = new Map<number, Progress>([[mediaId, { ...p, frontier: null, furthest: null, total: 0, started: false, orderUncertain: false, tracked: false }]]);
      walk(tmp, g.map((u, i) => ({ mediaId, pos: u.sortKey, done: u.state !== "unread", touched: u.state === "read", first: i === 0 })), false);
      const t = tmp.get(mediaId)!;
      const uncertain = g.some((u) => !u.certain);
      if (cont === main && !screenIds.has(mediaId)) {
        Object.assign(p, { frontier: t.frontier, furthest: t.furthest, total: t.total, started: t.started, orderUncertain: uncertain, tracked: t.tracked });
        const rel = g.filter((u) => u.rel == null || u.rel <= today);
        aired.set(mediaId, rel.length === g.length ? Infinity : rel.length ? rel[rel.length - 1].sortKey : 0);
      }
      p.continuities[cont === main ? "main" : cont] = { frontier: t.frontier, total: t.total, orderUncertain: uncertain };
      if (t.started) p.started = true;
    }
  }

  // Still airing per the anime catalogue: a completed mark never reveals everything.
  let airing = new Set<number>();
  try {
    airing = new Set((db.prepare(`SELECT m.id FROM media m JOIN anime_catalog c ON c.anilist_id = m.anilist_id WHERE m.id IN (${ph}) AND c.status IN ('RELEASING','NOT_YET_RELEASED')`).all(...ids) as { id: number }[]).map((r) => r.id));
  } catch {
    /* no catalogue in older schemas */
  }

  // Effective reveal limit.
  for (const p of out.values()) {
    p.limit = p.frontier;
    if (!p.finished) continue;
    if (p.total === 0) {
      // Nothing positioned to be careful about (a film, a book without chapters): fully revealed
      // — unless the catalogue says it is still airing.
      if (airing.has(p.mediaId)) continue;
      p.revealAll = true;
      p.limit = Infinity;
      continue;
    }
    const lastAired = aired.get(p.mediaId) ?? 0;
    const maxPos = screenIds.has(p.mediaId) ? p.total : Math.max(...(byMedia.get(p.mediaId) ?? []).filter((u) => u.cont === mainContinuityOf(byMedia.get(p.mediaId)!)).map((u) => u.sortKey), 0);
    // Completed: everything released so far (undated parts count as released). Episodes or
    // chapters dated in the future stay hidden. When you track per episode/chapter, your own
    // contiguous frontier is the evidence: a completed status with gaps before the last released
    // part is uncertain progress and is NOT trusted (only the frontier counts). Watching ahead
    // out of order never extends the limit.
    const released = lastAired === Infinity ? Number.MAX_SAFE_INTEGER : lastAired;
    if (p.tracked) {
      p.completionUnverified = (p.frontier ?? 0) < Math.min(released, maxPos);
      p.limit = p.frontier;
    } else p.limit = released;
    p.revealAll = !airing.has(p.mediaId) && !p.completionUnverified && (p.limit ?? 0) >= maxPos && Object.keys(p.continuities).length <= 1;
  }
  return out;
}

function mainContinuityOf(list: { cont: string }[]) {
  const counts = new Map<string, number>();
  for (const u of list) counts.set(u.cont, (counts.get(u.cont) ?? 0) + 1);
  // NULL, '' and 'main' are all normalised to "main" by the query; otherwise the largest one.
  return counts.has("main") ? "main" : [...counts].sort((a, b) => b[1] - a[1])[0][0];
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
    if (it.done) p.tracked = true;
    if (it.touched) {
      p.started = true;
      p.furthest = p.furthest == null ? pos : Math.max(p.furthest, pos);
    }
    if (open && it.done) p.frontier = pos;
    else open = false;
  }
}

export type RevealReason = "finished" | "within-progress" | "shield-off" | "not-a-spoiler";
export type HideReason = "beyond-progress" | "position-unknown" | "order-uncertain" | "other-continuity" | "not-yet-aired";

export interface HideOpts {
  shield: boolean;
  /**
   * @deprecated Sprint 04: roles are never assumed safe. Accepted for compatibility and ignored.
   */
  harmless?: boolean;
  /** How sure the position is. 'approximate' needs one step of margin. */
  certainty?: "exact" | "approximate" | "unknown" | null;
  /** Reading continuity the position belongs to ('main' / null = the title's main one). */
  continuity?: string | null;
}

/** Should something positioned at `pos` in a title be hidden? Unknown → hidden (unless fully completed). */
export function shouldHide(p: Progress | undefined, pos: number | null | undefined, opts: HideOpts): { hidden: boolean; reason: RevealReason | HideReason } {
  if (!opts.shield) return { hidden: false, reason: "shield-off" };
  if (p?.revealAll) return { hidden: false, reason: "finished" };
  if (pos == null || !Number.isFinite(pos)) return { hidden: true, reason: "position-unknown" };
  // Unknown certainty: the position can't be relied on, so it waits until the title is fully revealed.
  if (opts.certainty === "unknown") return { hidden: true, reason: "order-uncertain" };
  let limit: number | null = p?.limit ?? p?.frontier ?? null;
  let uncertain = p?.orderUncertain ?? false;
  const oc = opts.continuity?.trim();
  const cont = oc && oc !== "main" ? oc : null;
  if (cont) {
    const c = p?.continuities[cont];
    if (!c) return { hidden: true, reason: "other-continuity" };
    limit = c.frontier;
    uncertain = c.orderUncertain;
  }
  const need = opts.certainty === "approximate" ? pos + 1 : pos;
  if (limit != null && need <= limit) return { hidden: false, reason: "within-progress" };
  return { hidden: true, reason: uncertain ? "order-uncertain" : cont ? "other-continuity" : p?.finished && !p.completionUnverified ? "not-yet-aired" : "beyond-progress" };
}

/** Human explanation, for "why is this hidden?". */
export function hideExplanation(reason: HideReason | RevealReason) {
  switch (reason) {
    case "beyond-progress": return "Hidden: it's after where you've got to.";
    case "position-unknown": return "Hidden: we don't know where it first appears, and you haven't finished this yet.";
    case "order-uncertain": return "Hidden: the reading order here isn't certain.";
    case "other-continuity": return "Hidden: it belongs to a continuity you haven't reached.";
    case "not-yet-aired": return "Hidden: it's after the last part you watched or read, even though the title is marked completed.";
    default: return "";
  }
}
