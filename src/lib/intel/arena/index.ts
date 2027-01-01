import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import { TIER_KEYS, type Tier } from "../../domain/rankings";
import { audit } from "../../repo/audit";
import { createBoard, deleteBoard, getBoard, setBoardTiers, setBoardTop } from "../../repo/boards";
import { createSubjectBoard, getSubjectBoard, setSubjectEntries, SUBJECTS, type Subject } from "../../repo/eco/subjectBoards";
import type { ArenaStanding } from "../contracts";
import { ARENA_SUBJECTS, candidates, scopesFor, type ArenaSubject, type Entity } from "./entities";
import { fit, pickPair, tierFor, toRating, toUncertainty, type Match, type Result } from "./math";

/**
 * The Ranking Arena: head-to-head choices → a Bradley–Terry rating per item (see math.ts).
 *
 * Kept apart from everything you set by hand: arena_match is the only table it writes, except
 * when you explicitly apply a result to a board (preview → confirm, undoable). Star ratings are
 * never read as input nor written as output.
 *
 * Ratings use every (non-undone) match of a subject, whatever filter it was made under — a
 * choice between two films counts in "Movies only" and in "Everything" — and a leaderboard is
 * that fit restricted to the scope's items.
 */

/** Movement is measured against the standings before your last N comparisons. */
export const MOVEMENT_WINDOW = 10;

export function assertSubject(s: string): ArenaSubject {
  if (!(ARENA_SUBJECTS as readonly string[]).includes(s)) throw new RepoError("invalid", "Unknown arena subject.");
  return s as ArenaSubject;
}

interface MatchRow extends Match {
  id: number;
  uid: string;
  scope: string;
  createdAt: string;
  undoneAt: string | null;
}
/** Award votes (scope 'award:<category>') are kept out of your Arena rankings: see src/lib/s4/depth/awards.ts. */
function loadMatches(db: DB, subject: ArenaSubject, includeUndone = false): MatchRow[] {
  return (db.prepare(`SELECT id, uid, scope, left_id, right_id, result, created_at, undone_at FROM arena_match WHERE subject = ? AND scope NOT LIKE 'award:%'${includeUndone ? "" : " AND undone_at IS NULL"} ORDER BY id`).all(subject) as Record<string, unknown>[]).map((r) => ({
    id: Number(r.id), uid: String(r.uid), scope: String(r.scope), left: Number(r.left_id), right: Number(r.right_id), result: r.result as Result, createdAt: String(r.created_at), undoneAt: (r.undone_at as string) ?? null,
  }));
}

function standingsFrom(pool: Entity[], matches: Match[]) {
  const ids = pool.map((e) => e.id);
  const f = fit(ids, matches);
  const inPool = new Set(ids);
  const ranked = pool
    .filter((e) => (f.games.get(e.id) ?? 0) > 0)
    .map((e) => ({ e, theta: f.theta.get(e.id)!, sd: f.sd.get(e.id)!, games: f.games.get(e.id) ?? 0 }))
    .sort((a, b) => b.theta - a.theta || a.sd - b.sd || a.e.label.localeCompare(b.e.label));
  return { f, inPool, ranked };
}

export interface ArenaStandingX extends ArenaStanding {
  sub: string | null;
  tier: string;
  wins: number;
  losses: number;
  ties: number;
}

export function leaderboard(subject: string, scope: string, db: DB = getDb()): ArenaStandingX[] {
  const subj = assertSubject(subject);
  const pool = candidates(db, subj, scope || "all");
  const matches = loadMatches(db, subj);
  const { ranked } = standingsFrom(pool, matches);
  const played = matches.filter((m) => m.result !== "skip");
  const before = played.length > MOVEMENT_WINDOW ? standingsFrom(pool, played.slice(0, -MOVEMENT_WINDOW)).ranked : [];
  const prevRank = new Map(before.map((r, i) => [r.e.id, i + 1]));
  const wlt = new Map<number, { w: number; l: number; t: number }>();
  const bump = (id: number, k: "w" | "l" | "t") => {
    const x = wlt.get(id) ?? { w: 0, l: 0, t: 0 };
    x[k]++;
    wlt.set(id, x);
  };
  for (const m of played) {
    if (m.result === "tie") (bump(m.left, "t"), bump(m.right, "t"));
    else (bump(m.result === "left" ? m.left : m.right, "w"), bump(m.result === "left" ? m.right : m.left, "l"));
  }
  return ranked.map((r, i) => {
    const prev = prevRank.get(r.e.id);
    const x = wlt.get(r.e.id) ?? { w: 0, l: 0, t: 0 };
    return {
      entityId: r.e.id, label: r.e.label, sub: r.e.sub, imageUrl: r.e.imageUrl, href: r.e.href ?? undefined,
      rating: toRating(r.theta), uncertainty: toUncertainty(r.sd), matches: r.games, rank: i + 1,
      ...(prev != null ? { movement: prev - (i + 1) } : {}),
      tier: tierFor(i + 1, ranked.length), wins: x.w, losses: x.l, ties: x.t,
    };
  });
}

export interface ArenaView {
  subject: ArenaSubject;
  scope: string;
  pool: number;
  pair: [Entity, Entity] | null;
  /** Each side's current rating and the chance the left one wins, from the model. */
  odds: { left: number; right: number; pLeft: number } | null;
  standings: ArenaStandingX[];
  unranked: number;
  total: number;
  lastMatch: { id: number; left: string; right: string; result: Result } | null;
}

export function nextPair(subject: ArenaSubject, scope: string, db: DB = getDb(), exclude?: [number, number]) {
  const pool = candidates(db, subject, scope);
  const matches = loadMatches(db, subject);
  const { f } = standingsFrom(pool, matches);
  const ex = exclude ? new Set([exclude[0] < exclude[1] ? `${exclude[0]}-${exclude[1]}` : `${exclude[1]}-${exclude[0]}`]) : undefined;
  const p = pickPair(pool.map((e) => e.id), f, matches, { exclude: ex });
  if (!p) return { pool, pair: null, odds: null };
  const byId = new Map(pool.map((e) => [e.id, e]));
  const [a, b] = p;
  const ta = f.theta.get(a) ?? 0;
  const tb = f.theta.get(b) ?? 0;
  return { pool, pair: [byId.get(a)!, byId.get(b)!] as [Entity, Entity], odds: { left: toRating(ta), right: toRating(tb), pLeft: Math.round(100 / (1 + Math.exp(tb - ta))) / 100 } };
}

export function arenaView(subject: string, scope: string, db: DB = getDb()): ArenaView {
  const subj = assertSubject(subject);
  const sc = scope || "all";
  const { pool, pair, odds } = nextPair(subj, sc, db);
  const standings = leaderboard(subj, sc, db);
  const last = loadMatches(db, subj).at(-1);
  const label = (id: number) => pool.find((e) => e.id === id)?.label ?? "(no longer available)";
  return {
    subject: subj, scope: sc, pool: pool.length, pair, odds, standings, unranked: pool.length - standings.length,
    total: loadMatches(db, subj).filter((m) => m.result !== "skip").length,
    lastMatch: last ? { id: last.id, left: label(last.left), right: label(last.right), result: last.result } : null,
  };
}

/** Record a choice. Both sides must be offerable in that scope (exists, experienced, spoiler-safe). */
export function recordMatch(input: { subject: string; scope: string; left: number; right: number; result: Result }, db: DB = getDb()) {
  const subj = assertSubject(input.subject);
  if (input.left === input.right) throw new RepoError("invalid", "Pick two different things.");
  if (!["left", "right", "tie", "skip"].includes(input.result)) throw new RepoError("invalid", "Unknown result.");
  const pool = new Set(candidates(db, subj, input.scope || "all").map((e) => e.id));
  if (!pool.has(input.left) || !pool.has(input.right)) throw new RepoError("invalid", "One of those can't be compared here any more.");
  const uid = crypto.randomUUID();
  const { id } = db.prepare(`INSERT INTO arena_match (uid, subject, scope, left_id, right_id, result, created_at) VALUES (?,?,?,?,?,?,?) RETURNING id`).get(uid, subj, input.scope || "all", input.left, input.right, input.result, nowIso()) as { id: number };
  return { id, uid };
}

/** Undo a match (the latest of the subject when no id is given). Kept in history as undone. */
export function undoMatch(input: { subject: string; id?: number }, db: DB = getDb()) {
  const subj = assertSubject(input.subject);
  const row = (input.id
    ? db.prepare(`SELECT id FROM arena_match WHERE id = ? AND subject = ? AND undone_at IS NULL`).get(input.id, subj)
    : db.prepare(`SELECT id FROM arena_match WHERE subject = ? AND scope NOT LIKE 'award:%' AND undone_at IS NULL ORDER BY id DESC LIMIT 1`).get(subj)) as { id: number } | undefined;
  if (!row) throw new RepoError("not_found", "Nothing to undo.");
  db.prepare(`UPDATE arena_match SET undone_at = ? WHERE id = ?`).run(nowIso(), row.id);
  return { id: row.id };
}
/** Bring back an undone match (the Undo of an undo). */
export function redoMatch(id: number, db: DB = getDb()) {
  const r = db.prepare(`UPDATE arena_match SET undone_at = NULL WHERE id = ? AND undone_at IS NOT NULL`).run(id);
  if (!r.changes) throw new RepoError("not_found", "Nothing to restore.");
  return { id };
}

export function arenaHistory(subject: string, scope: string | null, db: DB = getDb(), limit = 50) {
  const subj = assertSubject(subject);
  const all = loadMatches(db, subj, true).filter((m) => !scope || scope === "all" || m.scope === scope).slice(-limit).reverse();
  const ents = new Map(candidates(db, subj, "all").map((e) => [e.id, e]));
  return all.map((m) => ({
    id: m.id, scope: m.scope, result: m.result, at: m.createdAt, undone: m.undoneAt != null,
    left: ents.get(m.left)?.label ?? "(not available)", right: ents.get(m.right)?.label ?? "(not available)",
  }));
}

// ---- applying to a board: preview → confirm → undo ------------------------------------------

export interface ApplyInput {
  subject: string;
  scope: string;
  mode: "tiers" | "top";
  /** An existing board, or null to create a new one named `name`. */
  boardId: number | null;
  name?: string;
  /** Only items with at least this many comparisons (default 1). */
  minMatches?: number;
}
export interface ApplyPreview {
  board: { id: number | null; name: string; mode: "tiers" | "top"; subject: string };
  current: { id: number; label: string; tier: string | null; position: number }[];
  proposed: { id: number; label: string; tier: string | null; position: number; rating: number; uncertainty: number }[];
  changes: { added: number; removed: number; moved: number };
  /** Pass back to confirm; it changes if the arena or the board changed since the preview. */
  fingerprint: string;
  note: string;
}

function boardContents(db: DB, subject: ArenaSubject, boardId: number, mode: "tiers" | "top") {
  if (subject === "media") {
    const b = getBoard(boardId, db);
    if (mode === "top") return { name: b.board.name, items: b.top.map((t, i) => ({ id: t.id, label: t.title, tier: null as string | null, position: i + 1 })) };
    const out: { id: number; label: string; tier: string | null; position: number }[] = [];
    for (const k of TIER_KEYS) for (const t of b.tiers[k]) out.push({ id: t.id, label: t.title, tier: k, position: out.length + 1 });
    return { name: b.board.name, items: out };
  }
  const b = getSubjectBoard(boardId, db);
  if (b.subject !== subject) throw new RepoError("invalid", "That board ranks something else.");
  return { name: b.name, items: b.entries.map((e, i) => ({ id: e.entityId, label: e.label, tier: mode === "tiers" ? e.tier : null, position: i + 1 })) };
}

export function applyPreview(input: ApplyInput, db: DB = getDb()): ApplyPreview {
  const subj = assertSubject(input.subject);
  if (subj !== "media" && !(SUBJECTS as readonly string[]).includes(subj)) throw new RepoError("invalid", "That can't go on a board.");
  const min = Math.max(1, input.minMatches ?? 1);
  const standings = leaderboard(subj, input.scope || "all", db).filter((s) => s.matches >= min);
  const proposed = standings.map((s, i) => ({ id: s.entityId, label: s.label, tier: input.mode === "tiers" ? tierFor(i + 1, standings.length) : null, position: i + 1, rating: s.rating, uncertainty: s.uncertainty }));
  let current: ApplyPreview["current"] = [];
  let name = (input.name ?? "").trim() || "Arena ranking";
  if (input.boardId != null) {
    const c = boardContents(db, subj, input.boardId, input.mode);
    current = c.items;
    name = c.name;
  }
  const cur = new Map(current.map((c) => [c.id, c]));
  const prop = new Set(proposed.map((p) => p.id));
  const changes = {
    added: proposed.filter((p) => !cur.has(p.id)).length,
    removed: current.filter((c) => !prop.has(c.id)).length,
    moved: proposed.filter((p) => cur.has(p.id) && (cur.get(p.id)!.position !== p.position || cur.get(p.id)!.tier !== p.tier)).length,
  };
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify({ b: input.boardId, m: input.mode, current, proposed: proposed.map((p) => [p.id, p.tier]) })).digest("hex").slice(0, 16);
  return {
    board: { id: input.boardId, name, mode: input.mode, subject: subj }, current, proposed, changes, fingerprint,
    note: "Only this board changes. Your star ratings, your other rankings and your arena history stay as they are, and you can undo it.",
  };
}

export interface ApplyUndo {
  subject: ArenaSubject;
  boardId: number;
  mode: "tiers" | "top";
  created: boolean;
  previous: { id: number; tier: string | null }[];
}

export function applyConfirm(input: ApplyInput & { fingerprint: string }, db: DB = getDb()): { boardId: number; undo: ApplyUndo } {
  const preview = applyPreview(input, db);
  if (preview.fingerprint !== input.fingerprint) throw new RepoError("conflict", "The arena or the board changed since the preview. Preview again.");
  const subj = preview.board.subject as ArenaSubject;
  let boardId = input.boardId;
  let created = false;
  const run = db.transaction(() => {
    if (boardId == null) {
      boardId = subj === "media" ? createBoard({ name: preview.board.name, source: "any", mode: input.mode }, db) : createSubjectBoard(preview.board.name, subj as Subject, input.mode, db);
      created = true;
    }
    writeBoard(db, subj, boardId, input.mode, preview.proposed.map((p) => ({ id: p.id, tier: p.tier })));
    audit(db, "arena_apply", "ranking_board", boardId, { subject: subj, mode: input.mode, items: preview.proposed.length });
  });
  run();
  return { boardId: boardId!, undo: { subject: subj, boardId: boardId!, mode: input.mode, created, previous: preview.current.map((c) => ({ id: c.id, tier: c.tier })) } };
}

function writeBoard(db: DB, subj: ArenaSubject, boardId: number, mode: "tiers" | "top", items: { id: number; tier: string | null }[]) {
  if (subj === "media") {
    if (mode === "top") setBoardTop(boardId, items.map((p) => p.id), db);
    else {
      const tiers: Partial<Record<Tier, number[]>> = {};
      for (const p of items) if (p.tier) (tiers[p.tier as Tier] ??= []).push(p.id);
      setBoardTiers(boardId, tiers, db);
    }
  } else setSubjectEntries(boardId, items.map((p) => ({ entityId: p.id, tier: mode === "tiers" ? p.tier : null })), db);
}

/** Put the board back exactly as it was before the apply (or remove it if the apply created it). */
export function applyUndo(u: ApplyUndo, db: DB = getDb()) {
  assertSubject(u.subject);
  if (u.created) {
    deleteBoard(u.boardId, db);
    return { removed: u.boardId };
  }
  db.transaction(() => writeBoard(db, u.subject, u.boardId, u.mode, u.previous))();
  return { restored: u.boardId };
}

/** Boards the arena result can go to. */
export function boardsFor(subject: ArenaSubject, db: DB = getDb()) {
  return db.prepare(`SELECT id, name, mode FROM ranking_board WHERE subject = ? ORDER BY updated_at DESC`).all(subject) as { id: number; name: string; mode: "tiers" | "top" }[];
}

/** Everything the Arena page needs on first render. */
export function arenaPage(subject: string, scope: string, db: DB = getDb()) {
  const subj = assertSubject(subject);
  let sc = scope || "all";
  let view: ArenaView;
  try {
    view = arenaView(subj, sc, db);
  } catch {
    sc = "all";
    view = arenaView(subj, sc, db);
  }
  return { view, scopes: scopesFor(db, subj), boards: boardsFor(subj, db), history: arenaHistory(subj, null, db, 20) };
}
