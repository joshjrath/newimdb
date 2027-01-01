import { getDb, type DB } from "../db";
import type { PositionRef } from "../s4/contracts";
import { progressFor } from "./shield";

/**
 * SERVER-SIDE reveal guard (Sprint 04). Every API response and server-rendered component that could
 * carry spoiler data must ask this first and OMIT withheld data (never send it and hide it in CSS).
 *
 * Contract (stable): isRevealed(ref) → true only when the position is known and within your
 * contiguous progress for that exact title/continuity, or the title is finished (and not still
 * airing/releasing beyond what you finished). Unknown → false. null ref (no position) → true only
 * when the caller states the data carries no spoiler.
 *
 * This first version is conservative; the remediation area hardens it (structured references,
 * continuities, airing titles, missing episodes, out-of-order progress).
 */
export function isRevealed(ref: PositionRef | null, opts: { noSpoilerWithoutPosition?: boolean } = {}, db: DB = getDb()): boolean {
  return revealMany([ref], opts, db)[0];
}

export function revealMany(refs: (PositionRef | null)[], opts: { noSpoilerWithoutPosition?: boolean } = {}, db: DB = getDb()): boolean[] {
  const prog = progressFor(refs.filter((r): r is PositionRef => !!r).map((r) => r.mediaId), db);
  const epPos = db.prepare(
    `SELECT COUNT(*) AS n FROM episode e2 JOIN segment s2 ON s2.id = e2.segment_id, episode e JOIN segment s ON s.id = e.segment_id
     WHERE e.id = ? AND s2.media_id = s.media_id AND s2.kind IN ('season','cour') AND (s2.position < s.position OR (s2.position = s.position AND e2.number <= e.number))`,
  );
  const unitPos = db.prepare(`SELECT sort_key FROM reading_unit WHERE id = ? AND continuity = 'main'`);
  return refs.map((r) => {
    if (!r) return !!opts.noSpoilerWithoutPosition;
    const p = prog.get(r.mediaId);
    if (!p) return false;
    if (r.continuity && r.continuity !== "main") return false;
    let pos: number | null = null;
    if (r.episodeId) pos = (epPos.get(r.episodeId) as { n: number } | undefined)?.n ?? null;
    else if (r.unitId) pos = ((unitPos.get(r.unitId) as { sort_key: number } | undefined)?.sort_key) ?? null;
    if (pos == null || pos === 0) return false;
    return p.frontier != null && pos <= p.frontier;
  });
}
