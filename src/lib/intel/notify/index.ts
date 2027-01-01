import { getDb, type DB } from "../../db";
import type { Briefing, NotificationItem } from "../contracts";

/** Notifications and briefings (life area). STUB: nothing until you opt in. */
export function getBriefing(_db: DB = getDb()): Briefing | null {
  return null;
}
export function listNotifications(_opts: { limit?: number; includeRead?: boolean } = {}, _db: DB = getDb()): NotificationItem[] {
  return [];
}
export function unreadCount(_db: DB = getDb()): number {
  return 0;
}
