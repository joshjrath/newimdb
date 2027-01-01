import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { createBoard, setBoardTop } from "../../repo/boards";
import { createSubjectBoard, setSubjectEntries } from "../../repo/eco/subjectBoards";
import { newUid, now } from "../../repo/eco/util";
import { recordHistory } from "../history/record";
import { assignGroups, feeds, GROUP_LETTERS, planBracket, roundName, roundRobin, shuffle } from "./bracket";
import { assertEligible, cardsFor, cleanRef, parseRef, sameRef, type EntityRef, type PlayCard } from "./entities";

/**
 * Tournaments (Sprint 05). A result here is a bit of fun: it NEVER changes a rating, a character
 * ranking, a ranking board or an Award. You can copy a finished result into a NEW ranking board,
 * but only by asking for it explicitly (toBoard, which requires confirm: true).
 *
 * Every pick, undo, correction, seeding, completion and reopen is appended to tournament_log, so
 * clearing a result (which also clears the later results that depended on it) loses nothing.
 */

type Row = Record<string, unknown>;
export const BRACKET = "bracket";
const groupStage = (label: string) => `group:${label}`;

export interface TournamentRules {
  description?: string;
  groups?: { count: number; advance: number };
}
const parseRules = (s: unknown): TournamentRules => {
  try {
    const v = JSON.parse(String(s ?? "{}"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
const parseJson = (s: unknown): Record<string, unknown> => {
  try {
    return JSON.parse(String(s ?? "{}"));
  } catch {
    return {};
  }
};

export interface EntrantView {
  id: number;
  seed: number;
  group: string | null;
  card: PlayCard;
}
export interface MatchView {
  id: number;
  stage: string;
  round: number;
  slot: number;
  aId: number | null;
  bId: number | null;
  winnerId: number | null;
  tiebreak: string | null;
  note: string;
  decidedAt: string | null;
  bye: boolean;
  /** Both sides known and no result yet. */
  ready: boolean;
  /** Earlier meetings of the same two in your other tournaments. */
  history: { tournamentId: number; tournamentName: string; winnerSide: "a" | "b" }[];
}
export interface Standing {
  entrantId: number;
  wins: number;
  losses: number;
  played: number;
  place: number;
  /** How a tie on wins was split, if it was. */
  tiebreak: string | null;
  advances: boolean;
}
export interface LogView {
  id: number;
  action: string;
  matchId: number | null;
  winnerId: number | null;
  detail: Record<string, unknown>;
  at: string;
}
export interface TournamentView {
  id: number;
  uid: string;
  name: string;
  format: "single" | "groups";
  seeding: "manual" | "random";
  status: "setup" | "active" | "complete";
  stage: "setup" | "groups" | "bracket" | "done";
  rules: TournamentRules;
  draft: { id: number; name: string } | null;
  championId: number | null;
  entrants: EntrantView[];
  rounds: { round: number; name: string; matches: MatchView[] }[];
  groups: { label: string; standings: Standing[]; matches: MatchView[] }[];
  log: LogView[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  deletedAt: string | null;
}

const getRow = (db: DB, id: number, includeDeleted = false) => {
  const t = db.prepare(`SELECT * FROM tournament WHERE id = ?`).get(id) as Row | undefined;
  if (!t || (!includeDeleted && t.deleted_at)) throw new RepoError("not_found", "That tournament doesn't exist (or it's in Recently deleted).");
  return t;
};
const touch = (db: DB, id: number) => db.prepare(`UPDATE tournament SET updated_at = ? WHERE id = ?`).run(now(), id);
const log = (db: DB, tid: number, action: string, matchId: number | null, winnerId: number | null, detail: unknown = {}) =>
  db.prepare(`INSERT INTO tournament_log (tournament_id, match_id, action, winner_id, detail, at) VALUES (?,?,?,?,?,?)`).run(tid, matchId, action, winnerId, JSON.stringify(detail), now());

export interface TournamentInput {
  name: string;
  entrants: EntityRef[];
  format?: "single" | "groups";
  seeding?: "manual" | "random";
  groups?: { count: number; advance: number };
  description?: string;
  draftId?: number | null;
  /** Generate the bracket now (default). False leaves it in setup so you can reorder seeds. */
  start?: boolean;
}

function cleanGroups(n: number, g?: { count: number; advance: number }) {
  if (!g) throw new RepoError("invalid", "Say how many groups and how many advance from each.");
  const count = Math.round(g.count), advance = Math.round(g.advance);
  if (!(count >= 2 && count <= 8)) throw new RepoError("invalid", "Use 2 to 8 groups.");
  if (n < count * 3) throw new RepoError("invalid", `Groups need at least 3 entrants each (${count * 3} for ${count} groups).`);
  const smallest = Math.floor(n / count);
  if (!(advance >= 1 && advance < smallest)) throw new RepoError("invalid", `Between 1 and ${smallest - 1} can advance from each group.`);
  return { count, advance };
}

export function createTournament(i: TournamentInput, opts: { reveal?: boolean; rnd?: () => number; fromDraft?: boolean } = {}, db: DB = getDb()): number {
  const name = i.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new RepoError("invalid", "Give the tournament a name.");
  const refs: EntityRef[] = [];
  for (const r of i.entrants) {
    const c = cleanRef(r);
    if (refs.some((x) => sameRef(x, c))) continue; // the same thing twice would meet itself
    // From a draft, entrants are your picks as they are; otherwise each must be visible and exist.
    if (!opts.fromDraft) assertEligible("mixed", c, {}, { reveal: opts.reveal }, db);
    refs.push(c);
  }
  if (refs.length < 2) throw new RepoError("invalid", "A tournament needs at least two different entrants.");
  if (refs.length > 64) throw new RepoError("invalid", "Up to 64 entrants.");
  const format = i.format ?? "single";
  const rules: TournamentRules = {};
  if (i.description?.trim()) rules.description = i.description.trim().slice(0, 2000);
  if (format === "groups") rules.groups = cleanGroups(refs.length, i.groups);
  const seeding = i.seeding ?? "manual";
  const ordered = seeding === "random" ? shuffle(refs, opts.rnd) : refs;
  const kinds = new Set(ordered.map((r) => r.entity));
  const id = db.transaction(() => {
    const t = now();
    const { id } = db
      .prepare(`INSERT INTO tournament (uid, name, entrant_kind, format, seeding, status, draft_id, rules, created_at, updated_at) VALUES (?,?,?,?,?, 'setup', ?, ?, ?, ?) RETURNING id`)
      .get(newUid(), name, kinds.size === 1 ? [...kinds][0] : "mixed", format, seeding, i.draftId ?? null, JSON.stringify(rules), t, t) as { id: number };
    const ins = db.prepare(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id, custom_label) VALUES (?,?,?,?,?)`);
    ordered.forEach((r, k) => ins.run(id, k + 1, r.entity, r.entityId ?? null, r.customLabel ?? null));
    audit(db, "tournament_create", "tournament", id, { entrants: ordered.length, format, seeding });
    return id;
  })();
  if (i.start !== false) startTournament(id, db);
  return id;
}

/** Make a tournament from a draft: every pick as an entrant, or each seat's team as one entrant. */
export function tournamentFromDraft(draftId: number, o: { mode?: "picks" | "teams"; name?: string; seeding?: "manual" | "random"; format?: "single" | "groups"; groups?: { count: number; advance: number }; start?: boolean } = {}, opts: { rnd?: () => number } = {}, db: DB = getDb()): number {
  const d = db.prepare(`SELECT * FROM draft WHERE id = ? AND deleted_at IS NULL`).get(draftId) as Row | undefined;
  if (!d) throw new RepoError("not_found", "That draft doesn't exist.");
  const mode = o.mode ?? "picks";
  let entrants: EntityRef[];
  if (mode === "teams") {
    const seats = db.prepare(`SELECT p.name FROM draft_participant p WHERE p.draft_id = ? AND EXISTS (SELECT 1 FROM draft_pick k WHERE k.participant_id = p.id) ORDER BY p.position`).all(draftId) as { name: string }[];
    entrants = seats.map((s) => ({ entity: "custom", customLabel: `${s.name}'s team` }));
  } else {
    const picks = db.prepare(`SELECT entity, entity_id, custom_label FROM draft_pick WHERE draft_id = ? ORDER BY pick_no`).all(draftId) as Row[];
    // A pick whose record was deleted since can't enter; everything else keeps its draft order as seeding.
    entrants = picks.map(parseRef).filter((r) => r.entity === "custom" || exists(db, r));
  }
  if (entrants.length < 2) throw new RepoError("invalid", mode === "teams" ? "At least two seats need picks to make a team tournament." : "Make at least two picks first.");
  return createTournament({ name: o.name?.trim() || `${d.name} — ${mode === "teams" ? "team showdown" : "tournament"}`, entrants, format: o.format, groups: o.groups, seeding: o.seeding, draftId, start: o.start }, { rnd: opts.rnd, fromDraft: true }, db);
}

function exists(db: DB, r: EntityRef) {
  const table = r.entity === "faction" ? "lore_entity" : r.entity;
  return !!db.prepare(`SELECT 1 FROM "${table}" WHERE id = ?`).get(r.entityId);
}

const entrantRows = (db: DB, tid: number) => db.prepare(`SELECT * FROM tournament_entrant WHERE tournament_id = ? ORDER BY seed, id`).all(tid) as Row[];
const matchRows = (db: DB, tid: number) => db.prepare(`SELECT * FROM tournament_match WHERE tournament_id = ? ORDER BY stage, round, slot`).all(tid) as Row[];

/** Reorder seeds before the start (manual seeding). `order` lists every entrant id, favourite first. */
export function reseed(tid: number, order: number[], db: DB = getDb()) {
  const t = getRow(db, tid);
  if (t.status !== "setup") throw new RepoError("conflict", "Seeds are fixed once the tournament has started.");
  const ids = entrantRows(db, tid).map((e) => Number(e.id));
  if (order.length !== ids.length || new Set(order).size !== ids.length || !order.every((x) => ids.includes(x))) throw new RepoError("invalid", "List every entrant exactly once.");
  db.transaction(() => {
    order.forEach((eid, k) => db.prepare(`UPDATE tournament_entrant SET seed = ? WHERE id = ?`).run(-(k + 1), eid));
    db.prepare(`UPDATE tournament_entrant SET seed = -seed WHERE tournament_id = ?`).run(tid);
    db.prepare(`UPDATE tournament SET seeding = 'manual', updated_at = ? WHERE id = ?`).run(now(), tid);
  })();
  return getTournament(tid, {}, db);
}

/** Randomise seeds before the start. */
export function shuffleSeeds(tid: number, rnd: () => number = Math.random, db: DB = getDb()) {
  const t = getRow(db, tid);
  if (t.status !== "setup") throw new RepoError("conflict", "Seeds are fixed once the tournament has started.");
  const order = shuffle(entrantRows(db, tid).map((e) => Number(e.id)), rnd);
  reseed(tid, order, db);
  db.prepare(`UPDATE tournament SET seeding = 'random' WHERE id = ?`).run(tid);
  return getTournament(tid, {}, db);
}

/** Insert a bracket for `ordered` entrant ids (index 0 = top seed). Byes are decided at once. */
function insertBracket(db: DB, tid: number, ordered: number[]) {
  const plan = planBracket(ordered.length);
  const ins = db.prepare(`INSERT INTO tournament_match (tournament_id, stage, round, slot, a_id, b_id, winner_id, note, decided_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  const t = now();
  const byes: { slot: number; winner: number }[] = [];
  for (const m of plan.matches) {
    const a = m.aSeed ? ordered[m.aSeed - 1] : null;
    const b = m.bSeed ? ordered[m.bSeed - 1] : null;
    const bye = m.round === 1 && a != null && b == null;
    ins.run(tid, BRACKET, m.round, m.slot, a, b, bye ? a : null, bye ? "Bye" : "", bye ? t : null);
    if (bye) byes.push({ slot: m.slot, winner: a! });
  }
  for (const b of byes) place(db, tid, 1, b.slot, b.winner);
}

/** Put the winner of (round, slot) into the next match. */
function place(db: DB, tid: number, round: number, slot: number, winner: number | null) {
  const f = feeds(round, slot);
  db.prepare(`UPDATE tournament_match SET ${f.side}_id = ? WHERE tournament_id = ? AND stage = ? AND round = ? AND slot = ?`).run(winner, tid, BRACKET, f.round, f.slot);
}

export function startTournament(tid: number, db: DB = getDb()) {
  const t = getRow(db, tid);
  if (t.status !== "setup") throw new RepoError("conflict", "Already started.");
  const ents = entrantRows(db, tid);
  db.transaction(() => {
    if (t.format === "groups") {
      const g = parseRules(t.rules).groups!;
      const split = assignGroups(ents.length, g.count);
      const insM = db.prepare(`INSERT INTO tournament_match (tournament_id, stage, round, slot, a_id, b_id) VALUES (?,?,?,?,?,?)`);
      split.forEach((seeds, gi) => {
        const label = GROUP_LETTERS[gi];
        const members = seeds.map((s) => ents[s - 1]);
        members.forEach((e) => db.prepare(`UPDATE tournament_entrant SET group_label = ? WHERE id = ?`).run(label, e.id));
        roundRobin(members.length).forEach((day, di) => day.forEach(([x, y], si) => insM.run(tid, groupStage(label), di + 1, si, members[x].id, members[y].id)));
      });
    } else insertBracket(db, tid, ents.map((e) => Number(e.id)));
    db.prepare(`UPDATE tournament SET status = 'active', updated_at = ? WHERE id = ?`).run(now(), tid);
    log(db, tid, "seed", null, null, { order: ents.map((e) => Number(e.id)), seeding: t.seeding, format: t.format });
  })();
  return getTournament(tid, {}, db);
}

// ---- standings --------------------------------------------------------------------------------

function standingsFor(members: Row[], matches: Row[], advance: number): Standing[] {
  const s = new Map<number, Standing>(members.map((m) => [Number(m.id), { entrantId: Number(m.id), wins: 0, losses: 0, played: 0, place: 0, tiebreak: null, advances: false }]));
  for (const m of matches) {
    if (m.winner_id == null) continue;
    const w = Number(m.winner_id), l = Number(m.winner_id) === Number(m.a_id) ? Number(m.b_id) : Number(m.a_id);
    const sw = s.get(w), sl = s.get(l);
    if (sw) sw.wins++, sw.played++;
    if (sl) sl.losses++, sl.played++;
  }
  const seed = new Map(members.map((m) => [Number(m.id), Number(m.seed)]));
  const beat = (x: number, y: number) => matches.some((m) => Number(m.winner_id) === x && (Number(m.a_id) === y || Number(m.b_id) === y));
  const list = [...s.values()].sort((x, y) => {
    if (y.wins !== x.wins) return y.wins - x.wins;
    const tied = [...s.values()].filter((z) => z.wins === x.wins).length;
    if (tied === 2) {
      if (beat(x.entrantId, y.entrantId)) return -1;
      if (beat(y.entrantId, x.entrantId)) return 1;
    }
    return seed.get(x.entrantId)! - seed.get(y.entrantId)!;
  });
  list.forEach((x, k) => {
    x.place = k + 1;
    x.advances = k < advance;
    const tied = list.filter((z) => z.wins === x.wins);
    if (tied.length > 1) x.tiebreak = tied.length === 2 && (beat(tied[0].entrantId, tied[1].entrantId) || beat(tied[1].entrantId, tied[0].entrantId)) ? "Split by head-to-head" : "Split by seed";
  });
  return list;
}

/** When every group match has a result, build the knockout bracket from the standings. */
function maybeAdvanceGroups(db: DB, tid: number) {
  const t = getRow(db, tid);
  if (t.format !== "groups") return;
  const ms = matchRows(db, tid);
  if (ms.some((m) => m.stage === BRACKET)) return;
  const gms = ms.filter((m) => String(m.stage).startsWith("group:"));
  if (!gms.length || gms.some((m) => m.winner_id == null)) return;
  const g = parseRules(t.rules).groups!;
  const ents = entrantRows(db, tid);
  const labels = [...new Set(ents.map((e) => e.group_label as string).filter(Boolean))].sort();
  const table = labels.map((l) => standingsFor(ents.filter((e) => e.group_label === l), gms.filter((m) => m.stage === groupStage(l)), g.advance));
  // Group winners first (A, B, …), then runners-up…: standard seeding keeps same-group pairs apart.
  const ordered: number[] = [];
  for (let place = 0; place < g.advance; place++) for (const st of table) if (st[place]) ordered.push(st[place].entrantId);
  insertBracket(db, tid, ordered);
  log(db, tid, "seed", null, null, { stage: "bracket", order: ordered });
}

// ---- results ----------------------------------------------------------------------------------

const matchRow = (db: DB, matchId: number) => {
  const m = db.prepare(`SELECT * FROM tournament_match WHERE id = ?`).get(matchId) as Row | undefined;
  if (!m) throw new RepoError("not_found", "That match no longer exists.");
  return m;
};
function requireEditable(t: Row) {
  if (t.deleted_at) throw new RepoError("conflict", "Restore the tournament first.");
  if (t.status === "setup") throw new RepoError("conflict", "Start the tournament first.");
  if (t.status === "complete") throw new RepoError("conflict", "This tournament is complete — reopen it to change a result.");
}

/**
 * Clear the result that depended on (round, slot)'s winner, and everything after it. Each cleared
 * result is logged (as an 'undo' with cascadeFrom) before it's cleared.
 */
function clearDownstream(db: DB, tid: number, round: number, slot: number, cause: number) {
  const f = feeds(round, slot);
  const next = db.prepare(`SELECT * FROM tournament_match WHERE tournament_id = ? AND stage = ? AND round = ? AND slot = ?`).get(tid, BRACKET, f.round, f.slot) as Row | undefined;
  if (!next) return;
  if (next.winner_id != null) {
    log(db, tid, "undo", Number(next.id), null, { previousWinner: Number(next.winner_id), tiebreak: next.tiebreak ?? null, note: next.note ?? "", cascadeFrom: cause });
    clearDownstream(db, tid, f.round, f.slot, cause);
    db.prepare(`UPDATE tournament_match SET winner_id = NULL, tiebreak = NULL, decided_at = NULL WHERE id = ?`).run(next.id);
  }
  db.prepare(`UPDATE tournament_match SET ${f.side}_id = NULL WHERE id = ?`).run(next.id);
}

/** Group results feed the bracket: changing one removes the bracket (logged match by match). */
function clearBracketAfterGroupChange(db: DB, tid: number, cause: number) {
  const bms = db.prepare(`SELECT * FROM tournament_match WHERE tournament_id = ? AND stage = ? ORDER BY round, slot`).all(tid, BRACKET) as Row[];
  if (!bms.length) return;
  for (const m of bms) if (m.winner_id != null && !(Number(m.round) === 1 && m.b_id == null)) log(db, tid, "undo", Number(m.id), null, { previousWinner: Number(m.winner_id), tiebreak: m.tiebreak ?? null, note: m.note ?? "", cascadeFrom: cause, bracketCleared: true });
  log(db, tid, "undo", null, null, { bracketCleared: true, cascadeFrom: cause, matches: bms.map((m) => ({ round: m.round, slot: m.slot, a: m.a_id, b: m.b_id, winner: m.winner_id })) });
  db.prepare(`DELETE FROM tournament_match WHERE tournament_id = ? AND stage = ?`).run(tid, BRACKET);
}

function checkComplete(db: DB, tid: number) {
  const ms = db.prepare(`SELECT * FROM tournament_match WHERE tournament_id = ? AND stage = ? ORDER BY round DESC LIMIT 1`).get(tid, BRACKET) as Row | undefined;
  if (!ms || ms.winner_id == null) return;
  const t = getRow(db, tid);
  db.prepare(`UPDATE tournament SET status = 'complete', champion_id = ?, completed_at = ?, updated_at = ? WHERE id = ?`).run(ms.winner_id, now(), now(), tid);
  log(db, tid, "complete", Number(ms.id), Number(ms.winner_id), { champion: Number(ms.winner_id) });
  recordHistory({ kind: "tournament_completed", subject: "tournament", subjectId: tid, after: { name: t.name, championEntrantId: Number(ms.winner_id) }, note: String(t.name) }, db);
}

/** Pick (or correct) a match winner. Correcting clears the later results that depended on it. */
export function decide(matchId: number, winnerId: number, o: { tiebreak?: string | null; note?: string } = {}, opts: { reveal?: boolean } = {}, db: DB = getDb()): TournamentView {
  const m = matchRow(db, matchId);
  const tid = Number(m.tournament_id);
  const t = getRow(db, tid);
  requireEditable(t);
  if (m.a_id == null || m.b_id == null) throw new RepoError("conflict", Number(m.round) === 1 && m.stage === BRACKET ? "That's a bye." : "Both sides aren't known yet.");
  if (winnerId !== Number(m.a_id) && winnerId !== Number(m.b_id)) throw new RepoError("invalid", "The winner must be one of the two in this match.");
  const tiebreak = o.tiebreak === undefined ? ((m.tiebreak as string) ?? null) : o.tiebreak?.trim().slice(0, 500) || null;
  const note = o.note === undefined ? String(m.note ?? "") : o.note.trim().slice(0, 2000);
  const prev = m.winner_id == null ? null : Number(m.winner_id);
  const isGroup = String(m.stage).startsWith("group:");
  db.transaction(() => {
    if (prev === winnerId) {
      db.prepare(`UPDATE tournament_match SET tiebreak = ?, note = ? WHERE id = ?`).run(tiebreak, note, matchId);
      return;
    }
    if (prev != null) {
      log(db, tid, "correct", matchId, winnerId, { from: prev, to: winnerId, tiebreak, note });
      if (isGroup) clearBracketAfterGroupChange(db, tid, matchId);
      else clearDownstream(db, tid, Number(m.round), Number(m.slot), matchId);
    } else log(db, tid, "pick", matchId, winnerId, { tiebreak, note });
    db.prepare(`UPDATE tournament_match SET winner_id = ?, tiebreak = ?, note = ?, decided_at = ? WHERE id = ?`).run(winnerId, tiebreak, note, now(), matchId);
    if (isGroup) maybeAdvanceGroups(db, tid);
    else {
      place(db, tid, Number(m.round), Number(m.slot), winnerId);
      checkComplete(db, tid);
    }
    touch(db, tid);
  })();
  return getTournament(tid, opts, db);
}

/** Clear a result — and every later result that depended on it. All of it stays in the log. */
export function undoResult(matchId: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): TournamentView {
  const m = matchRow(db, matchId);
  const tid = Number(m.tournament_id);
  requireEditable(getRow(db, tid));
  if (m.winner_id == null) throw new RepoError("conflict", "That match has no result to undo.");
  if (m.stage === BRACKET && Number(m.round) === 1 && m.b_id == null) throw new RepoError("conflict", "A bye can't be undone.");
  db.transaction(() => {
    log(db, tid, "undo", matchId, null, { previousWinner: Number(m.winner_id), tiebreak: m.tiebreak ?? null, note: m.note ?? "" });
    if (String(m.stage).startsWith("group:")) clearBracketAfterGroupChange(db, tid, matchId);
    else clearDownstream(db, tid, Number(m.round), Number(m.slot), matchId);
    db.prepare(`UPDATE tournament_match SET winner_id = NULL, tiebreak = NULL, decided_at = NULL WHERE id = ?`).run(matchId);
    touch(db, tid);
  })();
  return getTournament(tid, opts, db);
}

/** Undo the most recent result (the log's latest pick/correct still standing). */
export function undoLast(tid: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): TournamentView {
  requireEditable(getRow(db, tid));
  const last = db.prepare(`SELECT * FROM tournament_match WHERE tournament_id = ? AND winner_id IS NOT NULL AND decided_at IS NOT NULL AND NOT (stage = ? AND round = 1 AND b_id IS NULL) ORDER BY decided_at DESC, id DESC LIMIT 1`).get(tid, BRACKET) as Row | undefined;
  if (!last) throw new RepoError("conflict", "No results to undo.");
  return undoResult(Number(last.id), opts, db);
}

/** Reopen a completed tournament so results can be changed (the champion is cleared until the final is decided again). */
export function reopenTournament(tid: number, db: DB = getDb()): TournamentView {
  const t = getRow(db, tid);
  if (t.status !== "complete") throw new RepoError("conflict", "Only a completed tournament can be reopened.");
  db.transaction(() => {
    log(db, tid, "reopen", null, (t.champion_id as number) ?? null, { champion: t.champion_id ?? null, completedAt: t.completed_at ?? null });
    db.prepare(`UPDATE tournament SET status = 'active', champion_id = NULL, completed_at = NULL, updated_at = ? WHERE id = ?`).run(now(), tid);
  })();
  return getTournament(tid, {}, db);
}

export function renameTournament(tid: number, name: string, description: string | undefined, db: DB = getDb()) {
  const t = getRow(db, tid);
  const n = name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!n) throw new RepoError("invalid", "Give the tournament a name.");
  const rules = parseRules(t.rules);
  if (description !== undefined) rules.description = description.trim().slice(0, 2000) || undefined;
  db.prepare(`UPDATE tournament SET name = ?, rules = ?, updated_at = ? WHERE id = ?`).run(n, JSON.stringify(rules), now(), tid);
  return getTournament(tid, {}, db);
}

export function deleteTournament(tid: number, db: DB = getDb()) {
  getRow(db, tid);
  db.prepare(`UPDATE tournament SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now(), now(), tid);
  audit(db, "tournament_delete", "tournament", tid, null);
  return { ok: true };
}
export function restoreTournament(tid: number, db: DB = getDb()) {
  getRow(db, tid, true);
  db.prepare(`UPDATE tournament SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now(), tid);
  audit(db, "tournament_restore", "tournament", tid, null);
  return { ok: true };
}

// ---- views ------------------------------------------------------------------------------------

export function getTournament(tid: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): TournamentView {
  const t = getRow(db, tid, true);
  const ents = entrantRows(db, tid);
  const cards = cardsFor(ents.map(parseRef), { reveal: opts.reveal }, db);
  const entrants: EntrantView[] = ents.map((e, k) => ({ id: Number(e.id), seed: Number(e.seed), group: (e.group_label as string) ?? null, card: cards[k] }));
  const ms = matchRows(db, tid);
  const refById = new Map(ents.map((e) => [Number(e.id), parseRef(e)]));
  const history = headToHead(db, tid, ms, refById);
  const view = (m: Row): MatchView => {
    const bye = m.stage === BRACKET && Number(m.round) === 1 && m.b_id == null && m.a_id != null;
    return {
      id: Number(m.id), stage: String(m.stage), round: Number(m.round), slot: Number(m.slot), aId: (m.a_id as number) ?? null, bId: (m.b_id as number) ?? null,
      winnerId: (m.winner_id as number) ?? null, tiebreak: (m.tiebreak as string) ?? null, note: String(m.note ?? ""), decidedAt: (m.decided_at as string) ?? null,
      bye, ready: m.a_id != null && m.b_id != null && m.winner_id == null, history: history.get(Number(m.id)) ?? [],
    };
  };
  const bms = ms.filter((m) => m.stage === BRACKET);
  const maxRound = bms.reduce((a, m) => Math.max(a, Number(m.round)), 0);
  const rounds = Array.from({ length: maxRound }, (_, k) => ({ round: k + 1, name: roundName(k + 1, maxRound), matches: bms.filter((m) => Number(m.round) === k + 1).map(view) }));
  const rules = parseRules(t.rules);
  const labels = [...new Set(ents.map((e) => e.group_label as string).filter(Boolean))].sort();
  const groups = labels.map((l) => {
    const gm = ms.filter((m) => m.stage === groupStage(l));
    return { label: l, standings: standingsFor(ents.filter((e) => e.group_label === l), gm, rules.groups?.advance ?? 1), matches: gm.map(view) };
  });
  const status = t.status as TournamentView["status"];
  const stage: TournamentView["stage"] = status === "setup" ? "setup" : status === "complete" ? "done" : t.format === "groups" && !bms.length ? "groups" : "bracket";
  const draft = t.draft_id ? ((db.prepare(`SELECT id, name FROM draft WHERE id = ?`).get(t.draft_id) as { id: number; name: string } | undefined) ?? null) : null;
  return {
    id: tid, uid: String(t.uid), name: String(t.name), format: t.format as "single" | "groups", seeding: t.seeding as "manual" | "random", status, stage, rules, draft,
    championId: (t.champion_id as number) ?? null, entrants, rounds, groups,
    log: (db.prepare(`SELECT * FROM tournament_log WHERE tournament_id = ? ORDER BY id`).all(tid) as Row[]).map((r) => ({ id: Number(r.id), action: String(r.action), matchId: (r.match_id as number) ?? null, winnerId: (r.winner_id as number) ?? null, detail: parseJson(r.detail), at: String(r.at) })),
    createdAt: String(t.created_at), updatedAt: String(t.updated_at), completedAt: (t.completed_at as string) ?? null, deletedAt: (t.deleted_at as string) ?? null,
  };
}

/** Earlier meetings of the same two (by the records they point at) in your other tournaments. */
function headToHead(db: DB, tid: number, ms: Row[], refs: Map<number, EntityRef>) {
  const out = new Map<number, MatchView["history"]>();
  const pending = ms.filter((m) => m.a_id != null && m.b_id != null);
  if (!pending.length) return out;
  const past = db
    .prepare(
      `SELECT m.id, m.tournament_id, t.name, m.winner_id, a.id AS aid, a.entity AS ae, a.entity_id AS aeid, a.custom_label AS ac, b.id AS bid, b.entity AS be, b.entity_id AS beid, b.custom_label AS bc
         FROM tournament_match m JOIN tournament t ON t.id = m.tournament_id AND t.deleted_at IS NULL
         JOIN tournament_entrant a ON a.id = m.a_id JOIN tournament_entrant b ON b.id = m.b_id
        WHERE m.tournament_id <> ? AND m.winner_id IS NOT NULL`,
    )
    .all(tid) as Row[];
  if (!past.length) return out;
  for (const m of pending) {
    const ra = refs.get(Number(m.a_id)), rb = refs.get(Number(m.b_id));
    if (!ra || !rb) continue;
    const hits: MatchView["history"] = [];
    for (const p of past) {
      const pa = { entity: p.ae, entityId: p.aeid, customLabel: p.ac } as EntityRef, pb = { entity: p.be, entityId: p.beid, customLabel: p.bc } as EntityRef;
      const aWon = Number(p.winner_id) === Number(p.aid);
      if (sameRef(pa, ra) && sameRef(pb, rb)) hits.push({ tournamentId: Number(p.tournament_id), tournamentName: String(p.name), winnerSide: aWon ? "a" : "b" });
      else if (sameRef(pa, rb) && sameRef(pb, ra)) hits.push({ tournamentId: Number(p.tournament_id), tournamentName: String(p.name), winnerSide: aWon ? "b" : "a" });
    }
    if (hits.length) out.set(Number(m.id), hits.slice(0, 10));
  }
  return out;
}

export interface TournamentSummary {
  id: number;
  name: string;
  status: string;
  format: string;
  entrants: number;
  decided: number;
  matches: number;
  champion: PlayCard | null;
  art: PlayCard[];
  draftId: number | null;
  updatedAt: string;
  completedAt: string | null;
  deletedAt: string | null;
}

export function listTournaments(opts: { deleted?: boolean; reveal?: boolean } = {}, db: DB = getDb()): TournamentSummary[] {
  const rows = db
    .prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM tournament_entrant e WHERE e.tournament_id = t.id) AS n,
              (SELECT COUNT(*) FROM tournament_match m WHERE m.tournament_id = t.id AND m.winner_id IS NOT NULL AND NOT (m.stage = 'bracket' AND m.round = 1 AND m.b_id IS NULL)) AS decided,
              (SELECT COUNT(*) FROM tournament_match m WHERE m.tournament_id = t.id AND NOT (m.stage = 'bracket' AND m.round = 1 AND m.b_id IS NULL)) AS total
         FROM tournament t WHERE t.deleted_at IS ${opts.deleted ? "NOT NULL" : "NULL"} ORDER BY t.updated_at DESC`,
    )
    .all() as Row[];
  return rows.map((t) => {
    const top = (db.prepare(`SELECT * FROM tournament_entrant WHERE tournament_id = ? ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, seed LIMIT 4`).all(t.id, t.champion_id ?? 0) as Row[]);
    const art = cardsFor(top.map(parseRef), { reveal: opts.reveal }, db);
    return {
      id: Number(t.id), name: String(t.name), status: String(t.status), format: String(t.format), entrants: Number(t.n), decided: Number(t.decided), matches: Number(t.total),
      champion: t.champion_id && Number(top[0]?.id) === Number(t.champion_id) ? art[0] : null, art, draftId: (t.draft_id as number) ?? null,
      updatedAt: String(t.updated_at), completedAt: (t.completed_at as string) ?? null, deletedAt: (t.deleted_at as string) ?? null,
    };
  });
}

/** Final placings: champion, runner-up, then by the round each entrant went out in (ties by seed). */
export function placings(tid: number, db: DB = getDb()): { entrantId: number; place: number; ref: EntityRef }[] {
  const ents = entrantRows(db, tid);
  const bms = (matchRows(db, tid).filter((m) => m.stage === BRACKET));
  const reach = new Map<number, number>();
  for (const e of ents) reach.set(Number(e.id), 0);
  for (const m of bms) for (const side of [m.a_id, m.b_id]) if (side != null) reach.set(Number(side), Math.max(reach.get(Number(side)) ?? 0, Number(m.round)));
  const final = bms.reduce<Row | null>((a, m) => (!a || Number(m.round) > Number(a.round) ? m : a), null);
  const champ = final?.winner_id != null ? Number(final.winner_id) : null;
  const seed = new Map(ents.map((e) => [Number(e.id), Number(e.seed)]));
  const order = ents.map((e) => Number(e.id)).sort((x, y) => (x === champ ? -1 : y === champ ? 1 : (reach.get(y)! - reach.get(x)!) || seed.get(x)! - seed.get(y)!));
  return order.map((eid, k) => ({ entrantId: eid, place: k + 1, ref: parseRef(ents.find((e) => Number(e.id) === eid)!) }));
}

/**
 * Explicit, confirmed: copy a completed tournament's placings into a NEW ranking board. Existing
 * boards, ratings, rankings and Awards are never touched. Only entrants of the chosen kind are
 * copied; withheld (spoiler) entrants are skipped unless you're viewing with spoilers.
 */
export function toBoard(tid: number, subject: "media" | "character" | "franchise", o: { confirm: true; name?: string; reveal?: boolean }, db: DB = getDb()) {
  if (o.confirm !== true) throw new RepoError("invalid", "Confirm first: this creates a new ranking board.");
  const t = getRow(db, tid);
  if (t.status !== "complete") throw new RepoError("conflict", "Finish the tournament first.");
  const list = placings(tid, db).filter((p) => p.ref.entity === subject && p.ref.entityId);
  const cards = cardsFor(list.map((p) => p.ref), { reveal: o.reveal }, db);
  const keep = list.filter((_, k) => !cards[k].withheld && !cards[k].missing).map((p) => p.ref.entityId!);
  if (!keep.length) throw new RepoError("invalid", "None of the entrants are of that kind.");
  const name = (o.name?.trim() || `${t.name} — result`).slice(0, 80);
  let boardId: number;
  if (subject === "media") {
    boardId = createBoard({ name, source: "any", mode: "top" }, db);
    setBoardTop(boardId, keep, db);
  } else {
    boardId = createSubjectBoard(name, subject, "top", db);
    setSubjectEntries(boardId, keep.map((entityId) => ({ entityId })), db);
  }
  audit(db, "tournament_to_board", "tournament", tid, { boardId, subject, count: keep.length });
  return { boardId, added: keep.length, skipped: list.length - keep.length, href: subject === "media" ? `/rankings?board=${boardId}` : `/rankings?view=boards&board=${boardId}` };
}
