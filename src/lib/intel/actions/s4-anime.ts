import { z } from "zod";
import { def, day, id, star, txt, type Def } from "../../eco/actionKit";
import * as st from "../../s4/anime/structure";
import * as ep from "../../s4/anime/episodes";
import * as ord from "../../s4/anime/orders";
import * as meta from "../../s4/anime/meta";
import * as ad from "../../s4/anime/adaptation";
import * as uni from "../../s4/anime/universe";
import { episodeAtPosition, unitByNumber } from "../../s4/anime/reveal";
import { RepoError } from "../../errors";

/** Ranges given as main-order positions (what the episode list shows) are resolved to episode ids. */
const posRange = z.object({ fromPos: z.number().int().min(1).max(100000), toPos: z.number().int().min(1).max(100000) }).strict();
function resolveRanges(mediaId: number, ranges: (z.infer<typeof posRange> | Record<string, number | undefined>)[] | undefined) {
  return ranges?.map((r) => {
    if ("fromPos" in r && r.fromPos != null) {
      const f = episodeAtPosition(mediaId, Number(r.fromPos)), t = episodeAtPosition(mediaId, Number(r.toPos));
      if (!f || !t) throw new RepoError("invalid", `There's no episode ${!f ? r.fromPos : r.toPos} in the main order.`);
      return { fromEpisodeId: f, toEpisodeId: t };
    }
    return r as { fromEpisodeId?: number; toEpisodeId?: number; fromUnitId?: number; toUnitId?: number };
  });
}
function resolveChapter(sourceId: number, n: string | null | undefined) {
  if (!n?.trim()) return { id: null, label: null };
  return { id: unitByNumber(sourceId, n), label: `Chapter ${n.trim()}` };
}

/** Sprint 04 actions for the anime area: structure, episodes, orders, metadata, adaptations, universes. */
const certainty = z.enum(["exact", "approximate", "unknown"]);
const range = z.union([z.object({ fromEpisodeId: id.optional(), toEpisodeId: id.optional(), fromUnitId: id.optional(), toUnitId: id.optional() }).strict(), z.object({ fromPos: z.number().int().min(1).max(100000), toPos: z.number().int().min(1).max(100000) }).strict()]);
const orderItem = z.object({ mediaId: id.optional(), segmentId: id.optional(), episodeId: id.optional(), partId: id.optional(), unitId: id.optional(), note: txt(500).optional() }).strict();
const win = z.object({ offset: z.number().int().min(0).max(1_000_000), limit: z.number().int().min(1).max(500) }).strict().optional();
const mapping = z.object({
  episodeId: id.nullable().optional(), partId: id.nullable().optional(), fromUnitId: id.nullable().optional(), toUnitId: id.nullable().optional(),
  fromLabel: txt(60).nullable().optional(), toLabel: txt(60).nullable().optional(), precision: z.enum(["exact", "approximate", "user", "unknown"]).optional(), animeOriginal: z.boolean().optional(), note: txt(1000).optional(),
}).strict();

export const ACTIONS_S4_ANIME: Record<string, Def<z.ZodTypeAny>> = {
  // ---- sagas / arcs / parts
  "anime.parts": def(z.object({ mediaId: id }).strict(), (a) => st.listParts(a.mediaId)),
  "anime.part.create": def(
    z.object({ mediaId: id, name: txt(120), kind: z.enum(["saga", "arc", "part", "season_arc"]).optional(), parentId: id.nullable().optional(), canon: z.enum(["canon", "filler", "mixed", "original", "unknown"]).optional(), continuity: txt(60).optional(), certainty: certainty.optional(), note: txt(2000).optional(), ranges: z.array(range).max(50).optional() }).strict(),
    (a) => st.createPart({ ...a, ranges: resolveRanges(a.mediaId, a.ranges) }),
  ),
  "anime.part.update": def(
    z.object({ id, patch: z.object({ name: txt(120), kind: z.enum(["saga", "arc", "part", "season_arc"]), parentId: id.nullable(), position: z.number().min(-1e6).max(1e6), canon: z.enum(["canon", "filler", "mixed", "original", "unknown"]), continuity: txt(60), certainty, note: txt(2000), ranges: z.array(range).max(50) }).partial().strict() }).strict(),
    (a) => st.updatePart(a.id, { ...a.patch, ranges: a.patch.ranges ? resolveRanges(st.partMedia(a.id), a.patch.ranges) : undefined }),
  ),
  "anime.part.delete": def(z.object({ id }).strict(), (a) => st.deletePart(a.id)),
  "anime.part.rate": def(z.object({ id, rating: star.nullable().optional(), review: txt(20000).optional(), favorite: z.boolean().optional() }).strict(), (a) => st.ratePart(a.id, a)),

  // ---- episodes (paged; metadata kept apart from your values)
  "anime.episodes": def(
    z.object({ mediaId: id, page: z.number().int().min(1).max(100000).optional(), pageSize: z.number().int().min(10).max(100).optional(), segmentId: id.optional(), canon: z.enum(["canon", "filler", "mixed", "original", "recap", "special", "unknown", "not-filler"]).optional(), state: z.enum(["watched", "unwatched", "skipped"]).optional(), favorite: z.boolean().optional(), partId: id.optional(), around: z.number().int().min(1).optional() }).strict(),
    (a) => ep.episodePage(a),
  ),
  "anime.episode.meta": def(z.object({ episodeId: id, canon: z.enum(["canon", "filler", "mixed", "original", "recap", "special", "unknown"]).optional(), certainty: certainty.optional(), broadcastOn: day.nullable().optional() }).strict(), (a) => ep.setEpisodeMeta(a.episodeId, { ...a, source: "user" })),
  "anime.episode.metaClear": def(z.object({ episodeId: id }).strict(), (a) => ep.clearEpisodeMeta(a.episodeId)),
  "anime.episode.review": def(z.object({ episodeId: id, body: txt(20000).optional(), note: txt(4000).optional(), spoiler: z.boolean().optional(), expectedUpdatedAt: txt(40).optional() }).strict(), (a) => ep.saveEpisodeReview(a.episodeId, a)),
  "anime.episode.reviewGet": def(z.object({ episodeId: id }).strict(), (a) => ({ review: ep.getEpisodeReview(a.episodeId), rewatches: ep.listRewatches(a.episodeId) })),
  "anime.episode.rewatch": def(z.object({ episodeId: id, watchedOn: day.nullable().optional(), rating: star.nullable().optional(), note: txt(2000).optional() }).strict(), (a) => ep.addRewatch(a.episodeId, a)),
  "anime.episode.rewatchRemove": def(z.object({ id }).strict(), (a) => ep.removeRewatch(a.id)),

  // ---- viewing orders
  "anime.orders": def(z.object({ mediaId: id.optional(), franchiseId: id.optional() }).strict(), (a) => ord.ordersFor(a)),
  "anime.order.view": def(
    z.object({ orderId: id.optional(), mediaId: id.optional(), franchiseId: id.optional(), derived: z.enum(["release", "canon"]).optional(), window: win }).strict(),
    (a) => (a.orderId ? ord.getOrder(a.orderId, a.window) : a.franchiseId ? ord.derivedFranchiseOrder(a.franchiseId) : a.mediaId ? ord.derivedTitleOrder(a.mediaId, a.derived ?? "release", a.window) : null),
  ),
  "anime.order.create": def(z.object({ mediaId: id.optional(), franchiseId: id.optional(), name: txt(120), kind: z.enum(["chronological", "recommended", "custom"]), note: txt(2000).optional(), certainty: certainty.optional(), items: z.array(orderItem).max(5000) }).strict(), (a) => ord.createOrder(a)),
  "anime.order.items": def(z.object({ id, items: z.array(orderItem).max(5000), expectedUpdatedAt: txt(40).optional() }).strict(), (a) => ord.setOrderItems(a.id, a.items, a.expectedUpdatedAt)),
  "anime.order.rename": def(z.object({ id, name: txt(120).optional(), note: txt(2000).optional(), kind: z.enum(["chronological", "recommended", "custom"]).optional() }).strict(), (a) => ord.renameOrder(a.id, a)),
  "anime.order.delete": def(z.object({ id }).strict(), (a) => ord.deleteOrder(a.id)),

  // ---- credits, themes, dub/sub
  "anime.credit.add": def(z.object({ mediaId: id, person: txt(160), role: z.enum(meta.CREDIT_ROLES as [meta.CreditRole, ...meta.CreditRole[]]), characterId: id.nullable().optional(), language: txt(40).nullable().optional() }).strict(), (a) => ({ ...meta.addCredit({ ...a, source: "user" }), credits: meta.creditsFor(a.mediaId) })),
  "anime.credit.remove": def(z.object({ id }).strict(), (a) => meta.removeCredit(a.id)),
  "anime.credit.favorite": def(z.object({ id, favorite: z.boolean() }).strict(), (a) => meta.favoriteCredit(a.id, a.favorite)),
  "anime.theme.add": def(z.object({ mediaId: id, kind: z.enum(["opening", "ending", "insert", "theme"]), number: z.number().int().min(1).max(999).nullable().optional(), title: txt(200), artist: txt(200).nullable().optional(), episodes: txt(60).nullable().optional(), segmentId: id.nullable().optional() }).strict(), (a) => meta.addTheme(a)),
  "anime.theme.rate": def(z.object({ id, rating: star.nullable().optional(), favorite: z.boolean().optional(), note: txt(2000).optional() }).strict(), (a) => meta.rateTheme(a.id, a)),
  "anime.theme.remove": def(z.object({ id }).strict(), (a) => meta.removeTheme(a.id)),
  "anime.pref": def(z.object({ mediaId: id, audio: z.enum(["sub", "dub", "either", "original"]).nullable().optional(), languages: z.array(txt(40)).max(12).optional(), note: txt(1000).optional() }).strict(), (a) => meta.setPref(a.mediaId, a)),

  // ---- adaptation mappings
  "adapt.list": def(z.object({ mediaId: id, sourceId: id.optional(), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional() }).strict(), (a) => ad.mappingsFor(a.mediaId, a)),
  "adapt.add": def(mapping.extend({ mediaId: id, sourceMediaId: id }).strict(), (a) => ({ id: ad.addMapping(a), ...ad.mappingsFor(a.mediaId, { sourceId: a.sourceMediaId }) })),
  /** Same as adapt.add, but by what you see: episode position in the main order and chapter numbers. */
  "adapt.addByNumber": def(
    z.object({ mediaId: id, sourceMediaId: id, episodePos: z.number().int().min(1).max(100000), fromChapter: txt(20).optional(), toChapter: txt(20).optional(), precision: z.enum(["exact", "approximate", "user", "unknown"]).optional(), animeOriginal: z.boolean().optional(), note: txt(1000).optional() }).strict(),
    (a) => {
      const episodeId = episodeAtPosition(a.mediaId, a.episodePos);
      if (!episodeId) throw new RepoError("invalid", `There's no episode ${a.episodePos} in the main order.`);
      const from = resolveChapter(a.sourceMediaId, a.fromChapter), to = resolveChapter(a.sourceMediaId, a.toChapter ?? a.fromChapter);
      const mid = ad.addMapping({ mediaId: a.mediaId, sourceMediaId: a.sourceMediaId, episodeId, fromUnitId: from.id, toUnitId: to.id, fromLabel: from.id ? null : from.label, toLabel: to.id ? null : to.label, precision: a.precision, animeOriginal: a.animeOriginal, note: a.note });
      return { id: mid, ...ad.mappingsFor(a.mediaId, { sourceId: a.sourceMediaId }) };
    },
  ),
  "adapt.update": def(z.object({ id, patch: mapping }).strict(), (a) => ad.updateMapping(a.id, a.patch)),
  "adapt.remove": def(z.object({ id }).strict(), (a) => ad.removeMapping(a.id)),
  "adapt.continue": def(z.object({ adaptationId: id, sourceId: id }).strict(), (a) => ({ next: ad.continueReading(a.adaptationId, a.sourceId), progress: ad.adaptationProgress(a.adaptationId, a.sourceId) })),

  // ---- universes
  "universe.relate": def(z.object({ fromId: id, toId: id, relation: z.enum(uni.UNIVERSE_RELATIONS), note: txt(500).optional() }).strict(), (a) => uni.relate(a.fromId, a.toId, a.relation, a.note)),
  "universe.candidates": def(z.object({ franchiseId: id, q: txt(100) }).strict(), (a) => uni.universeCandidates(a.franchiseId, a.q)),
};
