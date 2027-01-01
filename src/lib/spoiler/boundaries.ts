import { getDb, type DB } from "../db";
import { progressFor } from "./shield";
import { characterVisibility } from "../s4/depth/reveal";

/**
 * Library Health hook (Sprint 05): characters whose spoiler boundary is missing or uncertain on a
 * title. Such a character stays hidden on that title until you finish it (the conservative rule),
 * which is safe but means they never appear while you're watching. Listing them lets you set a
 * first appearance (character page → Appearances → Edit). Read-only; nothing is changed here.
 *
 * reason:
 *  - "no-position": no episode, chapter, season or legacy number at all;
 *  - "unknown": a position exists but its certainty is "unknown" (waits for the whole title);
 *  - "label-only": only a free-text label ("Arc 3") that can't be placed.
 */
export interface MissingBoundary {
  /** 0 and `name: null` when the character is itself hidden by the Spoiler Shield (never leaked here). */
  characterId: number;
  name: string | null;
  hidden: boolean;
  mediaId: number;
  title: string;
  reason: "no-position" | "unknown" | "label-only";
  /** The title is fully revealed for you (completed): the character is shown anyway. */
  titleFinished: boolean;
  href: string | null;
}

export function charactersMissingBoundaries(opts: { limit?: number; mediaId?: number } = {}, db: DB = getDb()): { items: MissingBoundary[]; total: number } {
  const hasNew = Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('character_role') WHERE name = 'first_episode_id'`).get());
  const structured = hasNew ? `cr.first_episode_id IS NULL AND cr.first_unit_id IS NULL AND cr.first_segment_id IS NULL AND` : "";
  const certainty = hasNew ? `cr.first_certainty` : `NULL`;
  const where = `((${structured} cr.first_sort IS NULL) OR ${certainty} = 'unknown')${opts.mediaId ? " AND cr.media_id = ?" : ""}`;
  const args = opts.mediaId ? [opts.mediaId] : [];
  const total = (db.prepare(`SELECT COUNT(*) FROM character_role cr WHERE ${where}`).pluck().get(...args) as number) ?? 0;
  const rows = db
    .prepare(
      `SELECT cr.character_id AS cid, c.name, cr.media_id AS mid, m.title, cr.first_sort AS fs, cr.first_appearance AS label, ${certainty} AS cert
         ${hasNew ? ", cr.first_episode_id AS fe, cr.first_unit_id AS fu, cr.first_segment_id AS fg" : ""}
         FROM character_role cr JOIN character c ON c.id = cr.character_id JOIN media m ON m.id = cr.media_id
        WHERE ${where} ORDER BY m.title COLLATE NOCASE, c.name COLLATE NOCASE LIMIT ?`,
    )
    .all(...args, Math.min(Math.max(opts.limit ?? 200, 1), 1000)) as { cid: number; name: string; mid: number; title: string; fs: number | null; label: string | null; cert: string | null; fe?: number | null; fu?: number | null; fg?: number | null }[];
  const prog = progressFor(rows.map((r) => r.mid), db);
  const vis = characterVisibility([...new Set(rows.map((r) => r.cid))], db);
  return {
    total,
    items: rows.map((r) => {
      const placed = r.fs != null || r.fe != null || r.fu != null || r.fg != null;
      const shown = vis.get(r.cid)?.visible ?? false;
      return {
        characterId: shown ? r.cid : 0, name: shown ? r.name : null, hidden: !shown, mediaId: r.mid, title: r.title,
        reason: placed ? "unknown" : r.label?.trim() ? "label-only" : "no-position",
        titleFinished: Boolean(prog.get(r.mid)?.revealAll), href: shown ? `/characters/${r.cid}` : null,
      };
    }),
  };
}
