import { z } from "zod";
import { def, id, kind, txt, type Def } from "../../eco/actionKit";
import { REC_MODES } from "../contracts";
import { DIMENSIONS, STANCES, setAdjustment } from "../dna";
import { recommend, featuresOf } from "../recs";
import { FEEDBACK_KINDS, giveFeedback, redoFeedback, undoFeedback } from "../recs/feedback";
import { applyConfirm, applyPreview, applyUndo, arenaHistory, arenaPage, arenaView, recordMatch, redoMatch, undoMatch } from "../arena";
import { ARENA_SUBJECTS } from "../arena/entities";

/**
 * Taste-area actions (Entertainment DNA, Recommendations, Ranking Arena).
 * None of these edits ratings, statuses or history: they write taste_adjustment, rec_feedback,
 * arena_match, and — only on an explicit, previewed apply — one ranking board.
 */
const subject = z.enum(ARENA_SUBJECTS);
const scope = z.string().max(40).default("all");
const apply = z.object({ subject, scope, mode: z.enum(["tiers", "top"]), boardId: id.nullable(), name: txt(80).optional(), minMatches: z.number().int().min(1).max(50).optional() });

export const ACTIONS_TASTE: Record<string, Def<z.ZodTypeAny>> = {
  // DNA corrections. stance null removes the correction.
  "taste.adjust": def(z.object({ dimension: z.enum(DIMENSIONS as [string, ...string[]]), value: txt(120).min(1), stance: z.enum(STANCES).nullable(), note: txt(500).optional() }), (a) =>
    setAdjustment({ dimension: a.dimension as (typeof DIMENSIONS)[number], value: a.value, stance: a.stance, note: a.note })),

  // Recommendations.
  "rec.list": def(z.object({ mode: z.enum(REC_MODES), limit: z.number().int().min(1).max(100).optional(), types: z.array(kind).max(7).optional(), maxMinutes: z.number().int().min(1).max(100000).optional(), spaceId: id.optional() }), (a) =>
    recommend(a.mode, { limit: a.limit, types: a.types, maxMinutes: a.maxMinutes, spaceId: a.spaceId })),
  "rec.feedback": def(z.object({ key: txt(120).min(3), kind: z.enum(FEEDBACK_KINDS), mode: z.enum(REC_MODES).nullable().optional(), title: txt(200).optional() }), (a) =>
    giveFeedback({ key: a.key, kind: a.kind, mode: a.mode ?? null, title: a.title, features: a.kind === "less_like_this" ? featuresOf(a.key) : [] })),
  "rec.undoFeedback": def(z.object({ id }), (a) => undoFeedback(a.id)),
  "rec.redoFeedback": def(z.object({ id }), (a) => redoFeedback(a.id)),

  // Ranking Arena.
  "arena.view": def(z.object({ subject, scope }), (a) => arenaView(a.subject, a.scope)),
  "arena.page": def(z.object({ subject, scope }), (a) => arenaPage(a.subject, a.scope)),
  "arena.match": def(z.object({ subject, scope, left: id, right: id, result: z.enum(["left", "right", "tie", "skip"]) }), (a) => {
    const r = recordMatch(a);
    return { ...r, view: arenaView(a.subject, a.scope) };
  }),
  "arena.undo": def(z.object({ subject, scope, id: id.optional() }), (a) => {
    const r = undoMatch({ subject: a.subject, id: a.id });
    return { ...r, view: arenaView(a.subject, a.scope) };
  }),
  "arena.redo": def(z.object({ subject, scope, id }), (a) => {
    const r = redoMatch(a.id);
    return { ...r, view: arenaView(a.subject, a.scope) };
  }),
  "arena.history": def(z.object({ subject, scope: scope.nullable().optional() }), (a) => arenaHistory(a.subject, a.scope ?? null)),
  "arena.applyPreview": def(apply, (a) => applyPreview(a)),
  "arena.apply": def(apply.extend({ fingerprint: z.string().regex(/^[0-9a-f]{16}$/) }), (a) => applyConfirm(a)),
  "arena.applyUndo": def(
    z.object({ subject, boardId: id, mode: z.enum(["tiers", "top"]), created: z.boolean(), previous: z.array(z.object({ id, tier: z.string().max(2).nullable() })).max(5000) }),
    (a) => applyUndo(a),
  ),
};
