import { z } from "zod";
import { def, id, star, txt, type Def } from "../../eco/actionKit";
import * as mo from "../../s4/memory/moments";
import * as me from "../../s4/memory/memories";
import * as wk from "../../s4/memory/wiki";
import * as rv from "../../s4/memory/review";
import { rebuildSearchIndex, search, SEARCH_KINDS } from "../../s4/search";

/** Sprint 04 actions for the memory area: moments, memories, wiki, search, metadata review. */
const spoiler = z.enum(["none", "auto", "minor", "major"]);
const tags = z.array(txt(40)).max(20);
const url = z.string().url().max(2000).nullable();
const momentFields = {
  title: txt(200),
  kind: z.enum(mo.MOMENT_KINDS),
  segmentId: id.nullable(),
  episodeId: id.nullable(),
  unitId: id.nullable(),
  partId: id.nullable(),
  gameItemId: id.nullable(),
  positionLabel: txt(80).nullable(),
  timestampSec: z.number().int().min(0).max(1_000_000).nullable(),
  description: txt(4000),
  quote: txt(1000).nullable(),
  rating: star.nullable(),
  favorite: z.boolean(),
  spoiler,
  tags,
  linkUrl: url,
  note: txt(4000),
  characterIds: z.array(id).max(30),
};
const linkSubject = z.enum(me.MEMORY_LINK_SUBJECTS);
const memoryFields = {
  title: txt(200),
  body: txt(20000),
  kind: z.enum(me.MEMORY_KINDS),
  datePrecision: z.enum(me.DATE_PRECISIONS),
  onDay: txt(10).nullable(),
  toDay: txt(10).nullable(),
  place: txt(200).nullable(),
  favorite: z.boolean(),
  links: z.array(z.object({ subject: linkSubject, id }).strict()).max(50),
};
const wikiSubject = z.object({ subject: z.enum(["media", "character", "franchise", "lore", "moment", "memory", "wiki", "person", "list"]), id }).strict();
const wikiFields = {
  title: txt(200),
  body: txt(100_000),
  slug: txt(90),
  kind: z.enum(wk.WIKI_KINDS),
  verification: z.enum(wk.VERIFICATION),
  subject: wikiSubject.nullable(),
  revealMediaId: id.nullable(),
  revealEpisodeId: id.nullable(),
  revealUnitId: id.nullable(),
  tags,
  businessRelevant: z.boolean(),
};
const stamp = txt(40).optional();
const page = { limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().min(0).optional() };

export const ACTIONS_S4_MEMORY: Record<string, Def<z.ZodTypeAny>> = {
  // ---- moments
  "moment.create": def(z.object({ mediaId: id, ...momentFields }).partial().required({ mediaId: true, title: true }).strict(), (a) => mo.createMoment(a)),
  "moment.update": def(z.object({ id, expectUpdatedAt: stamp, ...momentFields }).partial().required({ id: true }).strict(), (a) => mo.updateMoment(a)),
  "moment.delete": def(z.object({ id }).strict(), (a) => mo.deleteMoment(a.id)),
  "moment.list": def(
    z.object({ mediaId: id, kind: z.enum(mo.MOMENT_KINDS), tag: txt(40), characterId: id, favorite: z.boolean(), listId: id, q: txt(200), sort: z.enum(["recent", "rating", "title", "position"]), ...page }).partial().strict(),
    (a) => mo.listMoments(a),
  ),
  "moment.targets": def(z.object({ mediaId: id, q: txt(100).optional() }).strict(), (a) => mo.momentTargets(a.mediaId, { q: a.q })),
  "moment.collections": def(z.object({}).strict(), () => mo.listMomentLists()),
  "moment.collection.create": def(z.object({ name: txt(120), note: txt(1000).optional() }).strict(), (a) => mo.createMomentList(a.name, a.note)),
  "moment.collection.rename": def(z.object({ id, name: txt(120), note: txt(1000).optional() }).strict(), (a) => mo.renameMomentList(a.id, a.name, a.note)),
  "moment.collection.delete": def(z.object({ id }).strict(), (a) => mo.deleteMomentList(a.id)),
  "moment.collection.add": def(z.object({ listId: id, momentId: id }).strict(), (a) => mo.addToMomentList(a.listId, a.momentId)),
  "moment.collection.remove": def(z.object({ listId: id, momentId: id }).strict(), (a) => mo.removeFromMomentList(a.listId, a.momentId)),
  "moment.collection.move": def(z.object({ listId: id, momentId: id, dir: z.union([z.literal(-1), z.literal(1)]) }).strict(), (a) => mo.moveInMomentList(a.listId, a.momentId, a.dir)),

  // ---- memories
  "memory.create": def(z.object(memoryFields).partial().required({ title: true }).strict(), (a) => me.createMemory(a)),
  "memory.update": def(z.object({ id, expectUpdatedAt: stamp, ...memoryFields }).partial().required({ id: true }).strict(), (a) => me.updateMemory(a)),
  "memory.delete": def(z.object({ id }).strict(), (a) => me.deleteMemory(a.id)),
  "memory.share": def(z.object({ id, approved: z.boolean(), confirm: z.boolean().optional() }).strict(), (a) => me.setMemoryShare(a.id, a.approved, a.confirm === true)),
  "memory.list": def(
    z.object({ kind: z.enum(me.MEMORY_KINDS), year: z.union([z.number().int().min(1900).max(2200), z.literal("undated")]), subject: z.object({ subject: linkSubject, id }).strict(), favorite: z.boolean(), approved: z.boolean(), q: txt(200), ...page }).partial().strict(),
    (a) => me.listMemories(a),
  ),
  "memory.archive": def(z.object({}).strict(), () => me.memoryArchive()),
  "memory.summary": def(z.object({ year: z.number().int().min(1900).max(2200) }).strict(), (a) => me.generatedYearSummary(a.year)),

  // ---- wiki
  "wiki.create": def(z.object(wikiFields).partial().required({ title: true }).strict(), (a) => wk.createWikiNote(a)),
  "wiki.update": def(z.object({ id, expectUpdatedAt: stamp, ...wikiFields }).partial().required({ id: true }).strict(), (a) => wk.updateWikiNote(a)),
  "wiki.delete": def(z.object({ id }).strict(), (a) => wk.deleteWikiNote(a.id)),
  "wiki.get": def(z.object({ id }).strict(), (a) => wk.getWikiNote(a.id)),
  "wiki.list": def(
    z.object({ kind: z.enum(wk.WIKI_KINDS), verification: z.enum(wk.VERIFICATION), tag: txt(40), subject: wikiSubject, q: txt(200), ...page }).partial().strict(),
    (a) => wk.listWikiNotes(a),
  ),
  "wiki.revisions": def(z.object({ id }).strict(), (a) => wk.listRevisions(a.id)),
  "wiki.revision": def(z.object({ id }).strict(), (a) => wk.getRevision(a.id) ?? null),
  "wiki.restoreRevision": def(z.object({ id, expectUpdatedAt: stamp }).strict(), (a) => wk.restoreRevision(a.id, a.expectUpdatedAt)),
  "wiki.history": def(z.object({ enabled: z.boolean() }).strict(), (a) => wk.setWikiHistory(a.enabled)),
  "wiki.preview": def(z.object({ body: txt(100_000) }).strict(), (a) => wk.parseBody(a.body)),

  // ---- search
  "search.query": def(z.object({ q: txt(200), kinds: z.array(z.enum(SEARCH_KINDS)).max(SEARCH_KINDS.length).optional(), limit: z.number().int().min(1).max(100).optional() }).strict(), (a) => search(a.q, { kinds: a.kinds, limit: a.limit })),
  "search.rebuild": def(z.object({}).strict(), () => rebuildSearchIndex()),

  // ---- metadata review
  "review.list": def(z.object({ category: z.enum(rv.REVIEW_CATEGORIES).optional(), ...page }).strict(), (a) => rv.reviewQueue(a)),
  "review.apply": def(z.object({ key: txt(200), approve: z.boolean() }).strict(), (a) => rv.applyReview(a.key, a.approve)),
  "review.dismiss": def(z.object({ key: txt(200) }).strict(), (a) => rv.dismissReview(a.key)),
  "review.undismiss": def(z.object({ key: txt(200) }).strict(), (a) => rv.undismissReview(a.key)),
  "review.clearDismissed": def(z.object({ confirm: z.literal(true) }).strict(), () => rv.clearDismissals()),
};
