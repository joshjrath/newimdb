import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { deleteUndoable, type Undoable } from "../../repo/eco/exactDelete";
import { addDays } from "../../analytics/time";

/**
 * When a Together space is usually free: weekly slots you enter (weekday 0 = Sunday … 6 =
 * Saturday, minutes from local midnight). Used only to suggest WHEN; never to guess what anyone
 * likes. Nothing is scheduled from a slot until you approve a plan.
 */
export interface Slot {
  id: number;
  spaceId: number;
  weekday: number;
  startMin: number;
  endMin: number;
  note: string;
}
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const hhmm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

export function listSlots(spaceId: number, db: DB = getDb()): Slot[] {
  return (db.prepare(`SELECT id, space_id, weekday, start_min, end_min, note FROM together_slot WHERE space_id = ? ORDER BY weekday, start_min`).all(spaceId) as { id: number; space_id: number; weekday: number; start_min: number; end_min: number; note: string }[]).map(
    (r) => ({ id: r.id, spaceId: r.space_id, weekday: r.weekday, startMin: r.start_min, endMin: r.end_min, note: r.note }),
  );
}

export function addSlot(input: { spaceId: number; weekday: number; startMin: number; endMin: number; note?: string }, db: DB = getDb()): Slot[] {
  if (!db.prepare(`SELECT 1 FROM space WHERE id = ?`).get(input.spaceId)) throw new RepoError("not_found", "That space no longer exists.");
  const { weekday, startMin, endMin } = input;
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new RepoError("invalid", "Pick a day of the week.");
  if (!Number.isInteger(startMin) || !Number.isInteger(endMin) || startMin < 0 || endMin > 1440 || endMin <= startMin) throw new RepoError("invalid", "The end time must be after the start time, on the same day.");
  const clash = db.prepare(`SELECT 1 FROM together_slot WHERE space_id = ? AND weekday = ? AND start_min < ? AND end_min > ?`).get(input.spaceId, weekday, endMin, startMin);
  if (clash) throw new RepoError("conflict", "That overlaps a time you've already added for that day.");
  db.prepare(`INSERT INTO together_slot (space_id, weekday, start_min, end_min, note, created_at) VALUES (?,?,?,?,?,?)`).run(input.spaceId, weekday, startMin, endMin, (input.note ?? "").slice(0, 200), nowIso());
  return listSlots(input.spaceId, db);
}

/** Remove a slot; Undo puts back exactly the same row. */
export function removeSlot(id: number, db: DB = getDb()): Undoable & { spaceId: number | null } {
  const r = db.prepare(`SELECT space_id FROM together_slot WHERE id = ?`).get(id) as { space_id: number } | undefined;
  if (!r) throw new RepoError("not_found", "That time slot no longer exists.");
  return { ...deleteUndoable(db, "together_slot", { id }, "free time"), spaceId: r.space_id };
}

/** The next slot on or after `today` (within two weeks), for scheduling suggestions. */
export function nextSlot(spaceId: number, today: string, db: DB = getDb()): { on: string; slot: Slot } | null {
  const slots = listSlots(spaceId, db);
  if (!slots.length) return null;
  for (let i = 0; i < 14; i++) {
    const d = addDays(today, i);
    const s = slots.find((x) => x.weekday === weekdayOf(d));
    if (s) return { on: d, slot: s };
  }
  return null;
}
