import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import { titleCharacters, titleMilestones } from "../../spoiler/titlePanels";
import { setFirstAppearance } from "../../repo/eco/ratings";

/** Sprint 04 actions for the remediation area: spoiler reveal on demand, recovery, planner, notifications. */
export const ACTIONS_S4_RECOVERY: Record<string, Def<z.ZodTypeAny>> = {
  /**
   * Explicit, on-demand reveal of withheld spoilers on a title page. Nothing is written: the data is
   * simply returned to you because you asked for it. Pages never include it by default.
   */
  "spoiler.reveal": def(z.object({ mediaId: id, kind: z.enum(["characters", "milestones"]) }).strict(), (a) =>
    a.kind === "characters" ? { characters: titleCharacters(a.mediaId, undefined, { onlyHidden: true }).shown } : { milestones: titleMilestones(a.mediaId, undefined, { reveal: true }).items },
  ),
  /** Structured first appearance of a character on a title (episode / season / chapter, certainty, continuity). */
  "spoiler.firstAppearance": def(
    z
      .object({
        id,
        mediaId: id,
        segmentId: id.nullable().optional(),
        episodeId: id.nullable().optional(),
        unitId: id.nullable().optional(),
        certainty: z.enum(["exact", "approximate", "unknown"]).optional(),
        continuity: txt(60).nullable().optional(),
      })
      .strict(),
    (a) => setFirstAppearance(a.id, a.mediaId, a),
  ),
};
