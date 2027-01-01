import { getDb, type DB } from "../../db";
import { noteBridgeChange } from "./changes";

/**
 * One-line hooks for areas whose records feed the Ecosystem Bridge. Each writes to the durable
 * change log (bridge_change) so removals and reorders reach counterparts; edits that move a
 * record's own updated_at are picked up by the feeds without a hook. Best effort: never throws.
 * Keys use the title's immutable uid, never row ids.
 */
const mediaUid = (db: DB, mediaId: number) => (db.prepare(`SELECT uid FROM media WHERE id = ?`).get(mediaId) as { uid: string } | undefined)?.uid;

/** A title left (or joined) your personal queue. Call BEFORE deleting rows if the title itself may be deleted. */
export function noteQueueChange(mediaId: number, op: "upsert" | "delete", db: DB = getDb()) {
  try {
    const u = mediaUid(db, mediaId);
    if (u) noteBridgeChange("watchlist", `queue:${u}`, op, db);
  } catch {}
}
/** Titles left (or joined) a list. */
export function noteListItemsChange(listId: number, mediaIds: number[], op: "upsert" | "delete", db: DB = getDb()) {
  try {
    for (const m of mediaIds) {
      const u = mediaUid(db, m);
      if (u) noteBridgeChange("watchlist", `list:${listId}:${u}`, op, db);
    }
  } catch {}
}
/** A whole list is about to be deleted: every item becomes a removal. Call before deleting. */
export function noteListDeleted(listId: number, db: DB = getDb()) {
  try {
    const ids = (db.prepare(`SELECT media_id FROM list_item WHERE list_id = ?`).all(listId) as { media_id: number }[]).map((r) => r.media_id);
    noteListItemsChange(listId, ids, "delete", db);
  } catch {}
}
