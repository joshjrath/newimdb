import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { createPlan } from "../../repo/eco/plans";
import { deleteManyUndoable, type Undoable } from "../../repo/eco/exactDelete";
import { audit } from "../../repo/audit";
import { conflictFor } from "./availability";
import { timeZoneOf } from "../../analytics/ledger";
import { todayIn } from "../../analytics/time";

/**
 * Approving a planner suggestion: the ONLY way a suggestion reaches your calendar.
 *
 *  - Idempotent: approving the same steps again adds nothing. A step is "already scheduled" when
 *    a plan for the same title, day, target and space exists (whatever created it).
 *  - Never duplicates within one approval either.
 *  - Never in the past, and never over working hours or another timed plan unless you confirm
 *    that step again with `force` (the clash is reported, nothing is moved).
 *  - Undoable: `unapprove` removes exactly the plans this approval created, and only if you
 *    haven't changed them since (an edited plan is kept). That removal is itself undoable.
 */
export interface ApproveStep {
  mediaId: number;
  on: string;
  what: string;
  minutes: number | null;
  kind: "watch" | "play" | "read" | "together";
  startTime?: string | null;
  spaceId?: number | null;
  /** Add it even though it clashes with working hours or another timed plan (you confirmed). */
  force?: boolean;
}
export interface ApproveResult {
  created: { id: number; updatedAt: string }[];
  skipped: { mediaId: number; on: string; reason: string; conflict?: boolean }[];
}

const NOTE = "Added from the planner";

export function approvePlan(mode: string, steps: ApproveStep[], db: DB = getDb()): ApproveResult {
  if (!steps.length) throw new RepoError("invalid", "Pick at least one step to add.");
  if (steps.length > 200) throw new RepoError("invalid", "That's too many steps at once.");
  return db.transaction(() => {
    const out: ApproveResult = { created: [], skipped: [] };
    const today = todayIn(timeZoneOf(db));
    const seen = new Set<string>();
    for (const s of steps) {
      const target = s.what.trim().slice(0, 200);
      const key = `${s.mediaId}|${s.on}|${target}|${s.spaceId ?? ""}`;
      if (seen.has(key)) {
        out.skipped.push({ mediaId: s.mediaId, on: s.on, reason: "listed twice" });
        continue;
      }
      seen.add(key);
      if (s.spaceId != null && !db.prepare(`SELECT 1 FROM space WHERE id = ?`).get(s.spaceId)) throw new RepoError("not_found", "That space no longer exists.");
      const dup = db.prepare(`SELECT id FROM plan_event WHERE media_id = ? AND starts_on = ? AND COALESCE(target, '') = ? AND space_id IS ?`).get(s.mediaId, s.on, target, s.spaceId ?? null);
      if (dup) {
        out.skipped.push({ mediaId: s.mediaId, on: s.on, reason: "already on your calendar" });
        continue;
      }
      if (s.on < today) {
        out.skipped.push({ mediaId: s.mediaId, on: s.on, reason: "that day has passed" });
        continue;
      }
      const clash = s.force ? null : conflictFor(s.on, s.startTime ?? null, s.minutes, db);
      if (clash) {
        out.skipped.push({ mediaId: s.mediaId, on: s.on, reason: clash.reason, conflict: true });
        continue;
      }
      const p = createPlan({ mediaId: s.mediaId, startsOn: s.on, startTime: s.startTime ?? null, durationMin: s.minutes == null ? null : Math.round(s.minutes), target, kind: s.kind, note: `${NOTE} (${mode}).`, spaceId: s.spaceId ?? null }, db);
      out.created.push({ id: p.id, updatedAt: p.updatedAt });
    }
    audit(db, "planner_approve", "plan_event", null, { mode, created: out.created.length, skipped: out.skipped.length });
    return out;
  })();
}

/** Undo an approval: remove the plans it created that are unchanged since. Idempotent. */
export function unapprovePlan(created: { id: number; updatedAt: string }[], db: DB = getDb()): Undoable & { removed: number; keptEdited: number } {
  return db.transaction(() => {
    const removable: { table: string; pk: { id: number } }[] = [];
    let keptEdited = 0;
    for (const c of created) {
      const row = db.prepare(`SELECT updated_at, note FROM plan_event WHERE id = ?`).get(c.id) as { updated_at: string; note: string } | undefined;
      if (!row) continue; // already gone
      if (row.updated_at !== c.updatedAt || !row.note.startsWith(NOTE)) {
        keptEdited++;
        continue;
      }
      removable.push({ table: "plan_event", pk: { id: c.id } });
    }
    const r = removable.length ? deleteManyUndoable(db, removable, "planner plans") : { undoToken: null, label: "planner plans", deleted: 0 };
    audit(db, "planner_unapprove", "plan_event", null, { removed: r.deleted, keptEdited });
    return { undoToken: r.undoToken, label: r.label, removed: r.deleted, keptEdited };
  })();
}
