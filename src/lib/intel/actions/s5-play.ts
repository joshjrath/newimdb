import { z } from "zod";
import { def, id, kind, txt, type Def } from "../../eco/actionKit";
import * as dr from "../../s5/play/drafts";
import * as tn from "../../s5/play/tournaments";
import * as mu from "../../s5/play/matchups";
import { POOLS, searchCandidates } from "../../s5/play/entities";

/**
 * Sprint 05 actions: play area (fantasy drafts, tournaments, character matchups).
 * Owner-only via POST /api/eco. None of these change ratings, rankings, boards or Awards; the one
 * action that writes to rankings (play.tournament.toBoard) creates a NEW board and requires
 * `confirm: true`. `reveal: true` is passed only by pages opened with ?spoilers=1.
 */
const reveal = z.boolean().optional();
const pool = z.enum(POOLS);
const role = z.enum(["protagonist", "antagonist", "supporting", "minor", "other"]);
const entity = z.enum(["media", "character", "franchise", "faction", "custom"]);
const ref = z.object({ entity, entityId: id.nullable().optional(), customLabel: txt(120).nullable().optional() }).strict();
const rules = z
  .object({ description: txt(2000).optional(), slots: z.array(txt(40)).max(50).optional(), template: txt(40).nullable().optional(), role: role.nullable().optional(), kinds: z.array(kind).max(7).nullable().optional(), franchiseId: id.nullable().optional() })
  .strict();
const rounds = z.number().int().min(1).max(50);
const orderMode = z.enum(["snake", "linear"]);
const budget = z.number().int().min(1).max(100000).nullable();
const names = z.array(txt(60)).max(16);
const groups = z.object({ count: z.number().int().min(2).max(8), advance: z.number().int().min(1).max(16) }).strict();
const format = z.enum(["single", "groups"]);
const seeding = z.enum(["manual", "random"]);
const position = z.object({ mediaId: id, episodeId: id.nullable().optional(), unitId: id.nullable().optional() }).strict();
const factor = z
  .object({
    id: txt(40).optional(), key: z.enum(mu.FACTOR_KEYS), label: txt(80).optional(), a: txt(1000).optional(), b: txt(1000).optional(),
    edge: z.enum(["a", "b", "even"]).nullable().optional(), basis: z.enum(mu.BASES), source: txt(500).optional(), position: position.nullable().optional(),
  })
  .strict();
const matchupInput = z
  .object({
    title: txt(160).optional(), aCharacterId: id.nullable().optional(), bCharacterId: id.nullable().optional(), aVersion: txt(120).optional(), bVersion: txt(120).optional(),
    aPosition: position.nullable().optional(), bPosition: position.nullable().optional(), conditions: txt(4000).optional(), factors: z.array(factor).max(60).optional(),
    conclusion: txt(8000).optional(), winner: z.enum(["a", "b", "draw", "undecided"]).nullable().optional(),
  })
  .strict();

export const ACTIONS_S5_PLAY: Record<string, Def<z.ZodTypeAny>> = {
  // ---- search (spoiler-safe)
  "play.search": def(z.object({ pool, q: txt(100).optional(), role: role.optional(), kinds: z.array(kind).max(7).optional(), franchiseId: id.optional(), reveal }).strict(), (a) =>
    searchCandidates(a.pool, a.q ?? "", { role: a.role, kinds: a.kinds, franchiseId: a.franchiseId }, { reveal: a.reveal }),
  ),

  // ---- drafts
  "play.draft.templates": def(z.object({}).strict(), () => dr.DRAFT_TEMPLATES),
  "play.draft.list": def(z.object({ deleted: z.boolean().optional(), reveal }).strict(), (a) => dr.listDrafts(a)),
  "play.draft.get": def(z.object({ id, reveal }).strict(), (a) => dr.getDraft(a.id, { reveal: a.reveal })),
  "play.draft.create": def(
    z.object({ name: txt(120), pool: pool.optional(), rules: rules.optional(), rounds: rounds.optional(), orderMode: orderMode.optional(), budget: budget.optional(), participants: names.optional() }).strict(),
    (a) => ({ id: dr.createDraft(a as dr.DraftInput) }),
  ),
  "play.draft.fromTemplate": def(z.object({ key: txt(40), participants: names.optional() }).strict(), (a) => ({ id: dr.createFromTemplate(a.key, a.participants) })),
  "play.draft.update": def(
    z.object({ id, patch: z.object({ name: txt(120), pool, rules, rounds, orderMode, budget }).partial().strict() }).strict(),
    (a) => dr.updateDraft(a.id, a.patch as Partial<dr.DraftInput>),
  ),
  "play.draft.seats": def(z.object({ id, names }).strict(), (a) => dr.setParticipants(a.id, a.names)),
  "play.draft.renameSeat": def(z.object({ participantId: id, name: txt(60) }).strict(), (a) => dr.renameParticipant(a.participantId, a.name)),
  "play.draft.randomize": def(z.object({ id }).strict(), (a) => dr.randomizeOrder(a.id)),
  "play.draft.candidates": def(z.object({ id, q: txt(100).optional(), reveal }).strict(), (a) => dr.draftCandidates(a.id, a.q ?? "", { reveal: a.reveal })),
  "play.draft.pick": def(z.object({ id, ref, slot: txt(40).nullable().optional(), cost: z.number().int().min(0).max(100000).nullable().optional(), reveal }).strict(), (a) =>
    dr.makePick(a.id, { ref: a.ref, slot: a.slot, cost: a.cost }, { reveal: a.reveal }),
  ),
  "play.draft.undoPick": def(z.object({ id, reveal }).strict(), (a) => dr.undoLastPick(a.id, { reveal: a.reveal })),
  "play.draft.replacePick": def(z.object({ pickId: id, ref, slot: txt(40).nullable().optional(), cost: z.number().int().min(0).max(100000).nullable().optional(), reveal }).strict(), (a) =>
    dr.replacePick(a.pickId, { ref: a.ref, ...(a.slot !== undefined ? { slot: a.slot } : {}), ...(a.cost !== undefined ? { cost: a.cost } : {}) }, { reveal: a.reveal }),
  ),
  "play.draft.finish": def(z.object({ id, finished: z.boolean() }).strict(), (a) => dr.setDraftFinished(a.id, a.finished)),
  "play.draft.duplicate": def(z.object({ id, withPicks: z.boolean().optional(), name: txt(120).optional() }).strict(), (a) => ({ id: dr.duplicateDraft(a.id, { withPicks: a.withPicks, name: a.name }) })),
  "play.draft.delete": def(z.object({ id }).strict(), (a) => dr.deleteDraft(a.id)),
  "play.draft.restore": def(z.object({ id }).strict(), (a) => dr.restoreDraft(a.id)),

  // ---- tournaments
  "play.tournament.list": def(z.object({ deleted: z.boolean().optional(), reveal }).strict(), (a) => tn.listTournaments(a)),
  "play.tournament.get": def(z.object({ id, reveal }).strict(), (a) => tn.getTournament(a.id, { reveal: a.reveal })),
  "play.tournament.create": def(
    z.object({ name: txt(120), entrants: z.array(ref).min(2).max(64), format: format.optional(), seeding: seeding.optional(), groups: groups.optional(), description: txt(2000).optional(), start: z.boolean().optional(), reveal }).strict(),
    (a) => ({ id: tn.createTournament(a, { reveal: a.reveal }) }),
  ),
  "play.tournament.fromDraft": def(
    z.object({ draftId: id, mode: z.enum(["picks", "teams"]).optional(), name: txt(120).optional(), seeding: seeding.optional(), format: format.optional(), groups: groups.optional(), start: z.boolean().optional() }).strict(),
    (a) => ({ id: tn.tournamentFromDraft(a.draftId, a) }),
  ),
  "play.tournament.reseed": def(z.object({ id, order: z.array(id).max(64) }).strict(), (a) => tn.reseed(a.id, a.order)),
  "play.tournament.shuffle": def(z.object({ id }).strict(), (a) => tn.shuffleSeeds(a.id)),
  "play.tournament.start": def(z.object({ id }).strict(), (a) => tn.startTournament(a.id)),
  "play.tournament.decide": def(z.object({ matchId: id, winnerId: id, tiebreak: txt(500).nullable().optional(), note: txt(2000).optional(), reveal }).strict(), (a) =>
    tn.decide(a.matchId, a.winnerId, { tiebreak: a.tiebreak, note: a.note }, { reveal: a.reveal }),
  ),
  "play.tournament.undo": def(z.object({ matchId: id, reveal }).strict(), (a) => tn.undoResult(a.matchId, { reveal: a.reveal })),
  "play.tournament.undoLast": def(z.object({ id, reveal }).strict(), (a) => tn.undoLast(a.id, { reveal: a.reveal })),
  "play.tournament.reopen": def(z.object({ id }).strict(), (a) => tn.reopenTournament(a.id)),
  "play.tournament.rename": def(z.object({ id, name: txt(120), description: txt(2000).optional() }).strict(), (a) => tn.renameTournament(a.id, a.name, a.description)),
  "play.tournament.delete": def(z.object({ id }).strict(), (a) => tn.deleteTournament(a.id)),
  "play.tournament.restore": def(z.object({ id }).strict(), (a) => tn.restoreTournament(a.id)),
  "play.tournament.toBoard": def(z.object({ id, subject: z.enum(["media", "character", "franchise"]), confirm: z.literal(true), name: txt(80).optional(), reveal }).strict(), (a) =>
    tn.toBoard(a.id, a.subject, { confirm: a.confirm, name: a.name, reveal: a.reveal }),
  ),

  // ---- matchups
  "play.matchup.list": def(z.object({ deleted: z.boolean().optional(), reveal }).strict(), (a) => mu.listMatchups(a)),
  "play.matchup.get": def(z.object({ id, reveal }).strict(), (a) => mu.getMatchup(a.id, { reveal: a.reveal })),
  "play.matchup.create": def(matchupInput.extend({ reveal }).strict(), (a) => {
    const { reveal: r, ...input } = a;
    return { id: mu.createMatchup(input, { reveal: r }) };
  }),
  "play.matchup.update": def(z.object({ id, patch: matchupInput, reveal }).strict(), (a) => mu.updateMatchup(a.id, a.patch, { reveal: a.reveal })),
  "play.matchup.delete": def(z.object({ id }).strict(), (a) => mu.deleteMatchup(a.id)),
  "play.matchup.restore": def(z.object({ id }).strict(), (a) => mu.restoreMatchup(a.id)),
  "play.positions": def(z.object({ mediaId: id }).strict(), (a) => mu.positionOptions(a.mediaId)),
};
