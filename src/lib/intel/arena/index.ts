import { getDb, type DB } from "../../db";
import type { ArenaStanding } from "../contracts";

/** Ranking Arena standings (taste area). STUB. */
export function leaderboard(_subject: string, _scope: string, _db: DB = getDb()): ArenaStanding[] {
  return [];
}
