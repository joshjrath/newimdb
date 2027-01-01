import { getDb, type DB } from "../../db";
import type { WrappedPeriod } from "../contracts";

/** Wrapped retrospectives (visual area). STUB. */
export function wrapped(period: WrappedPeriod, _db: DB = getDb()) {
  return { period, state: "insufficient" as const };
}
