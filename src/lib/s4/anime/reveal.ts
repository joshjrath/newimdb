import { getDb, type DB } from "../../db";
import { getSettings } from "../../repo/eco/prefs";
import { progressFor, type Progress } from "../../spoiler/shield";

/**
 * Episode positions and the reveal rule for the anime area, built on the shared Spoiler Shield
 * (`progressFor`: the CONTIGUOUS frontier over the main seasons/cours, per title).
 *
 * An episode's details (title, synopsis) are sent only when:
 *  - the shield is off, or
 *  - its position is within your contiguous progress, or
 *  - you have marked that very episode watched (you've seen it, even out of order).
 * A title marked "completed" does NOT reveal episodes you haven't watched (an airing series you
 * marked completed early keeps its later episodes hidden). Episodes outside the main seasons
 * (specials, OVAs, movies) have no position and are revealed only when watched or shield off.
 * Withheld data is OMITTED server-side — never sent and masked in the browser.
 */
export interface RevealCtx {
  shield: boolean;
  progress: Progress | undefined;
  /** episodeId → main-order position (1-based). */
  pos: Map<number, number>;
}

export function shieldOn(db: DB = getDb()) {
  return getSettings(db).spoilerShield !== false;
}

/** Positions for the given episodes of one title (or all main episodes when ids is omitted). */
export function episodePositions(mediaId: number, db: DB = getDb()): Map<number, number> {
  const rows = db
    .prepare(
      `SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) AS pos
         FROM episode e JOIN segment s ON s.id = e.segment_id
        WHERE s.media_id = ? AND s.kind IN ('season','cour')`,
    )
    .all(mediaId) as { id: number; pos: number }[];
  return new Map(rows.map((r) => [r.id, r.pos]));
}

export function revealCtx(mediaId: number, db: DB = getDb()): RevealCtx {
  return { shield: shieldOn(db), progress: progressFor([mediaId], db).get(mediaId), pos: episodePositions(mediaId, db) };
}

export function episodeRevealed(ctx: RevealCtx, episodeId: number, watched: boolean): boolean {
  if (!ctx.shield || watched) return true;
  const p = ctx.pos.get(episodeId);
  const f = ctx.progress?.frontier ?? null;
  return p != null && f != null && p <= f;
}

/** A range starting at `startPos` is "reached" when its first episode is at most one past your frontier. */
export function rangeReached(ctx: RevealCtx, startPos: number | null): boolean {
  if (!ctx.shield) return true;
  if (startPos == null) return false;
  return startPos <= (ctx.progress?.frontier ?? 0) + 1;
}
