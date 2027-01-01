import { z } from "zod";
import { id, day, txt, def, type Def } from "../../eco/actionKit";
import { PLAN_MODES } from "../contracts";
import { plan } from "../planner";
import { approvePlan, unapprovePlan } from "../planner/approve";
import { restoreEstimate, setEstimate } from "../planner/duration";
import { removeRate, restoreRate, servicesInsight, setRate } from "../services";
import { togetherInsight } from "../together";
import { addSlot, removeSlot } from "../together/slots";
import { NOTIFY_CATEGORIES } from "../notify/prefs";
import { generateNotifications, getBriefing, listNotifications, markAllRead, restoreNotifications, setNotifyPrefs, updateNotifications } from "../notify";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const cur = z.string().regex(/^[A-Za-z]{3}$/);
const estimateSnap = z.object({ mediaId: id, minutes: z.number().positive(), scope: z.enum(["main", "full", "per_unit"]), note: z.string().max(500), updatedAt: z.string().max(40) }).nullable();
const rateSnap = z.object({ currency: cur, base: cur, rate: z.number().positive(), updatedAt: z.string().max(40) }).nullable();
const notifSnap = z.object({ id, readAt: z.string().max(40).nullable(), dismissedAt: z.string().max(40).nullable(), snoozedUntil: z.string().max(40).nullable() });
const step = z.object({ mediaId: id, on: day, what: txt(200).min(1), minutes: z.number().min(0).max(100_000).nullable(), kind: z.enum(["watch", "play", "read", "together"]), startTime: hhmm.nullable().optional(), spaceId: id.nullable().optional(), force: z.boolean().optional() }).strict();

/** Actions for the life area (Sprint 03): planner, services, together, notifications. */
export const ACTIONS_LIFE: Record<string, Def<z.ZodTypeAny>> = {
  // planner: suggestions are read-only; only approve writes, once.
  "planner.plan": def(
    z.object({ mode: z.enum(PLAN_MODES), budgetMin: z.number().int().min(5).max(60 * 24 * 60).optional(), spaceId: id.optional(), franchiseId: id.optional(), releaseEventId: id.optional(), from: day.optional(), to: day.optional() }).strict(),
    ({ mode, ...opts }) => plan(mode, opts),
  ),
  "planner.approve": def(z.object({ mode: z.enum(PLAN_MODES), steps: z.array(step).min(1).max(200) }).strict(), (a) => approvePlan(a.mode, a.steps)),
  "planner.unapprove": def(z.object({ created: z.array(z.object({ id, updatedAt: z.string().max(40) })).max(200) }).strict(), (a) => unapprovePlan(a.created)),
  "planner.estimate": def(z.object({ mediaId: id, minutes: z.number().positive().max(100_000), scope: z.enum(["main", "full", "per_unit"]), note: txt(500).optional() }).strict(), (a) => setEstimate(a)),
  "planner.estimateRestore": def(z.object({ mediaId: id, before: estimateSnap }).strict(), (a) => restoreEstimate(a.mediaId, a.before)),

  // services: read-only insight, plus the exchange rates you set.
  "services.insight": def(z.object({}).strict(), () => servicesInsight()),
  "services.rate": def(z.object({ currency: cur, base: cur, rate: z.number().positive().max(1e6) }).strict(), (a) => setRate(a)),
  "services.rateRestore": def(z.object({ currency: cur, before: rateSnap }).strict(), (a) => restoreRate(a.currency.toUpperCase(), a.before)),
  "services.rateRemove": def(z.object({ currency: cur }).strict(), (a) => removeRate(a.currency.toUpperCase())),

  // together
  "together.insight": def(z.object({ spaceId: id }).strict(), (a) => togetherInsight(a.spaceId)),
  "together.slotAdd": def(z.object({ spaceId: id, weekday: z.number().int().min(0).max(6), startMin: z.number().int().min(0).max(1439), endMin: z.number().int().min(1).max(1440), note: txt(200).optional() }).strict(), (a) => addSlot(a)),
  "together.slotRemove": def(z.object({ id }).strict(), (a) => removeSlot(a.id)),

  // notifications (in-app only)
  "notify.prefs": def(
    z.object({ enabled: z.boolean(), categories: z.array(z.enum(NOTIFY_CATEGORIES)).max(NOTIFY_CATEGORIES.length), frequency: z.enum(["daily", "weekly"]), quietStart: hhmm, quietEnd: hhmm, renewalDays: z.number().int().min(1).max(60), duringFreeze: z.boolean() }).partial().strict(),
    (a) => setNotifyPrefs(a),
  ),
  "notify.list": def(z.object({ limit: z.number().int().min(1).max(500).optional(), includeRead: z.boolean().optional(), includeDismissed: z.boolean().optional(), category: txt(40).optional() }).strict(), (a) => listNotifications(a)),
  "notify.update": def(z.object({ ids: z.array(id).min(1).max(500), read: z.boolean().optional(), dismiss: z.boolean().optional(), snoozeUntil: z.string().max(40).nullable().optional() }).strict(), ({ ids, ...change }) => updateNotifications(ids, change)),
  "notify.restore": def(z.object({ before: z.array(notifSnap).max(500) }).strict(), (a) => restoreNotifications(a.before)),
  "notify.readAll": def(z.object({}).strict(), () => markAllRead()),
  "notify.check": def(z.object({}).strict(), () => generateNotifications({ trigger: "manual" })),
  "notify.briefing": def(z.object({}).strict(), () => getBriefing()),
};
