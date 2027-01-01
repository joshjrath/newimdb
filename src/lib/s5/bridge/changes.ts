import { nowIso, getDb, type DB } from "../../db";

/**
 * Durable change log for outgoing bridge feeds. Any area that changes a record which may be
 * shared (an approved memory or journal excerpt, a watchlist entry, a goal) calls this. Feeds
 * read by sequence number, so an old record edited today syncs today, deletions and reorders
 * are visible, and a checkpoint is simply the last sequence number a counterpart acknowledged.
 * Best effort: never throws into the caller's write.
 */
export function noteBridgeChange(resource: string, resourceId: string | number, op: "upsert" | "delete" | "reorder", db: DB = getDb()): void {
  try {
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_change'`).get()) return;
    db.prepare(`INSERT INTO bridge_change (resource, resource_id, op, changed_at) VALUES (?,?,?,?)`).run(resource, String(resourceId), op, nowIso());
  } catch {
    /* additive */
  }
}
