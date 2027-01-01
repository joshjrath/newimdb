import { getDb, type DB } from "../../db";
import type { PlanMode, PlanOptions, PlanSuggestion } from "../contracts";

/** Intelligent planner (life area). STUB. Suggestions never write anything. */
export function plan(mode: PlanMode, opts: PlanOptions = {}, _db: DB = getDb()): PlanSuggestion {
  return { mode, state: "insufficient", budgetMin: opts.budgetMin ?? null, steps: [], totals: { knownMin: 0, unknownSteps: 0 } };
}
