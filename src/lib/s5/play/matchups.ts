import crypto from "node:crypto";
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { newUid, now } from "../../repo/eco/util";
import { characterVisibility, revealPositions, shieldOn } from "../../s4/depth/reveal";

/**
 * Character matchups (Sprint 05): your own "who would win" write-ups. Nothing here is presented as
 * fact. Every factor carries a basis — documented (you can point at the source), your rating,
 * assumption or speculation — and the conclusion is yours, written by you.
 *
 * Spoilers: a side whose character the Spoiler Shield withholds is shown as "Hidden character";
 * a version/form or factor tied to a story position (title + episode/chapter) you haven't reached
 * is left out entirely (only a count of withheld factors is sent). Editing keeps withheld factors
 * and versions exactly as stored: the browser never sees them, so it can't drop or change them.
 */

export const FACTOR_KEYS = ["version", "abilities", "strengths", "weaknesses", "intelligence", "speed", "durability", "experience", "equipment", "conditions", "custom"] as const;
export type FactorKey = (typeof FACTOR_KEYS)[number];
export const FACTOR_LABEL: Record<FactorKey, string> = {
  version: "Version / form", abilities: "Abilities", strengths: "Strengths", weaknesses: "Weaknesses", intelligence: "Intelligence", speed: "Speed",
  durability: "Durability", experience: "Combat experience", equipment: "Equipment", conditions: "Conditions", custom: "Custom",
};
export const BASES = ["documented", "rating", "assumption", "speculation"] as const;
export type Basis = (typeof BASES)[number];
export const BASIS_LABEL: Record<Basis, string> = { documented: "Documented", rating: "Your rating", assumption: "Assumption", speculation: "Speculation" };

export interface Position {
  mediaId: number;
  episodeId?: number | null;
  unitId?: number | null;
}
export interface Factor {
  id: string;
  key: FactorKey;
  label: string;
  a: string;
  b: string;
  edge: "a" | "b" | "even" | null;
  basis: Basis;
  source?: string;
  position?: Position | null;
}
interface Stored {
  v: 1;
  factors: Factor[];
  aPos?: Position | null;
  bPos?: Position | null;
}

function parseStored(s: unknown): Stored {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    if (Array.isArray(v)) return { v: 1, factors: v as Factor[] };
    if (v && typeof v === "object") return { v: 1, factors: Array.isArray(v.factors) ? v.factors : [], aPos: v.aPos ?? null, bPos: v.bPos ?? null };
  } catch {
    /* fall through */
  }
  return { v: 1, factors: [] };
}

type Row = Record<string, unknown>;

export interface SideView {
  characterId: number | null;
  name: string;
  imageUrl: string | null;
  href: string | null;
  withheld: boolean;
  version: string;
  versionPosition: Position | null;
  /** The version/form is tied to a point in the story you haven't reached. */
  versionHidden: boolean;
}
export interface MatchupView {
  id: number;
  uid: string;
  title: string;
  a: SideView;
  b: SideView;
  conditions: string;
  factors: Factor[];
  withheldFactors: number;
  conclusion: string;
  winner: "a" | "b" | "draw" | "undecided" | null;
  tally: { a: number; b: number; even: number };
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

function positionOk(db: DB, positions: (Position | null | undefined)[], shield: boolean): boolean[] {
  const idx = positions.map((p, k) => (p?.mediaId ? k : -1)).filter((k) => k >= 0);
  const rev = revealPositions(idx.map((k) => ({ mediaId: positions[k]!.mediaId, episodeId: positions[k]!.episodeId ?? null, unitId: positions[k]!.unitId ?? null })), db, shield);
  const out = positions.map(() => true);
  idx.forEach((k, i) => (out[k] = rev[i]));
  return out;
}

function toView(r: Row, db: DB, reveal: boolean): MatchupView {
  const shield = reveal ? false : shieldOn(db);
  const st = parseStored(r.factors);
  const ids = [r.a_character_id, r.b_character_id].filter((x) => x != null).map(Number);
  const vis = characterVisibility(ids, db, shield);
  const chars = new Map((db.prepare(`SELECT id, name, image_url FROM character WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as Row[]).map((c) => [Number(c.id), c]));
  const [aPosOk, bPosOk, ...fOk] = positionOk(db, [st.aPos, st.bPos, ...st.factors.map((f) => f.position)], shield);
  const side = (cid: unknown, version: unknown, pos: Position | null | undefined, posOk: boolean): SideView => {
    const hiddenVersion = !!pos?.mediaId && !posOk;
    const base = { version: hiddenVersion ? "" : String(version ?? ""), versionPosition: hiddenVersion ? null : (pos ?? null), versionHidden: hiddenVersion };
    if (cid == null) return { characterId: null, name: "Open slot", imageUrl: null, href: null, withheld: false, ...base };
    const c = chars.get(Number(cid));
    if (!c) return { characterId: null, name: "Removed character", imageUrl: null, href: null, withheld: false, ...base };
    if (vis.get(Number(cid))?.visible === false) return { characterId: null, name: "Hidden character", imageUrl: null, href: null, withheld: true, ...base, version: "", versionPosition: null, versionHidden: !!String(version ?? "") };
    return { characterId: Number(cid), name: String(c.name), imageUrl: (c.image_url as string) ?? null, href: `/characters/${cid}`, withheld: false, ...base };
  };
  const a = side(r.a_character_id, r.a_version, st.aPos, aPosOk);
  const b = side(r.b_character_id, r.b_version, st.bPos, bPosOk);
  // A factor describing a withheld character's abilities could itself be a spoiler: withhold factors when a side is withheld.
  const anyWithheld = a.withheld || b.withheld;
  const factors = st.factors.filter((_, k) => fOk[k] && !anyWithheld);
  const tally = { a: 0, b: 0, even: 0 };
  for (const f of factors) if (f.edge === "a") tally.a++; else if (f.edge === "b") tally.b++; else if (f.edge === "even") tally.even++;
  return {
    // The title and conditions are free text that may name the withheld character: withheld too.
    id: Number(r.id), uid: String(r.uid), title: anyWithheld ? "Hidden matchup" : String(r.title), a, b, conditions: anyWithheld ? "" : String(r.conditions ?? ""), factors, withheldFactors: st.factors.length - factors.length,
    conclusion: anyWithheld ? "" : String(r.conclusion ?? ""), winner: anyWithheld ? null : ((r.winner as MatchupView["winner"]) ?? null), tally,
    createdAt: String(r.created_at), updatedAt: String(r.updated_at), deletedAt: (r.deleted_at as string) ?? null,
  };
}

const getRow = (db: DB, id: number, includeDeleted = false) => {
  const r = db.prepare(`SELECT * FROM matchup WHERE id = ?`).get(id) as Row | undefined;
  if (!r || (!includeDeleted && r.deleted_at)) throw new RepoError("not_found", "That matchup doesn't exist (or it's in Recently deleted).");
  return r;
};

export function getMatchup(id: number, opts: { reveal?: boolean } = {}, db: DB = getDb()): MatchupView {
  return toView(getRow(db, id, true), db, !!opts.reveal);
}
export function listMatchups(opts: { deleted?: boolean; reveal?: boolean } = {}, db: DB = getDb()): MatchupView[] {
  return (db.prepare(`SELECT * FROM matchup WHERE deleted_at IS ${opts.deleted ? "NOT NULL" : "NULL"} ORDER BY updated_at DESC`).all() as Row[]).map((r) => toView(r, db, !!opts.reveal));
}

export interface FactorInput {
  id?: string;
  key: FactorKey;
  label?: string;
  a?: string;
  b?: string;
  edge?: "a" | "b" | "even" | null;
  basis: Basis;
  source?: string;
  position?: Position | null;
}
export interface MatchupInput {
  title?: string;
  aCharacterId?: number | null;
  bCharacterId?: number | null;
  /** Omit to keep as stored (e.g. a version you can't see yet). */
  aVersion?: string;
  bVersion?: string;
  aPosition?: Position | null;
  bPosition?: Position | null;
  conditions?: string;
  factors?: FactorInput[];
  conclusion?: string;
  winner?: "a" | "b" | "draw" | "undecided" | null;
}

function checkPosition(db: DB, p: Position | null | undefined): Position | null {
  if (!p) return null;
  if (!db.prepare(`SELECT 1 FROM media WHERE id = ?`).get(p.mediaId)) throw new RepoError("invalid", "The story position's title doesn't exist.");
  if (p.episodeId && !db.prepare(`SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`).get(p.episodeId, p.mediaId)) throw new RepoError("invalid", "That episode isn't part of the title.");
  if (p.unitId && !db.prepare(`SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`).get(p.unitId, p.mediaId)) throw new RepoError("invalid", "That chapter isn't part of the title.");
  return { mediaId: p.mediaId, episodeId: p.episodeId ?? null, unitId: p.unitId ?? null };
}

function cleanFactor(db: DB, f: FactorInput): Factor {
  if (!(FACTOR_KEYS as readonly string[]).includes(f.key)) throw new RepoError("invalid", "Unknown factor.");
  if (!(BASES as readonly string[]).includes(f.basis)) throw new RepoError("invalid", "Every factor needs a basis: documented, your rating, assumption or speculation.");
  const t = (s: string | undefined, n: number) => (s ?? "").trim().slice(0, n);
  return {
    id: f.id && /^[a-f0-9-]{8,40}$/.test(f.id) ? f.id : crypto.randomUUID(),
    key: f.key, label: t(f.label, 80) || FACTOR_LABEL[f.key], a: t(f.a, 1000), b: t(f.b, 1000), edge: f.edge ?? null, basis: f.basis,
    ...(f.source?.trim() ? { source: t(f.source, 500) } : {}),
    position: checkPosition(db, f.position),
  };
}

function checkCharacter(db: DB, id: number | null | undefined, reveal: boolean) {
  if (id == null) return null;
  if (!db.prepare(`SELECT 1 FROM character WHERE id = ?`).get(id)) throw new RepoError("not_found", "That character isn't in your library (or it's hidden by the Spoiler Shield).");
  if (characterVisibility([id], db, reveal ? false : shieldOn(db)).get(id)?.visible === false) throw new RepoError("not_found", "That character isn't in your library (or it's hidden by the Spoiler Shield).");
  return id;
}

export function createMatchup(i: MatchupInput, opts: { reveal?: boolean } = {}, db: DB = getDb()): number {
  const a = checkCharacter(db, i.aCharacterId, !!opts.reveal);
  const b = checkCharacter(db, i.bCharacterId, !!opts.reveal);
  if (a != null && a === b && (i.aVersion ?? "") === (i.bVersion ?? "")) throw new RepoError("invalid", "Pick two different characters (or two versions of one).");
  const names = db.prepare(`SELECT id, name FROM character WHERE id IN (?, ?)`).all(a ?? 0, b ?? 0) as { id: number; name: string }[];
  const nm = (x: number | null) => names.find((n) => n.id === x)?.name ?? "?";
  const title = (i.title?.replace(/\s+/g, " ").trim() || (a || b ? `${nm(a)} vs ${nm(b)}` : "")).slice(0, 160);
  if (!title) throw new RepoError("invalid", "Give the matchup a title.");
  const stored: Stored = { v: 1, factors: (i.factors ?? []).slice(0, 60).map((f) => cleanFactor(db, f)), aPos: checkPosition(db, i.aPosition), bPos: checkPosition(db, i.bPosition) };
  const t = now();
  const { id } = db
    .prepare(`INSERT INTO matchup (uid, title, a_character_id, b_character_id, a_version, b_version, conditions, factors, conclusion, winner, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .get(newUid(), title, a, b, (i.aVersion ?? "").trim().slice(0, 120), (i.bVersion ?? "").trim().slice(0, 120), (i.conditions ?? "").trim().slice(0, 4000), JSON.stringify(stored), (i.conclusion ?? "").trim().slice(0, 8000), i.winner ?? "undecided", t, t) as { id: number };
  audit(db, "matchup_create", "matchup", id, null);
  return id;
}

/**
 * Update. Factors/versions you can't currently see (spoilers) are kept exactly as stored: the
 * incoming list replaces only the factors that were visible to you.
 */
export function updateMatchup(id: number, i: MatchupInput, opts: { reveal?: boolean } = {}, db: DB = getDb()): MatchupView {
  const r = getRow(db, id);
  const view = toView(r, db, !!opts.reveal);
  if (view.a.withheld || view.b.withheld) throw new RepoError("conflict", "Part of this matchup is hidden by the Spoiler Shield — open it with spoilers shown to edit.");
  const st = parseStored(r.factors);
  const visibleIds = new Set(view.factors.map((f) => f.id));
  const sets: string[] = [];
  const args: unknown[] = [];
  const put = (col: string, v: unknown) => (sets.push(`${col} = ?`), args.push(v));
  if (i.title !== undefined) {
    const t = i.title.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!t) throw new RepoError("invalid", "Give the matchup a title.");
    put("title", t);
  }
  if (i.aCharacterId !== undefined) put("a_character_id", checkCharacter(db, i.aCharacterId, !!opts.reveal));
  if (i.bCharacterId !== undefined) put("b_character_id", checkCharacter(db, i.bCharacterId, !!opts.reveal));
  if (i.aVersion !== undefined && !view.a.versionHidden) put("a_version", i.aVersion.trim().slice(0, 120));
  if (i.bVersion !== undefined && !view.b.versionHidden) put("b_version", i.bVersion.trim().slice(0, 120));
  if (i.conditions !== undefined) put("conditions", i.conditions.trim().slice(0, 4000));
  if (i.conclusion !== undefined) put("conclusion", i.conclusion.trim().slice(0, 8000));
  if (i.winner !== undefined) put("winner", i.winner ?? "undecided");
  const next: Stored = { ...st };
  let storedChanged = false;
  if (i.factors !== undefined) {
    const kept = st.factors.filter((f) => !visibleIds.has(f.id)); // withheld: untouched
    next.factors = [...i.factors.slice(0, 60).map((f) => cleanFactor(db, f)), ...kept];
    storedChanged = true;
  }
  if (i.aPosition !== undefined && !view.a.versionHidden) (next.aPos = checkPosition(db, i.aPosition)), (storedChanged = true);
  if (i.bPosition !== undefined && !view.b.versionHidden) (next.bPos = checkPosition(db, i.bPosition)), (storedChanged = true);
  if (storedChanged) put("factors", JSON.stringify(next));
  if (sets.length) db.prepare(`UPDATE matchup SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, now(), id);
  return getMatchup(id, opts, db);
}

export function deleteMatchup(id: number, db: DB = getDb()) {
  getRow(db, id);
  db.prepare(`UPDATE matchup SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now(), now(), id);
  audit(db, "matchup_delete", "matchup", id, null);
  return { ok: true };
}
export function restoreMatchup(id: number, db: DB = getDb()) {
  getRow(db, id, true);
  db.prepare(`UPDATE matchup SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now(), id);
  return { ok: true };
}

/** Episodes and chapters of a title, as numbers only (never episode titles), for tying a factor to a story point. */
export function positionOptions(mediaId: number, db: DB = getDb()) {
  const m = db.prepare(`SELECT id, title FROM media WHERE id = ?`).get(mediaId) as { id: number; title: string } | undefined;
  if (!m) throw new RepoError("not_found", "That title doesn't exist.");
  const episodes = db.prepare(`SELECT e.id, s.label AS seg, e.number FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY s.position, s.id, e.number LIMIT 3000`).all(mediaId) as { id: number; seg: string; number: number }[];
  const units = db.prepare(`SELECT id, kind, number FROM reading_unit WHERE media_id = ? ORDER BY sort_key, id LIMIT 3000`).all(mediaId) as { id: number; kind: string; number: string }[];
  return {
    mediaId: m.id, title: m.title,
    episodes: episodes.map((e) => ({ id: e.id, label: `${e.seg} · E${e.number}` })),
    units: units.map((u) => ({ id: u.id, label: `${u.kind} ${u.number}` })),
  };
}
