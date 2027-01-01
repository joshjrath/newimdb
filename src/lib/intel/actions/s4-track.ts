import { z } from "zod";
import { def, day, id, star, txt, kind, type Def } from "../../eco/actionKit";
import * as games from "../../s4/track/games";
import * as reading from "../../s4/track/reading";
import * as coll from "../../s4/track/collection";
import * as ch from "../../s4/track/challenges";
import { GAME_ITEM_KINDS, TEMPLATE_KEYS } from "../../s4/track/templates";
import { GOAL_METRICS } from "../../repo/eco/prefs";
import { ACCESS_KINDS } from "../../repo/eco/works";
import { getSettings } from "../../repo/eco/prefs";

const itemKind = z.enum(GAME_ITEM_KINDS);
const itemState = z.enum(["todo", "doing", "done", "skipped"]);
const itemSnap = z.object({ id, title: z.string(), state: itemState, doneAt: z.string().nullable(), optional: z.boolean(), spoiler: z.boolean(), note: z.string(), position: z.number(), runId: id.nullable() }).passthrough();
const ownFields = z
  .object({
    access: z.enum(ACCESS_KINDS), editionId: id.nullable(), serviceId: id.nullable(), platform: txt(60).nullable(), since: day.nullable(), until: day.nullable(),
    condition: z.enum(coll.CONDITIONS).nullable(), priceCents: z.number().int().min(0).max(1e9 - 1).nullable(), currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
    acquiredOn: day.nullable(), wishlist: z.boolean(), collector: z.boolean(), shelf: txt(60).nullable(), note: txt(2000),
  })
  .partial()
  .strict();
const ownSnap = ownFields.required().extend({ id }).passthrough();

/** Sprint 04 actions for the track area (games, reading, collection room, challenges). */
export const ACTIONS_S4_TRACK: Record<string, Def<z.ZodTypeAny>> = {
  // games
  "game.items": def(z.object({ mediaId: id, kind: itemKind.optional(), limit: z.number().int().min(1).max(2000).optional(), offset: z.number().int().min(0).optional(), reveal: z.boolean().optional() }).strict(), (a) => games.shieldItems(games.itemsFor(a.mediaId, a), { shield: getSettings().spoilerShield, reveal: a.reveal })),
  "game.itemAdd": def(z.object({ mediaId: id, items: z.array(z.object({ kind: itemKind, title: txt(200), optional: z.boolean().optional(), spoiler: z.boolean().optional(), note: txt(4000).optional(), runId: id.nullable().optional(), parentId: id.nullable().optional() }).strict()).min(1).max(500) }).strict(), (a) => games.shieldItems(games.addItems(a.mediaId, a.items), { shield: getSettings().spoilerShield })),
  "game.itemUpdate": def(z.object({ id, patch: z.object({ title: txt(200), state: itemState, optional: z.boolean(), spoiler: z.boolean(), note: txt(4000), position: z.number(), runId: id.nullable() }).partial().strict(), expected: z.string().max(40).optional() }).strict(), (a) => games.updateItem(a.id, a.patch, a.expected)),
  "game.itemRestore": def(z.object({ before: itemSnap }).strict(), (a) => games.restoreItem(a.before as never)),
  "game.itemDelete": def(z.object({ id }).strict(), (a) => games.deleteItem(a.id)),
  "game.itemOrder": def(z.object({ mediaId: id, kind: itemKind, ids: z.array(id).max(2000) }).strict(), (a) => games.shieldItems(games.reorderItems(a.mediaId, a.kind, a.ids), { shield: getSettings().spoilerShield })),
  "game.itemRate": def(z.object({ id, rating: star.nullable(), favorite: z.boolean().optional() }).strict(), (a) => games.rateItem(a.id, a.rating, a.favorite)),
  "game.runDetail": def(z.object({ runId: id, patch: z.object({ difficulty: txt(60).nullable(), mode: z.enum(["story", "main", "completionist", "competitive", "sandbox", "coop", "other"]).nullable(), mainStatus: z.enum(["not_started", "in_progress", "finished", "abandoned"]).nullable(), optionalPercent: z.number().min(0).max(100).nullable(), achievementsDone: z.number().int().min(0).max(100000).nullable(), achievementsTotal: z.number().int().min(0).max(100000).nullable(), ending: txt(200).nullable(), platform: txt(60).nullable(), mods: txt(4000) }).partial().strict() }).strict(), (a) => games.setRunDetail(a.runId, a.patch)),
  "game.template": def(z.object({ mediaId: id, template: z.enum(TEMPLATE_KEYS as [string, ...string[]]).nullable() }).strict(), (a) => games.setTemplate(a.mediaId, a.template as never)),
  "game.summary": def(z.object({ mediaId: id }).strict(), (a) => games.gameSummary(a.mediaId)),
  "game.bosses": def(z.object({ mediaId: id.optional(), limit: z.number().int().min(1).max(500).optional() }).strict(), (a) => games.shieldBosses(games.bossRanking(a), getSettings().spoilerShield)),
  // reading & formats
  "reading.subtype": def(z.object({ mediaId: id, subtype: txt(40).nullable() }).strict(), (a) => reading.setSubtype(a.mediaId, a.subtype)),
  "reading.summary": def(z.object({ mediaId: id }).strict(), (a) => reading.readingSummary(a.mediaId)),
  // collection room (names avoid the existing collection.smart/meta/itemNote list actions)
  "collection.list": def(z.object({ scope: z.enum(["owned", "wishlist", "access", "all"]).optional(), type: kind.optional(), format: txt(20).optional(), platform: txt(60).optional(), shelf: txt(60).optional(), collector: z.boolean().optional(), q: txt(100).optional(), page: z.number().int().min(1).max(10000).optional(), pageSize: z.number().int().min(1).max(240).optional() }).strict(), (a) => coll.listCollection(a)),
  "collection.own": def(z.object({ mediaId: id, copy: ownFields }).strict(), (a) => coll.addOwned(a.mediaId, a.copy)),
  "collection.ownUpdate": def(z.object({ id, patch: ownFields }).strict(), (a) => coll.updateOwned(a.id, a.patch)),
  "collection.ownRestore": def(z.object({ before: ownSnap }).strict(), (a) => coll.restoreOwned(a.before as never)),
  "collection.ownRemove": def(z.object({ id }).strict(), (a) => coll.removeOwned(a.id)),
  "collection.acquire": def(z.object({ id, acquiredOn: day.nullable().optional(), priceCents: z.number().int().min(0).max(1e9 - 1).nullable().optional(), currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional() }).strict(), ({ id: oid, ...i }) => coll.acquire(oid, i)),
  "collection.totals": def(z.object({}).strict(), () => coll.collectionTotals()),
  // challenges (extend goals; period goals still use goal.set)
  "challenge.list": def(z.object({}).strict(), () => ch.listChallenges()),
  "challenge.create": def(
    z.object({ kind: z.enum(["range", "collection", "franchise", "kind_count"]), title: txt(120), metric: z.enum(GOAL_METRICS).optional(), target: z.number().positive().max(1e7).nullable().optional(), startsOn: day.nullable().optional(), endsOn: day.nullable().optional(), listId: id.optional(), franchiseId: id.optional(), mediaType: kind.optional(), everything: z.boolean().optional(), note: txt(4000).optional() }).strict(),
    (a) => ch.createChallenge(a),
  ),
  "challenge.update": def(z.object({ id, patch: z.object({ title: txt(120), target: z.number().positive().max(1e7), startsOn: day.nullable(), endsOn: day.nullable(), note: txt(4000) }).partial().strict() }).strict(), (a) => ch.updateChallenge(a.id, a.patch)),
  "challenge.restore": def(z.object({ before: z.object({ id, kind: z.enum(ch.CHALLENGE_KINDS), title: z.string(), target: z.number(), note: z.string(), window: z.object({ from: z.string().nullable(), to: z.string().nullable(), label: z.string() }) }).passthrough() }).strict(), (a) => ch.restoreChallenge(a.before)),
  "challenge.state": def(z.object({ id, completed: z.boolean().optional(), archived: z.boolean().optional() }).strict(), (a) => ch.setChallengeState(a.id, a)),
  "challenge.remind": def(z.object({ id, on: z.boolean() }).strict(), (a) => ch.setReminder(a.id, a.on)),
};
