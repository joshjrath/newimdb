import { z } from "zod";
import { def, day, id, txt, type Def } from "../../eco/actionKit";
import { schedulePlan } from "../../repo/eco/plans";

/** Actions for the visual area (Sprint 03). Names are prefixed to avoid clashes. */
export const ACTIONS_VISUAL: Record<string, Def<z.ZodTypeAny>> = {
  /** Week planner: drop (or keyboard-move) a plan into a time slot, or schedule a new one there. Plans only. */
  "visual.plan.schedule": def(
    z
      .object({
        id: id.optional(),
        mediaId: id.nullable().optional(),
        title: txt(200).optional(),
        kind: z.enum(["watch", "play", "read", "listen", "together", "cinema", "other"]).optional(),
        startsOn: day,
        startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
        durationMin: z.number().int().min(1).max(1440).nullable().optional(),
        force: z.boolean().optional(),
      })
      .strict(),
    (a) => schedulePlan(a),
  ),
};
