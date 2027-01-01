import { getDb, type DB } from "../../db";
import { positionsRevealed, shieldOn as guardShieldOn } from "../../spoiler/guard";

/**
 * One visibility decision for everything in the memory area (moments, wiki notes, search hits).
 * Runs on the SERVER: callers drop withheld items (or their details) before anything is sent.
 *
 * - `none`: the author said it isn't a spoiler → shown.
 * - otherwise: shown when the Spoiler Shield is off, or the position is known and revealed by the
 *   guard's single rule (src/lib/spoiler/guard.ts), or — with no position — the title is fully
 *   revealed (a completed title that is still airing is not). `major` is withheld on an unfinished title even without a position.
 */
export type SpoilerLevel = "none" | "auto" | "minor" | "major";
export interface Positioned {
  mediaId: number | null;
  episodeId?: number | null;
  unitId?: number | null;
  spoiler?: SpoilerLevel | null;
}

export function shieldOn(db: DB = getDb()): boolean {
  return guardShieldOn(db);
}

export function visibleMask(items: Positioned[], db: DB = getDb(), opts: { shield?: boolean } = {}): boolean[] {
  const shield = opts.shield ?? shieldOn(db);
  if (!shield) return items.map(() => true);
  // The guard's single rule: a position decides; no position → only a fully revealed title.
  const placed = items.map((it, k) => ({ it, k })).filter(({ it }) => it.mediaId != null && (it.spoiler ?? "auto") !== "none");
  const ok = positionsRevealed(placed.map(({ it }) => ({ mediaId: it.mediaId!, episodeId: it.episodeId ?? null, unitId: it.unitId ?? null })), { shield: true }, db);
  const byIndex = new Map(placed.map(({ k }, i) => [k, ok[i]]));
  return items.map((it, k) => {
    if ((it.spoiler ?? "auto") === "none") return true;
    if (it.mediaId == null) return it.spoiler !== "major";
    return byIndex.get(k) ?? false;
  });
}

export function isVisible(item: Positioned, db: DB = getDb()): boolean {
  return visibleMask([item], db)[0];
}
