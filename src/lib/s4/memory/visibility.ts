import { getDb, type DB } from "../../db";
import { getSettings } from "../../repo/eco/prefs";
import { progressFor } from "../../spoiler/shield";
import { revealMany } from "../../spoiler/guard";

/**
 * One visibility decision for everything in the memory area (moments, wiki notes, search hits).
 * Runs on the SERVER: callers drop withheld items (or their details) before anything is sent.
 *
 * - `none`: the author said it isn't a spoiler → shown.
 * - otherwise: shown when the Spoiler Shield is off, or the title is finished, or the position is
 *   known and inside your contiguous progress (src/lib/spoiler/guard.ts). Unknown position on an
 *   unfinished title → withheld. `major` is withheld on an unfinished title even without a position.
 */
export type SpoilerLevel = "none" | "auto" | "minor" | "major";
export interface Positioned {
  mediaId: number | null;
  episodeId?: number | null;
  unitId?: number | null;
  spoiler?: SpoilerLevel | null;
}

export function shieldOn(db: DB = getDb()): boolean {
  return getSettings(db).spoilerShield !== false;
}

export function visibleMask(items: Positioned[], db: DB = getDb(), opts: { shield?: boolean } = {}): boolean[] {
  const shield = opts.shield ?? shieldOn(db);
  if (!shield) return items.map(() => true);
  const ids = items.map((i) => i.mediaId).filter((x): x is number => x != null);
  const prog = progressFor(ids, db);
  const refs = items.map((i) => (i.mediaId != null && (i.episodeId || i.unitId) ? { mediaId: i.mediaId, episodeId: i.episodeId ?? null, unitId: i.unitId ?? null } : null));
  const within = revealMany(refs, {}, db);
  return items.map((it, k) => {
    if ((it.spoiler ?? "auto") === "none") return true;
    if (it.mediaId == null) return it.spoiler !== "major";
    const p = prog.get(it.mediaId);
    if (p?.finished) return true;
    if (refs[k]) return within[k];
    return false;
  });
}

export function isVisible(item: Positioned, db: DB = getDb()): boolean {
  return visibleMask([item], db)[0];
}
