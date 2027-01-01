import { getDb, type DB } from "../../db";
import { MEDIA_TYPES, type MediaType } from "../../domain/types";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { newUid, now } from "../../repo/eco/util";
import type { Role } from "../../s4/depth/characters";
import { recordHistory } from "../history/record";
import { seatFor, shuffle } from "./bracket";
import { assertEligible, cardsFor, cleanRef, parseRef, POOL_LABEL, POOLS, sameRef, searchCandidates, type Candidate, type EntityRef, type PlayCard, type Pool, type Restriction } from "./entities";

/**
 * Fantasy drafts (Sprint 05). Entirely separate from your opinions: a pick never changes a
 * rating, a character ranking, a ranking board or an Award.
 *
 * Participants are LOCAL named seats (you and whoever is in the room). There are no accounts,
 * invitations or sharing: "inviting" someone means adding a seat with their name.
 */

export const ROLES: Role[] = ["protagonist", "antagonist", "supporting", "minor", "other"];

export interface DraftRules extends Restriction {
  /** Your own house rules, in your words. */
  description?: string;
  /** Named roster spots ("Leader", "Strategist"…). Each seat fills each spot once. */
  slots?: string[];
  /** The one-tap template this started from, if any. */
  template?: string | null;
}

export interface DraftTemplate {
  key: string;
  name: string;
  pool: Pool;
  rounds: number;
  blurb: string;
  rules: DraftRules;
}

export const DRAFT_TEMPLATES: DraftTemplate[] = [
  { key: "anime-protagonists", name: "Ultimate anime protagonist team", pool: "character", rounds: 5, blurb: "Five heroes from the anime you've watched.", rules: { role: "protagonist", kinds: ["anime"] } },
  { key: "villains", name: "Favourite villains", pool: "character", rounds: 5, blurb: "The antagonists you love to hate.", rules: { role: "antagonist" } },
  { key: "superheroes", name: "Best superhero roster", pool: "character", rounds: 6, blurb: "Assemble a team — leader, muscle, brains and more.", rules: { slots: ["Leader", "Powerhouse", "Strategist", "Speedster", "Wildcard", "Support"] } },
  { key: "all-time", name: "All-time lineup", pool: "media", rounds: 5, blurb: "The titles that define your taste, any format.", rules: {} },
  { key: "anime-cast", name: "Best anime cast", pool: "character", rounds: 6, blurb: "Build the perfect ensemble from anime characters.", rules: { kinds: ["anime"] } },
  { key: "gaming", name: "Best gaming characters", pool: "character", rounds: 5, blurb: "Icons from the games you've played.", rules: { kinds: ["game"] } },
  { key: "crossover", name: "Crossover team", pool: "mixed", rounds: 5, blurb: "Anything goes: characters, factions, titles — even custom picks.", rules: { slots: ["Leader", "Heavy hitter", "Tactician", "Secret weapon", "Heart of the team"] } },
];

type Row = Record<string, unknown>;

export interface PickView {
  id: number;
  pickNo: number;
  round: number;
  participantId: number;
  card: PlayCard;
  slot: string | null;
  cost: number | null;
  createdAt: string;
}
export interface ParticipantView {
  id: number;
  name: string;
  position: number;
  isOwner: boolean;
  spent: number;
  picks: PickView[];
}
export interface DraftView {
  id: number;
  uid: string;
  name: string;
  pool: Pool;
  poolLabel: string;
  rules: DraftRules;
  rounds: number;
  orderMode: "snake" | "linear";
  budget: number | null;
  status: "setup" | "drafting" | "complete";
  copiedFrom: { id: number; name: string } | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  participants: ParticipantView[];
  picks: PickView[];
  totalPicks: number;
  onClock: { pickNo: number; round: number; participantId: number } | null;
  tournaments: { id: number; name: string; status: string }[];
}

export function parseRules(s: unknown): DraftRules {
  try {
    const v = JSON.parse(String(s ?? "{}"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as DraftRules) : {};
  } catch {
    return {};
  }
}

function cleanRules(r: DraftRules = {}): DraftRules {
  const out: DraftRules = {};
  if (r.description?.trim()) out.description = r.description.trim().slice(0, 2000);
  if (r.role) {
    if (!ROLES.includes(r.role)) throw new RepoError("invalid", "Unknown role.");
    out.role = r.role;
  }
  if (r.kinds?.length) {
    const k = [...new Set(r.kinds)].filter((x) => (MEDIA_TYPES as readonly string[]).includes(x)) as MediaType[];
    if (k.length) out.kinds = k;
  }
  if (r.franchiseId) out.franchiseId = r.franchiseId;
  if (r.slots?.length) {
    const slots = [...new Set(r.slots.map((s) => s.replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean))].slice(0, 50);
    if (slots.length) out.slots = slots;
  }
  if (r.template) out.template = String(r.template).slice(0, 40);
  return out;
}

const getRow = (db: DB, id: number, includeDeleted = false) => {
  const d = db.prepare(`SELECT * FROM draft WHERE id = ?`).get(id) as Row | undefined;
  if (!d || (!includeDeleted && d.deleted_at)) throw new RepoError("not_found", "That draft doesn't exist (or it's in Recently deleted).");
  return d;
};
const touch = (db: DB, id: number) => db.prepare(`UPDATE draft SET updated_at = ? WHERE id = ?`).run(now(), id);

export interface DraftInput {
  name: string;
  pool?: Pool;
  rules?: DraftRules;
  rounds?: number;
  orderMode?: "snake" | "linear";
  budget?: number | null;
  participants?: string[];
}

export function createDraft(i: DraftInput, db: DB = getDb()): number {
  const name = i.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new RepoError("invalid", "Give the draft a name.");
  const pool = i.pool ?? "character";
  if (!POOLS.includes(pool)) throw new RepoError("invalid", "Unknown pool.");
  const rules = cleanRules(i.rules);
  const rounds = Math.round(i.rounds ?? rules.slots?.length ?? 5);
  if (!(rounds >= 1 && rounds <= 50)) throw new RepoError("invalid", "Rounds go from 1 to 50.");
  if (rules.slots && rules.slots.length < rounds) throw new RepoError("invalid", `Name at least ${rounds} roster spots, or use fewer rounds.`);
  const budget = i.budget == null ? null : Math.round(i.budget);
  if (budget != null && !(budget >= 1 && budget <= 100000)) throw new RepoError("invalid", "A budget is a whole number from 1 to 100,000.");
  const names = (i.participants ?? []).map((n) => n.replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean);
  if (names.length > 16) throw new RepoError("invalid", "Up to 16 seats.");
  const seats = names.length ? names : ["You"];
  return db.transaction(() => {
    const t = now();
    const { id } = db
      .prepare(`INSERT INTO draft (uid, name, pool, rules, rounds, order_mode, budget, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'setup', ?, ?) RETURNING id`)
      .get(newUid(), name, pool, JSON.stringify(rules), rounds, i.orderMode ?? "snake", budget, t, t) as { id: number };
    const ins = db.prepare(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?,?,?,?)`);
    seats.forEach((n, k) => ins.run(id, n, k, k === 0 ? 1 : 0));
    audit(db, "draft_create", "draft", id, { pool, seats: seats.length });
    return id;
  })();
}

export function createFromTemplate(key: string, participants?: string[], db: DB = getDb()): number {
  const t = DRAFT_TEMPLATES.find((x) => x.key === key);
  if (!t) throw new RepoError("not_found", "Unknown template.");
  return createDraft({ name: t.name, pool: t.pool, rounds: t.rounds, rules: { ...t.rules, template: t.key }, participants }, db);
}

function pickRows(db: DB, id: number) {
  return db.prepare(`SELECT * FROM draft_pick WHERE draft_id = ? ORDER BY pick_no`).all(id) as Row[];
}

export function getDraft(id: number, opts: { reveal?: boolean; includeDeleted?: boolean } = {}, db: DB = getDb()): DraftView {
  const d = getRow(db, id, opts.includeDeleted ?? true);
  const parts = db.prepare(`SELECT * FROM draft_participant WHERE draft_id = ? ORDER BY position, id`).all(id) as Row[];
  const rows = pickRows(db, id);
  const cards = cardsFor(rows.map(parseRef), { reveal: opts.reveal }, db);
  const n = parts.length;
  const picks: PickView[] = rows.map((r, k) => ({
    id: Number(r.id), pickNo: Number(r.pick_no), round: Math.ceil(Number(r.pick_no) / Math.max(1, n)), participantId: Number(r.participant_id), card: cards[k],
    slot: (r.slot as string) ?? null, cost: (r.cost as number) ?? null, createdAt: String(r.created_at),
  }));
  const rounds = Number(d.rounds);
  const total = rounds * n;
  const status = d.status as DraftView["status"];
  const nextNo = picks.length + 1;
  const onClock = status !== "complete" && n > 0 && nextNo <= total ? (() => {
    const s = seatFor(nextNo, n, d.order_mode as "snake" | "linear");
    return { pickNo: nextNo, round: s.round, participantId: Number(parts[s.seat].id) };
  })() : null;
  const copied = d.copied_from ? (db.prepare(`SELECT id, name FROM draft WHERE id = ?`).get(d.copied_from) as { id: number; name: string } | undefined) : undefined;
  return {
    id, uid: String(d.uid), name: String(d.name), pool: d.pool as Pool, poolLabel: POOL_LABEL[d.pool as Pool] ?? String(d.pool), rules: parseRules(d.rules), rounds,
    orderMode: d.order_mode as "snake" | "linear", budget: (d.budget as number) ?? null, status, copiedFrom: copied ?? null,
    createdAt: String(d.created_at), updatedAt: String(d.updated_at), deletedAt: (d.deleted_at as string) ?? null,
    participants: parts.map((p) => {
      const mine = picks.filter((x) => x.participantId === Number(p.id));
      return { id: Number(p.id), name: String(p.name), position: Number(p.position), isOwner: Number(p.is_owner) === 1, spent: mine.reduce((a, x) => a + (x.cost ?? 0), 0), picks: mine };
    }),
    picks, totalPicks: total, onClock,
    tournaments: db.prepare(`SELECT id, name, status FROM tournament WHERE draft_id = ? AND deleted_at IS NULL ORDER BY created_at`).all(id) as { id: number; name: string; status: string }[],
  };
}

export interface DraftSummary {
  id: number;
  name: string;
  pool: Pool;
  poolLabel: string;
  status: string;
  seats: number;
  picks: number;
  total: number;
  art: PlayCard[];
  updatedAt: string;
  deletedAt: string | null;
  template: string | null;
}

export function listDrafts(opts: { deleted?: boolean; reveal?: boolean } = {}, db: DB = getDb()): DraftSummary[] {
  const rows = db
    .prepare(`SELECT d.*, (SELECT COUNT(*) FROM draft_participant p WHERE p.draft_id = d.id) AS seats, (SELECT COUNT(*) FROM draft_pick k WHERE k.draft_id = d.id) AS picks FROM draft d WHERE d.deleted_at IS ${opts.deleted ? "NOT NULL" : "NULL"} ORDER BY d.updated_at DESC`)
    .all() as Row[];
  return rows.map((d) => {
    const art = cardsFor((db.prepare(`SELECT entity, entity_id, custom_label FROM draft_pick WHERE draft_id = ? ORDER BY pick_no LIMIT 4`).all(d.id) as Row[]).map(parseRef), { reveal: opts.reveal }, db);
    return {
      id: Number(d.id), name: String(d.name), pool: d.pool as Pool, poolLabel: POOL_LABEL[d.pool as Pool] ?? String(d.pool), status: String(d.status), seats: Number(d.seats), picks: Number(d.picks),
      total: Number(d.seats) * Number(d.rounds), art, updatedAt: String(d.updated_at), deletedAt: (d.deleted_at as string) ?? null, template: parseRules(d.rules).template ?? null,
    };
  });
}

export function updateDraft(id: number, patch: Partial<Omit<DraftInput, "participants">>, db: DB = getDb()) {
  const d = getRow(db, id);
  const picks = pickRows(db, id);
  const seats = (db.prepare(`SELECT COUNT(*) n FROM draft_participant WHERE draft_id = ?`).get(id) as { n: number }).n;
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.name !== undefined) {
    const n = patch.name.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!n) throw new RepoError("invalid", "Give the draft a name.");
    sets.push("name = ?"), args.push(n);
  }
  if (patch.pool !== undefined && patch.pool !== d.pool) {
    if (picks.length) throw new RepoError("conflict", "The pool can't change once picks are made (undo them first).");
    if (!POOLS.includes(patch.pool)) throw new RepoError("invalid", "Unknown pool.");
    sets.push("pool = ?"), args.push(patch.pool);
  }
  const rules = patch.rules !== undefined ? cleanRules(patch.rules) : parseRules(d.rules);
  const rounds = patch.rounds !== undefined ? Math.round(patch.rounds) : Number(d.rounds);
  if (patch.rounds !== undefined) {
    if (!(rounds >= 1 && rounds <= 50)) throw new RepoError("invalid", "Rounds go from 1 to 50.");
    if (picks.length > rounds * seats) throw new RepoError("conflict", "More picks have been made than that many rounds allow.");
    sets.push("rounds = ?"), args.push(rounds);
  }
  if (rules.slots && rules.slots.length < rounds) throw new RepoError("invalid", `Name at least ${rounds} roster spots, or use fewer rounds.`);
  if (patch.rules !== undefined) sets.push("rules = ?"), args.push(JSON.stringify(rules));
  if (patch.orderMode !== undefined && patch.orderMode !== d.order_mode) {
    if (picks.length) throw new RepoError("conflict", "The draft order can't change once picks are made.");
    sets.push("order_mode = ?"), args.push(patch.orderMode);
  }
  if (patch.budget !== undefined) {
    const b = patch.budget == null ? null : Math.round(patch.budget);
    if (b != null && !(b >= 1 && b <= 100000)) throw new RepoError("invalid", "A budget is a whole number from 1 to 100,000.");
    sets.push("budget = ?"), args.push(b);
  }
  if (!sets.length) return getDraft(id, {}, db);
  db.transaction(() => {
    db.prepare(`UPDATE draft SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now(), id);
    // More rounds than picks made reopens a finished draft.
    const total = rounds * seats;
    if (d.status === "complete" && picks.length < total) db.prepare(`UPDATE draft SET status = 'drafting' WHERE id = ?`).run(id);
    audit(db, "draft_update", "draft", id, Object.keys(patch));
  })();
  return getDraft(id, {}, db);
}

/** Replace the seats (only before the first pick). The first seat is you. */
export function setParticipants(id: number, names: string[], db: DB = getDb()) {
  getRow(db, id);
  if (pickRows(db, id).length) throw new RepoError("conflict", "Seats can't change once picks are made — rename them instead.");
  const clean = names.map((n) => n.replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean);
  if (!clean.length) throw new RepoError("invalid", "A draft needs at least one seat.");
  if (clean.length > 16) throw new RepoError("invalid", "Up to 16 seats.");
  db.transaction(() => {
    db.prepare(`DELETE FROM draft_participant WHERE draft_id = ?`).run(id);
    const ins = db.prepare(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?,?,?,?)`);
    clean.forEach((n, k) => ins.run(id, n, k, k === 0 ? 1 : 0));
    touch(db, id);
  })();
  return getDraft(id, {}, db);
}

export function renameParticipant(participantId: number, name: string, db: DB = getDb()) {
  const p = db.prepare(`SELECT draft_id FROM draft_participant WHERE id = ?`).get(participantId) as { draft_id: number } | undefined;
  if (!p) throw new RepoError("not_found", "That seat no longer exists.");
  const n = name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!n) throw new RepoError("invalid", "Give the seat a name.");
  db.prepare(`UPDATE draft_participant SET name = ? WHERE id = ?`).run(n, participantId);
  touch(db, p.draft_id);
  return getDraft(p.draft_id, {}, db);
}

/** Shuffle the draft order (before the first pick). */
export function randomizeOrder(id: number, rnd: () => number = Math.random, db: DB = getDb()) {
  getRow(db, id);
  if (pickRows(db, id).length) throw new RepoError("conflict", "The order is locked once picks are made.");
  const parts = db.prepare(`SELECT id FROM draft_participant WHERE draft_id = ? ORDER BY position`).all(id) as { id: number }[];
  const order = shuffle(parts.map((p) => p.id), rnd);
  db.transaction(() => {
    order.forEach((pid, k) => db.prepare(`UPDATE draft_participant SET position = ? WHERE id = ?`).run(k, pid));
    touch(db, id);
  })();
  return getDraft(id, {}, db);
}

export interface PickInput {
  ref: EntityRef;
  slot?: string | null;
  cost?: number | null;
}

function checkPick(db: DB, d: Row, participantId: number, input: PickInput, opts: { reveal?: boolean }, ignorePickId?: number) {
  const ref = cleanRef(input.ref);
  const rules = parseRules(d.rules);
  assertEligible(d.pool as Pool, ref, rules, opts, db);
  const picks = pickRows(db, Number(d.id)).filter((p) => Number(p.id) !== ignorePickId);
  if (picks.some((p) => sameRef(parseRef(p), ref))) throw new RepoError("conflict", "Already picked in this draft.");
  const slot = input.slot?.trim() || null;
  if (rules.slots?.length) {
    if (!slot) throw new RepoError("invalid", "Choose which roster spot this pick fills.");
    if (!rules.slots.includes(slot)) throw new RepoError("invalid", "That isn't one of this draft's roster spots.");
    if (picks.some((p) => Number(p.participant_id) === participantId && p.slot === slot)) throw new RepoError("conflict", `That seat has already filled “${slot}”.`);
  }
  const cost = input.cost == null ? null : Math.round(input.cost);
  const budget = (d.budget as number) ?? null;
  if (budget != null) {
    if (cost == null || cost < 0) throw new RepoError("invalid", "This draft has a budget: give the pick a cost (0 or more).");
    const spent = picks.filter((p) => Number(p.participant_id) === participantId).reduce((a, p) => a + Number(p.cost ?? 0), 0);
    if (spent + cost > budget) throw new RepoError("conflict", `Over budget: ${spent} of ${budget} spent, this pick costs ${cost}.`);
  } else if (cost != null && cost < 0) throw new RepoError("invalid", "A cost can't be negative.");
  return { ref, slot, cost };
}

/** Pick for whoever is on the clock. */
export function makePick(id: number, input: PickInput, opts: { reveal?: boolean } = {}, db: DB = getDb()): DraftView {
  const d = getRow(db, id);
  const view = getDraft(id, opts, db);
  if (d.status === "complete") throw new RepoError("conflict", "This draft is finished — reopen it to pick again.");
  if (!view.onClock) throw new RepoError("conflict", "Every pick has been made.");
  const seat = view.onClock.participantId;
  const { ref, slot, cost } = checkPick(db, d, seat, input, opts);
  let completed = false;
  db.transaction(() => {
    db.prepare(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, custom_label, slot, cost, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, seat, view.onClock!.pickNo, ref.entity, ref.entityId ?? null, ref.customLabel ?? null, slot, cost, now());
    completed = view.onClock!.pickNo >= view.totalPicks;
    db.prepare(`UPDATE draft SET status = ?, updated_at = ? WHERE id = ?`).run(completed ? "complete" : "drafting", now(), id);
    if (completed) recordHistory({ kind: "draft_completed", subject: "draft", subjectId: id, after: { name: d.name, picks: view.totalPicks }, note: String(d.name) }, db);
  })();
  return getDraft(id, opts, db);
}

/** Take back the most recent pick. */
export function undoLastPick(id: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): DraftView {
  getRow(db, id);
  const last = db.prepare(`SELECT id FROM draft_pick WHERE draft_id = ? ORDER BY pick_no DESC LIMIT 1`).get(id) as { id: number } | undefined;
  if (!last) throw new RepoError("conflict", "No picks to undo.");
  db.transaction(() => {
    db.prepare(`DELETE FROM draft_pick WHERE id = ?`).run(last.id);
    const left = (db.prepare(`SELECT COUNT(*) n FROM draft_pick WHERE draft_id = ?`).get(id) as { n: number }).n;
    db.prepare(`UPDATE draft SET status = ?, updated_at = ? WHERE id = ?`).run(left ? "drafting" : "setup", now(), id);
    audit(db, "draft_undo_pick", "draft", id, null);
  })();
  return getDraft(id, opts, db);
}

/** Swap a pick for something else (same seat, same pick number). */
export function replacePick(pickId: number, input: PickInput, opts: { reveal?: boolean } = {}, db: DB = getDb()): DraftView {
  const p = db.prepare(`SELECT * FROM draft_pick WHERE id = ?`).get(pickId) as Row | undefined;
  if (!p) throw new RepoError("not_found", "That pick no longer exists.");
  const d = getRow(db, Number(p.draft_id));
  const { ref, slot, cost } = checkPick(db, d, Number(p.participant_id), { slot: p.slot as string | null, cost: p.cost as number | null, ...input }, opts, pickId);
  db.prepare(`UPDATE draft_pick SET entity = ?, entity_id = ?, custom_label = ?, slot = ?, cost = ? WHERE id = ?`).run(ref.entity, ref.entityId ?? null, ref.customLabel ?? null, slot, cost, pickId);
  touch(db, Number(d.id));
  return getDraft(Number(d.id), opts, db);
}

/** End the draft early (or reopen a finished one). */
export function setDraftFinished(id: number, finished: boolean, db: DB = getDb()): DraftView {
  const d = getRow(db, id);
  const picks = pickRows(db, id).length;
  if (finished) {
    if (!picks) throw new RepoError("conflict", "Make at least one pick first.");
    if (d.status !== "complete") {
      db.transaction(() => {
        db.prepare(`UPDATE draft SET status = 'complete', updated_at = ? WHERE id = ?`).run(now(), id);
        recordHistory({ kind: "draft_completed", subject: "draft", subjectId: id, after: { name: d.name, picks }, note: String(d.name) }, db);
      })();
    }
  } else if (d.status === "complete") {
    db.prepare(`UPDATE draft SET status = ?, updated_at = ? WHERE id = ?`).run(picks ? "drafting" : "setup", now(), id);
  }
  return getDraft(id, {}, db);
}

/** Copy a draft's setup (name, pool, rules, seats) — and its picks too if asked. Keeps a link to the original. */
export function duplicateDraft(id: number, opts: { withPicks?: boolean; name?: string } = {}, db: DB = getDb()): number {
  const d = getRow(db, id, true);
  return db.transaction(() => {
    const t = now();
    const name = (opts.name?.trim() || `${d.name} (copy)`).slice(0, 120);
    const picks = opts.withPicks ? pickRows(db, id) : [];
    const { id: nid } = db
      .prepare(`INSERT INTO draft (uid, name, pool, rules, rounds, order_mode, budget, status, copied_from, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .get(newUid(), name, d.pool, d.rules, d.rounds, d.order_mode, d.budget, picks.length ? (d.status === "complete" ? "complete" : "drafting") : "setup", id, t, t) as { id: number };
    const map = new Map<number, number>();
    for (const p of db.prepare(`SELECT * FROM draft_participant WHERE draft_id = ? ORDER BY position`).all(id) as Row[]) {
      const r = db.prepare(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?,?,?,?) RETURNING id`).get(nid, p.name, p.position, p.is_owner) as { id: number };
      map.set(Number(p.id), r.id);
    }
    for (const k of picks)
      db.prepare(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, custom_label, slot, cost, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(nid, map.get(Number(k.participant_id)), k.pick_no, k.entity, k.entity_id, k.custom_label, k.slot, k.cost, t);
    audit(db, "draft_duplicate", "draft", nid, { from: id, withPicks: !!opts.withPicks });
    return nid;
  })();
}

/** Soft delete: moves to Recently deleted; nothing is removed. */
export function deleteDraft(id: number, db: DB = getDb()) {
  getRow(db, id);
  db.prepare(`UPDATE draft SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now(), now(), id);
  audit(db, "draft_delete", "draft", id, null);
  return { ok: true };
}
export function restoreDraft(id: number, db: DB = getDb()) {
  const d = getRow(db, id, true);
  if (!d.deleted_at) return { ok: true };
  db.prepare(`UPDATE draft SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now(), id);
  audit(db, "draft_restore", "draft", id, null);
  return { ok: true };
}

/** Things this draft can still pick (visible, in the pool, matching its restrictions, not yet taken). */
export function draftCandidates(id: number, q = "", opts: { reveal?: boolean } = {}, db: DB = getDb()): Candidate[] {
  const d = getRow(db, id);
  const taken = pickRows(db, id).map(parseRef);
  return searchCandidates(d.pool as Pool, q, parseRules(d.rules), { reveal: opts.reveal, exclude: taken }, db);
}
