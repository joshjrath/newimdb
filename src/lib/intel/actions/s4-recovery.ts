import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import { titleCharacters, titleMilestones } from "../../spoiler/titlePanels";
import { setFirstAppearance } from "../../repo/eco/ratings";
import { listRecentlyDeleted, previewRestore, restoreRecentlyDeleted } from "../../repo/eco/recovery";
import { listComparisons, removeComparison, saveComparison } from "../assistant/entities";
import { getDb } from "../../db";

/** Sprint 04 actions for the remediation area: spoiler reveal on demand, recovery, planner, notifications. */
const token = z.string().min(10).max(64).regex(/^[A-Za-z0-9_-]+$/);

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
  /** Assistant: save / list / remove a comparison of 2–6 of your titles (stored as a setting). */
  "savedCompare.save": def(z.object({ mediaIds: z.array(id).min(2).max(6) }).strict(), (a) => saveComparison(getDb(), a.mediaIds)),
  "savedCompare.list": def(z.object({}).strict(), () => listComparisons(getDb())),
  "savedCompare.remove": def(z.object({ mediaIds: z.array(id).min(2).max(6) }).strict(), (a) => removeComparison(getDb(), a.mediaIds)),
  /** Recently deleted: a page of recoverable deletes (newest first). */
  "recovery.list": def(z.object({ offset: z.number().int().min(0).max(100000).optional(), includeRestored: z.boolean().optional() }).strict(), (a) => listRecentlyDeleted(a)),
  /** What restoring would do, or the conflict that would stop it. Writes nothing. */
  "recovery.preview": def(z.object({ token }).strict(), (a) => previewRestore(a.token)),
  /** Restore exactly (ids, order, timestamps). Refuses rather than overwrite newer data. */
  "recovery.restore": def(z.object({ token }).strict(), (a) => restoreRecentlyDeleted(a.token)),
};
