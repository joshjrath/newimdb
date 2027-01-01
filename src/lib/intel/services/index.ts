import { getDb, type DB } from "../../db";
import type { ServicesInsight } from "../contracts";

/** Services intelligence (life area). STUB. */
export function servicesInsight(_db: DB = getDb()): ServicesInsight {
  return { state: "empty", monthly: [], annual: [], combined: null, renewals: [], perService: [] };
}
