import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import { getDb } from "../../db";
import { reauthorize } from "../../s4/bridge/connections";
import { history } from "../../s4/bridge/status";
import { researchSuggestions } from "../../s4/bridge/suggestions";
import { copiesWithState, RETENTIONS, setRetention, type Retention } from "../../s5/bridge/permissions";
import { activeLeisureWindows, leisureHint } from "../../s5/bridge/leisure";
import { approvedResearch, approveResearch, specularWorkItems, unapproveResearch } from "../../s5/bridge/research";
import { acknowledgedCheckpoint } from "../../s5/bridge/feeds";

/**
 * Sprint 05 actions: bridge area (owner only, POST /api/eco). Nothing here contacts another app;
 * network operations stay in POST /api/bridge/owner.
 */
export const ACTIONS_S5_BRIDGE: Record<string, Def<z.ZodTypeAny>> = {
  /** What happens to copies received under a permission once it is withdrawn: keep (historical), hide, delete. */
  "bridge.retention": def(z.object({ id, retention: z.enum(RETENTIONS as [Retention, ...Retention[]]) }).strict(), (a) => setRetention(a.id, a.retention)),
  /** Approve the saved address's host again and retry failed notices now. */
  "bridge.reauthorize": def(z.object({ id }).strict(), (a) => reauthorize(a.id)),
  /** Received copies with their state (active / retained historical / deleted; hidden ones are counted only). */
  "bridge.copiesState": def(z.object({ id }).strict(), (a) => copiesWithState(a.id)),
  "bridge.events": def(z.object({ id: id.nullable().optional(), page: z.number().int().min(1).max(100000).optional(), filter: z.enum(["all", "waiting", "problems", "cancelled"]).optional() }).strict(), (a) => history(a.id ?? null, a.page ?? 1, getDb(), a.filter ?? "all")),
  "bridge.checkpoint": def(z.object({ id, resource: txt(40) }).strict(), (a) => acknowledgedCheckpoint(getDb(), a.id, a.resource)),
  /** Research for Specular HQ: suggestions (derived) and what you approved. Never assignments. */
  "bridge.research": def(z.object({}).strict(), () => ({ suggestions: researchSuggestions(), approved: approvedResearch() })),
  "bridge.research.approve": def(z.object({ key: txt(120), note: txt(500).optional() }).strict(), (a) => approveResearch(a.key, a.note ?? "")),
  "bridge.research.unapprove": def(z.object({ key: txt(120) }).strict(), (a) => unapproveResearch(a.key)),
  /** Work items from Specular HQ, kept apart from personal data. */
  "bridge.workItems": def(z.object({}).strict(), () => specularWorkItems()),
  /** Authorised, non-stale Ash HQ leisure windows and the optional planner hint. */
  "bridge.leisure": def(z.object({}).strict(), () => ({ windows: activeLeisureWindows(new Date()), hint: leisureHint(new Date()) })),
};
