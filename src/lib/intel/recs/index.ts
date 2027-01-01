import { getDb, type DB } from "../../db";
import type { RecMode, RecOptions, RecResult } from "../contracts";

/** Recommendations (taste area). STUB: returns nothing until implemented. */
export function recommend(mode: RecMode, _opts: RecOptions = {}, _db: DB = getDb()): RecResult {
  return { mode, state: "insufficient", items: [], basis: "" };
}
