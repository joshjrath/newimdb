import { getDb, type DB } from "../db";
import { ledger, timeZoneOf } from "./ledger";
import { timeSplit, type TimeSplit } from "./facts";
import { todayIn, type DayRange } from "./time";

/** Calendar plans in the shape timeSplit() reads. */
export function planRows(db: DB = getDb()) {
  try {
    return (db.prepare(`SELECT starts_on AS startsOn, duration_min AS durationMin, done_at IS NOT NULL AS done FROM plan_event`).all() as { startsOn: string; durationMin: number | null; done: number }[]).map((r) => ({ ...r, done: Boolean(r.done) }));
  } catch {
    return [];
  }
}

/** The library's time split for a range (null = lifetime), from the ledger and the calendar. */
export function libraryTime(range: DayRange | null = null, db: DB = getDb()): TimeSplit {
  const tz = timeZoneOf(db);
  return timeSplit(ledger(db, tz), range, { today: todayIn(tz), rows: planRows(db) });
}
