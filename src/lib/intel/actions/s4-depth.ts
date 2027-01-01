import { z } from "zod";
import { def, day, id, kind, star, txt, type Def } from "../../eco/actionKit";
import * as ch from "../../s4/depth/characters";
import * as lore from "../../s4/depth/lore";
import * as lab from "../../s4/depth/lab";
import * as cmp from "../../s4/depth/compare";
import * as hall from "../../s4/depth/hall";
import * as aw from "../../s4/depth/awards";

/**
 * Sprint 04 depth actions: characters, lore, Rating Lab, comparisons, Hall of Fame, Awards.
 * Every write is owner-only via POST /api/eco; deletes return an exact-undo token.
 */
const role = z.enum(["protagonist", "antagonist", "supporting", "minor", "other"]);
const labSubject = z.enum(lab.LAB_SUBJECTS as [lab.LabSubject, ...lab.LabSubject[]]);
const partSubject = z.enum(["segment", "story_part", "arc", "moment", "franchise", "game_item", "theme_song", "lore"]);
const context = z.enum(["first", "rewatch", "revisit", "update"]);
const scoreList = z.array(z.object({ criterion: txt(40), score: star.nullable(), note: txt(1000).optional() }).strict()).max(50);
const loreKind = z.enum(lore.LORE_KINDS);
const loreInput = z
  .object({
    kind: loreKind, name: txt(200), aliases: z.array(txt(120)).max(30).optional(), description: txt(10000).optional(), imageUrl: z.string().url().max(2000).nullable().optional(),
    franchiseId: id.nullable().optional(), revealMediaId: id.nullable().optional(), revealEpisodeId: id.nullable().optional(), revealUnitId: id.nullable().optional(), note: txt(10000).optional(),
  })
  .strict();
const hallSubject = z.enum(hall.HALL_SUBJECTS as [string, ...string[]]);
const awardSubject = z.enum(aw.AWARD_SUBJECTS as [aw.AwardSubject, ...aw.AwardSubject[]]);
const status = z.enum(["nominee", "shortlist", "winner", "honorable"]);

export const ACTIONS_S4_DEPTH: Record<string, Def<z.ZodTypeAny>> = {
  // ---- characters
  "character.list": def(z.object({ q: txt(100).optional(), favorites: z.boolean().optional(), role: role.optional(), kind: kind.optional(), franchiseId: id.optional(), page: z.number().int().min(1).max(10000).optional() }).strict(), (a) => ch.listCharacterItems(a)),
  "character.profile": def(z.object({ id }).strict(), (a) => ch.characterProfile(a.id)),
  "character.extras": def(
    z.object({ id, patch: z.object({ aliases: z.array(txt(120)).max(30), versionLabel: txt(80).nullable(), versionOf: id.nullable(), franchiseId: id.nullable() }).partial().strict() }).strict(),
    (a) => ch.updateCharacterExtras(a.id, a.patch),
  ),
  "character.first": def(
    z.object({ id, mediaId: id, first: z.object({ segmentId: id.nullable(), episodeId: id.nullable(), unitId: id.nullable(), label: txt(100).nullable(), certainty: z.enum(["exact", "approximate", "unknown"]), continuity: txt(60) }).partial().strict() }).strict(),
    (a) => ch.setFirstAppearance(a.id, a.mediaId, a.first),
  ),
  "character.firstBy": def(
    z.object({ id, mediaId: id, first: z.object({ segmentId: id.nullable(), episodeNumber: z.number().int().min(0).max(100000).nullable(), unitKind: txt(20).nullable(), unitNumber: txt(20).nullable(), label: txt(100).nullable(), certainty: z.enum(["exact", "approximate", "unknown"]), continuity: txt(60) }).partial().strict() }).strict(),
    (a) => ch.setFirstAppearanceBy(a.id, a.mediaId, a.first),
  ),
  "character.setRole": def(z.object({ id, mediaId: id, role }).strict(), (a) => ch.setRoleOnly(a.id, a.mediaId, a.role)),
  "character.firstOptions": def(z.object({ mediaId: id }).strict(), (a) => ch.firstAppearanceOptions(a.mediaId)),
  "character.firstRestore": def(z.object({ id, mediaId: id, before: z.record(z.string(), z.unknown()) }).strict(), (a) => ch.restoreFirstAppearance(a.id, a.mediaId, a.before)),
  "character.relate": def(
    z.object({ characterId: id, otherId: id, relation: txt(60), mediaId: id.nullable().optional(), revealEpisodeId: id.nullable().optional(), revealUnitId: id.nullable().optional(), note: txt(2000).optional() }).strict(),
    (a) => ch.addRelation(a),
  ),
  "character.unrelate": def(z.object({ id }).strict(), (a) => ch.removeRelation(a.id)),
  "character.scores": def(z.object({ id, scores: scoreList, context: context.optional() }).strict(), (a) => lab.setSubjectScores("character", a.id, a.scores, a.context ?? "update")),
  "character.rate": def(z.object({ id, rating: star.nullable() }).strict(), (a) => ch.characterRating(a.id, a.rating)),
  "character.leaderboard": def(z.object({ board: z.enum(ch.LEADERBOARDS.map((b) => b.key) as [ch.BoardKey, ...ch.BoardKey[]]), franchiseId: id.optional() }).strict(), (a) => ch.characterLeaderboard(a.board, { franchiseId: a.franchiseId })),

  // ---- lore
  "lore.list": def(z.object({ kind: loreKind.optional(), franchiseId: id.optional(), q: txt(100).optional() }).strict(), (a) => lore.listLore(a)),
  "lore.get": def(z.object({ id }).strict(), (a) => lore.getLore(a.id)),
  "lore.add": def(loreInput, (a) => lore.addLore(a)),
  "lore.update": def(z.object({ id, patch: loreInput.partial() }).strict(), (a) => lore.updateLore(a.id, a.patch)),
  "lore.delete": def(z.object({ id }).strict(), (a) => lore.deleteLore(a.id)),
  "lore.link": def(
    z.object({ entityId: id, subject: z.enum(["character", "media", "lore"]), subjectId: id, relation: txt(60).optional(), revealEpisodeId: id.nullable().optional(), revealUnitId: id.nullable().optional(), note: txt(2000).optional() }).strict(),
    (a) => lore.linkLore(a),
  ),
  "lore.unlink": def(z.object({ id }).strict(), (a) => lore.unlinkLore(a.id)),

  // ---- Rating Lab (never touches your overall title rating)
  "lab.title": def(z.object({ mediaId: id }).strict(), (a) => lab.labTitle(a.mediaId)),
  "lab.scores": def(z.object({ subject: labSubject, id, scores: scoreList, context: context.optional() }).strict(), (a) => lab.setSubjectScores(a.subject, a.id, a.scores, a.context ?? "update")),
  "lab.scoresRestore": def(z.object({ subject: labSubject, id, before: z.array(z.object({ criterion: txt(40), score: star, note: z.string().max(1000) }).strict()).max(50) }).strict(), (a) => lab.restoreSubjectScores(a.subject, a.id, a.before)),
  "lab.rate": def(
    z.object({ subject: partSubject, id, patch: z.object({ rating: star.nullable(), review: txt(10000), favorite: z.boolean() }).partial().strict(), context: context.optional() }).strict(),
    (a) => lab.setSubjectRating(a.subject, a.id, a.patch, a.context ?? "update"),
  ),
  "lab.rateRestore": def(
    z.object({ subject: partSubject, id, before: z.object({ rating: star.nullable(), review: z.string().max(10000), favorite: z.boolean() }).strict().nullable() }).strict(),
    (a) => lab.restoreSubjectRating(a.subject, a.id, a.before),
  ),
  "lab.snapshot": def(z.object({ subject: labSubject, id, context, note: txt(500).optional() }).strict(), (a) => lab.recordRatingSnapshot(a.subject, a.id, a.context, a.note ?? "")),
  "lab.history": def(z.object({ subject: labSubject, id }).strict(), (a) => lab.ratingHistory(a.subject, a.id)),
  "lab.template.save": def(
    z.object({ id: id.optional(), name: txt(80), subject: z.enum(["media", "character", "part"]), kinds: z.array(z.string().max(20)).max(10), criteria: z.array(z.object({ key: txt(40), weight: z.number().min(0).max(10) }).strict()).min(1).max(30), isDefault: z.boolean().optional() }).strict(),
    (a) => lab.saveTemplate(a),
  ),
  "lab.template.delete": def(z.object({ id }).strict(), (a) => lab.deleteTemplate(a.id)),
  "lab.criterion.describe": def(z.object({ key: txt(40), description: txt(500) }).strict(), (a) => lab.setCriterionDescription(a.key, a.description)),
  "lab.criteria.ensureCharacter": def(z.object({}).strict(), () => (lab.ensureCharacterCriteria(), { ok: true })),

  // ---- comparisons
  "compare.run": def(z.object({ subjects: txt(400) }).strict(), (a) => cmp.compare(cmp.parseSubjects(a.subjects))),
  "compare.save": def(z.object({ name: txt(80), subjects: txt(400) }).strict(), (a) => cmp.saveComparison(a.name, a.subjects)),
  "compare.remove": def(z.object({ subjects: txt(400) }).strict(), (a) => cmp.removeComparison(a.subjects)),
  "compare.restore": def(z.object({ before: z.array(z.object({ name: txt(80), subjects: txt(400), savedAt: z.string().max(40) }).strict()).max(100) }).strict(), (a) => cmp.restoreComparisons(a.before)),

  // ---- Hall of Fame
  "hall.induct": def(z.object({ category: txt(80), subject: hallSubject, subjectId: id, note: txt(2000).optional(), inductedOn: day.nullable().optional() }).strict(), (a) => hall.induct({ ...a, subject: a.subject as hall.HallSubject, inductedOn: a.inductedOn ?? null })),
  "hall.update": def(z.object({ id, patch: z.object({ note: txt(2000), inductedOn: day.nullable(), category: txt(80) }).partial().strict() }).strict(), (a) => hall.updateHallEntry(a.id, a.patch)),
  "hall.reorder": def(z.object({ category: txt(80), ids: z.array(id).max(500) }).strict(), (a) => hall.reorderHall(a.category, a.ids)),
  "hall.remove": def(z.object({ id }).strict(), (a) => hall.removeFromHall(a.id)),

  // ---- Specular Awards
  "awards.create": def(z.object({ name: txt(120).optional(), year: z.number().int().min(1900).max(2200).optional(), fromDay: day.optional(), toDay: day.optional(), withDefaults: z.boolean().optional() }).strict(), (a) => aw.createCeremony(a)),
  "awards.view": def(z.object({ id }).strict(), (a) => aw.ceremonyView(a.id)),
  "awards.update": def(z.object({ id, patch: z.object({ name: txt(120), note: txt(4000), fromDay: day, toDay: day }).partial().strict() }).strict(), (a) => aw.updateCeremony(a.id, a.patch)),
  "awards.finalize": def(z.object({ id }).strict(), (a) => aw.finalizeCeremony(a.id)),
  "awards.reopen": def(z.object({ id, confirm: z.boolean() }).strict(), (a) => aw.reopenCeremony(a.id, a.confirm)),
  "awards.delete": def(z.object({ id }).strict(), (a) => aw.deleteCeremony(a.id)),
  "awards.category.add": def(z.object({ ceremonyId: id, name: txt(80), subject: awardSubject, kinds: z.array(kind).max(7).optional(), note: txt(2000).optional() }).strict(), (a) => aw.addCategory(a.ceremonyId, a)),
  "awards.category.rename": def(z.object({ id, name: txt(80) }).strict(), (a) => aw.renameCategory(a.id, a.name)),
  "awards.category.remove": def(z.object({ id }).strict(), (a) => aw.removeCategory(a.id)),
  "awards.suggestions": def(z.object({ categoryId: id }).strict(), (a) => aw.suggestionsFor(a.categoryId)),
  "awards.nominate": def(z.object({ categoryId: id, subject: awardSubject, subjectId: id, note: txt(2000).optional() }).strict(), (a) => aw.nominate(a.categoryId, a.subject, a.subjectId, a.note ?? "")),
  "awards.nominateSuggested": def(z.object({ categoryId: id, count: z.number().int().min(1).max(10).optional() }).strict(), (a) => aw.nominateSuggestions(a.categoryId, a.count ?? 5)),
  "awards.status": def(z.object({ id, status }).strict(), (a) => aw.setNomineeStatus(a.id, a.status)),
  "awards.statusRestore": def(z.object({ before: z.array(z.object({ id, status }).strict()).max(500) }).strict(), (a) => aw.restoreStatuses(a.before)),
  "awards.note": def(z.object({ id, note: txt(2000) }).strict(), (a) => aw.setNomineeNote(a.id, a.note)),
  "awards.unnominate": def(z.object({ id }).strict(), (a) => aw.removeNominee(a.id)),
  "awards.vote": def(z.object({ categoryId: id, left: id, right: id, result: z.enum(["left", "right", "tie", "skip"]) }).strict(), (a) => aw.vote(a.categoryId, a.left, a.right, a.result)),
  "awards.undoVote": def(z.object({ categoryId: id }).strict(), (a) => aw.undoVote(a.categoryId)),
};

