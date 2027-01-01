import { getDb, type DB } from "../../db";
import { episodePositions as guardEpisodePositions, ownDetailsRevealed, positionRevealed, shieldOn as guardShieldOn } from "../../spoiler/guard";
import { progressFor, type Progress } from "../../spoiler/shield";

/**
 * The anime area's view of the ONE spoiler rule in src/lib/spoiler/guard.ts. Nothing here decides
 * on its own: a RevealCtx caches, per title, the shared `Progress` and main-order positions, and
 * every check goes through `positionRevealed` (the guard's decision) — so the anime pages, the
 * Universe Explorer and every other surface agree.
 *
 * - An episode's own details (title, synopsis) are sent when its position is revealed, or when
 *   you watched that very episode (out of order included). Skipped episodes don't count.
 * - A title marked "completed" reveals released episodes only when your own episode ticks agree;
 *   ticks with gaps (an airing series you marked completed early) keep later episodes hidden,
 *   and future-dated episodes are always hidden.
 * - Specials, OVAs and films have no main-order position: revealed only once watched.
 * - A range (arc) is "reached" when its first episode is within your progress (not one ahead).
 * Withheld data is OMITTED server-side — never sent and masked in the browser.
 */
export interface RevealCtx {
  shield: boolean;
  progress: Progress | undefined;
  /** episodeId → main-order position (1-based). */
  pos: Map<number, number>;
}

export function shieldOn(db: DB = getDb()) {
  return guardShieldOn(db);
}

/** Main-order positions of a title's episodes (the guard's definition). */
export function episodePositions(mediaId: number, db: DB = getDb()): Map<number, number> {
  return guardEpisodePositions(mediaId, db);
}

export function revealCtx(mediaId: number, db: DB = getDb()): RevealCtx {
  return { shield: shieldOn(db), progress: progressFor([mediaId], db).get(mediaId), pos: episodePositions(mediaId, db) };
}

/** Position of a main-run episode revealed (guard rule)? Off-main or unknown episodes → false. */
function mainPositionRevealed(ctx: RevealCtx, pos: number | null | undefined): boolean {
  return positionRevealed(ctx.progress, pos == null ? null : { pos, continuity: "main" });
}

/**
 * May this episode's own details be sent? `watched` must mean state === 'watched' for that exact
 * episode (skipped doesn't count).
 */
export function episodeRevealed(ctx: RevealCtx, episodeId: number, watched: boolean): boolean {
  if (!ctx.shield) return true;
  return ownDetailsRevealed(mainPositionRevealed(ctx, ctx.pos.get(episodeId)), watched);
}

/** A range starting at main-order `startPos` is "reached" when that first episode is within your progress. */
export function rangeReached(ctx: RevealCtx, startPos: number | null): boolean {
  if (!ctx.shield) return true;
  return mainPositionRevealed(ctx, startPos);
}

/** Resolve a main-order position (1-based, as shown on the episode list) to an episode id of the title. */
export function episodeAtPosition(mediaId: number, pos: number, db: DB = getDb()): number | null {
  const r = db
    .prepare(`SELECT id FROM (SELECT e.id, ROW_NUMBER() OVER (ORDER BY s.position, s.id, e.number, e.id) AS p FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? AND s.kind IN ('season','cour')) WHERE p = ?`)
    .get(mediaId, pos) as { id: number } | undefined;
  return r?.id ?? null;
}
/** Resolve a chapter/volume/issue by its number in the title's main continuity. */
export function unitByNumber(mediaId: number, number: string, kind: string | null = null, db: DB = getDb()): number | null {
  const r = db
    .prepare(`SELECT id FROM reading_unit WHERE media_id = ? AND number = ? AND (? IS NULL OR kind = ?) ORDER BY continuity IS NOT NULL, CASE kind WHEN 'chapter' THEN 0 WHEN 'issue' THEN 1 WHEN 'part' THEN 2 ELSE 3 END LIMIT 1`)
    .get(mediaId, number.trim(), kind, kind) as { id: number } | undefined;
  return r?.id ?? null;
}
