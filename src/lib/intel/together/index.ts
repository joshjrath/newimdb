import { getDb, type DB } from "../../db";

/** Together intelligence (life area). STUB. */
export function togetherInsight(_spaceId: number, _db: DB = getDb()): { state: "insufficient" } {
  return { state: "insufficient" };
}
