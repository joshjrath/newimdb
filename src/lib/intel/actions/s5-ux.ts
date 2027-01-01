import { z } from "zod";
import { def, id, type Def } from "../../eco/actionKit";
import { getSpoilerPrefs, setSpoilerPrefs, setTreatAsFinished } from "../../spoiler/prefs";
import { charactersMissingBoundaries } from "../../spoiler/boundaries";
import { titleSpoilerStatus } from "../../spoiler/titleStatus";

/** Sprint 05 actions: ux area (spoiler preferences and the per-title "I finished this" setting). */
export const ACTIONS_S5_UX: Record<string, Def<z.ZodTypeAny>> = {
  /** Spoiler preferences (Settings → Spoilers). */
  "ux.spoiler.prefs": def(z.object({}).strict(), () => getSpoilerPrefs()),
  "ux.spoiler.setPrefs": def(z.object({ showKnownCharacters: z.boolean().optional(), adaptationReveal: z.boolean().optional() }).strict(), (a) => setSpoilerPrefs(a)),
  /** How the shield reads one title, with the explanation shown on the title page. */
  "ux.spoiler.titleStatus": def(z.object({ mediaId: id }).strict(), (a) => titleSpoilerStatus(a.mediaId)),
  /**
   * "I finished this: treat all episodes as seen for spoilers" (completed titles only). A spoiler
   * setting: nothing is marked watched and no watch date is created. Undo = call with on: false.
   */
  "ux.spoiler.treatFinished": def(z.object({ mediaId: id, on: z.boolean() }).strict(), (a) => ({ ...setTreatAsFinished(a.mediaId, a.on), status: titleSpoilerStatus(a.mediaId) })),
  /** Library Health hook: characters without a usable first appearance (hidden ones stay unnamed). */
  "ux.spoiler.missingBoundaries": def(z.object({ limit: z.number().int().min(1).max(1000).optional(), mediaId: id.optional() }).strict(), (a) => charactersMissingBoundaries(a)),
};
