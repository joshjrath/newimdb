import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import { revealEpisodes, titleCharacters, titleMilestones } from "../../spoiler/titlePanels";
import { setFirstAppearance } from "../../repo/eco/ratings";
import { listRecentlyDeleted, previewRestore, restoreRecentlyDeleted } from "../../repo/eco/recovery";
import { listComparisons, removeComparison, saveComparison } from "../assistant/entities";
import { getDb } from "../../db";
import { getAvailability, restoreAvailability, setAvailability } from "../planner/availability";

/** Sprint 04 actions for the remediation area: spoiler reveal on demand, recovery, planner, notifications. */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const win = z.object({ start: hhmm, end: hhmm }).strict();
const token = z.string().min(10).max(64).regex(/^[A-Za-z0-9_-]+$/);

export const ACTIONS_S4_RECOVERY: Record<string, Def<z.ZodTypeAny>> = {
  /**
   * Explicit, on-demand reveal of withheld spoilers on a title page. Nothing is written: the data is
   * simply returned to you because you asked for it. Pages never include it by default.
   */
  "spoiler.reveal": def(z.object({ mediaId: id, kind: z.enum(["characters", "milestones"]) }).strict(), (a) =>
    a.kind === "characters" ? { characters: titleCharacters(a.mediaId, undefined, { onlyHidden: true }).shown } : { milestones: titleMilestones(a.mediaId, undefined, { reveal: true }).items },
  ),
  /** Episode titles/overviews hidden beyond your progress, for one title, on request (writes nothing). */
  "spoiler.revealEpisodes": def(z.object({ mediaId: id }).strict(), (a) => ({ episodes: revealEpisodes(a.mediaId) })),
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
  /** Planner availability: working hours, leisure windows per weekday, optional daily limit. */
  "planner.availability": def(z.object({}).strict(), () => getAvailability()),
  "planner.setAvailability": def(
    z
      .object({
        workDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
        work: win.nullable().optional(),
        leisure: z.record(z.string().regex(/^[0-6]$/), z.array(win).max(4)).optional(),
        dailyCapMin: z.number().int().min(15).max(1440).nullable().optional(),
      })
      .strict(),
    (a) => setAvailability(a),
  ),
  "planner.restoreAvailability": def(
    z.object({ before: z.object({ workDays: z.array(z.number().int().min(0).max(6)).max(7), work: win.nullable(), leisure: z.record(z.string().regex(/^[0-6]$/), z.array(win).max(4)), dailyCapMin: z.number().int().nullable(), configured: z.boolean() }).strict().nullable() }).strict(),
    (a) => restoreAvailability(a.before),
  ),
  /** Recently deleted: a page of recoverable deletes (newest first). */
  "recovery.list": def(z.object({ offset: z.number().int().min(0).max(100000).optional(), includeRestored: z.boolean().optional() }).strict(), (a) => listRecentlyDeleted(a)),
  /** What restoring would do, or the conflict that would stop it. Writes nothing. */
  "recovery.preview": def(z.object({ token }).strict(), (a) => previewRestore(a.token)),
  /** Restore exactly (ids, order, timestamps). Refuses rather than overwrite newer data. */
  "recovery.restore": def(z.object({ token }).strict(), (a) => restoreRecentlyDeleted(a.token)),
};
