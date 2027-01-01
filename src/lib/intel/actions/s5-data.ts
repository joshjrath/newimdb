import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import { HEALTH_CHECKS, dismissHealth, healthReport, reattachCandidates, reattachOrphan, undismissHealth, undoReattach } from "../../s5/health/checks";

const check = z.enum(HEALTH_CHECKS);
const orphanTable = z.enum(["subject_rating", "subject_score", "rating_history"]);

/**
 * Sprint 05 actions: data area (library health). Owner only (POST /api/eco). Read-only except
 * dismissals (remembered, undoable) and an explicitly approved reattach of an orphaned rating.
 * Nothing here deletes a record.
 */
export const ACTIONS_S5_DATA: Record<string, Def<z.ZodTypeAny>> = {
  "data.health.list": def(
    z.object({ check: check.optional(), offset: z.number().int().min(0).max(100000).optional(), limit: z.number().int().min(1).max(200).optional(), includeDismissed: z.boolean().optional() }).strict(),
    (a) => healthReport(a),
  ),
  "data.health.dismiss": def(z.object({ check, subject: txt(500).min(1), note: txt(500).optional() }).strict(), (a) => dismissHealth(a.check, a.subject, a.note ?? "")),
  "data.health.undismiss": def(z.object({ check, subject: txt(500).min(1) }).strict(), (a) => undismissHealth(a.check, a.subject)),
  "data.health.candidates": def(z.object({ kind: txt(40).min(1), q: txt(200).optional() }).strict(), (a) => reattachCandidates(a.kind, a.q ?? "")),
  "data.health.reattach": def(
    z.object({ table: orphanTable, subjectKind: txt(40).min(1), subjectId: z.number().int(), toId: z.number().int(), criterion: txt(100).nullable().optional(), rowId: id.nullable().optional(), approve: z.literal(true), undo: z.boolean().optional() }).strict(),
    (a) => (a.undo ? undoReattach(a) : reattachOrphan(a)),
  ),
};
