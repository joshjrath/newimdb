import { z } from "zod";
import { def, day, id, kind, txt, type Def } from "../../eco/actionKit";
import { timeline, ZOOMS, CATEGORY_GROUPS, type Zoom } from "../../s5/history/timeline";
import { comparePeriods, periodProfile, tasteEvolution, thisTimeInPastYears, franchiseTimeline } from "../../s5/history/profile";
import { listSnapshots, maybeTakeMonthlySnapshot } from "../../s5/history/snapshot";
import { recordHistory } from "../../s5/history/record";
import { ratingIntel, criteriaAssociation } from "../../s5/intel/ratings";
import { audienceFor, audienceView, removeExternalRating, setExternalRating } from "../../s5/intel/audience";
import { likelyNext, predictEnjoyment } from "../../s5/intel/predict";
import { franchiseInsights, franchisesToExplore } from "../../s5/intel/franchise";
import { addReflection, deleteReflection, listReflections, nostalgia, restoreReflection, updateReflection } from "../../s5/intel/nostalgia";

/**
 * Sprint 05 actions: history area (Time Machine, rating intelligence, predictions, franchises,
 * nostalgia). Reads are owner-only like every action; the only writes are your own reflections,
 * audience scores you supply (with provenance), retrospective Time Machine notes (always labelled
 * 'retrospective'), and this month's snapshot. Predictions are computed, never saved.
 */
const range = z.object({ from: day, to: day, label: txt(80).optional() }).strict();
const lbl = (r: z.infer<typeof range>) => ({ from: r.from <= r.to ? r.from : r.to, to: r.from <= r.to ? r.to : r.from, label: r.label ?? `${r.from} – ${r.to}` });

export const ACTIONS_S5_HISTORY: Record<string, Def<z.ZodTypeAny>> = {
  // ---- Time Machine
  "history.timeline": def(
    z.object({ zoom: z.enum(ZOOMS as [Zoom, ...Zoom[]]).optional(), anchor: day.optional(), from: day.optional(), to: day.optional(), group: z.enum(CATEGORY_GROUPS.map((g) => g.key) as [string, ...string[]]).optional(), page: z.number().int().min(1).max(100000).optional(), pageSize: z.number().int().min(10).max(200).optional() }).strict(),
    (a) => timeline(a),
  ),
  "history.period": def(z.object({ range }).strict(), (a) => periodProfile(lbl(a.range))),
  "history.compare": def(z.object({ a: range, b: range }).strict(), (a) => comparePeriods(lbl(a.a), lbl(a.b))),
  "history.onThisDay": def(z.object({ years: z.number().int().min(1).max(30).optional() }).strict(), (a) => thisTimeInPastYears(undefined, { years: a.years })),
  "history.evolution": def(z.object({}).strict(), () => tasteEvolution()),
  "history.franchise": def(z.object({ franchiseId: id }).strict(), (a) => franchiseTimeline(a.franchiseId)),
  "history.snapshots": def(z.object({}).strict(), () => listSnapshots()),
  "history.snapshotNow": def(z.object({}).strict(), () => maybeTakeMonthlySnapshot(undefined, { respectFreeze: false })),
  /** A memory of the past you add now: always stored as 'retrospective', never as a recorded event. */
  "history.retrospective": def(
    z.object({ mediaId: id, occurredOn: day, note: txt(2000), kind: z.enum(["started", "completed", "franchise_milestone"]) }).strict(),
    (a) => {
      recordHistory({ kind: a.kind, subject: "media", subjectId: a.mediaId, mediaId: a.mediaId, occurredAt: `${a.occurredOn}T12:00:00.000Z`, source: "retrospective", note: a.note });
      return { ok: true, source: "retrospective" };
    },
  ),

  // ---- rating intelligence
  "history.ratings": def(z.object({}).strict(), () => ratingIntel()),
  "history.criteria": def(z.object({}).strict(), () => criteriaAssociation()),
  "history.audience": def(z.object({}).strict(), () => audienceView()),
  "history.audienceFor": def(z.object({ mediaId: id }).strict(), (a) => audienceFor(a.mediaId)),
  "history.audienceSet": def(
    z.object({ mediaId: id, provider: txt(60).min(1), value: z.number().min(0).max(1_000_000), scaleMax: z.number().positive().max(1_000_000), votes: z.number().int().min(0).nullable().optional(), retrievedAt: z.string().max(40).nullable().optional(), provenance: z.enum(["live", "file", "fixture", "mock"]) }).strict(),
    (a) => setExternalRating(a),
  ),
  "history.audienceRemove": def(z.object({ mediaId: id, provider: txt(60).min(1) }).strict(), (a) => removeExternalRating(a.mediaId, a.provider)),

  // ---- predictions (never saved)
  "history.predict": def(z.object({ mediaId: id }).strict(), (a) => predictEnjoyment(a.mediaId)),
  "history.likelyNext": def(z.object({ types: z.array(kind).max(7).optional(), limit: z.number().int().min(1).max(20).optional() }).strict(), (a) => likelyNext(undefined, a)),

  // ---- franchises
  "history.franchiseInsights": def(z.object({ franchiseId: id }).strict(), (a) => franchiseInsights(a.franchiseId)),
  "history.franchisesToExplore": def(z.object({ limit: z.number().int().min(1).max(20).optional() }).strict(), (a) => franchisesToExplore(undefined, a.limit)),

  // ---- nostalgia and reflections
  "history.nostalgia": def(z.object({}).strict(), () => nostalgia()),
  "history.reflections": def(z.object({ mediaId: id.optional() }).strict(), (a) => listReflections(a)),
  "history.reflectionAdd": def(z.object({ mediaId: id, body: txt(10000).min(1), tags: z.array(txt(40)).max(12).optional() }).strict(), (a) => addReflection(a)),
  "history.reflectionUpdate": def(z.object({ id, body: txt(10000).optional(), tags: z.array(txt(40)).max(12).optional() }).strict(), (a) => updateReflection(a.id, a)),
  "history.reflectionDelete": def(z.object({ id }).strict(), (a) => deleteReflection(a.id)),
  "history.reflectionRestore": def(z.object({ id }).strict(), (a) => restoreReflection(a.id)),
};
