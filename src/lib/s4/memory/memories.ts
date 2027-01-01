import { getDb, nowIso, type DB } from "../../db";
import { nextStamp } from "../stamp";
import { memoryShareChanged } from "../bridge/outbox";
import { RepoError } from "../../errors";
import { newUid } from "../../repo/eco/util";
import { deleteUndoable, type Undoable } from "../../repo/eco/exactDelete";
import type { SubjectCard } from "../contracts";
import { resolveSubjects, subjectExists, type LinkSubject } from "./subjects";
import { indexSubject, removeFromIndex } from "../search";

/**
 * Memory Vault: memories YOU write. Dates are exactly as precise as you say — a day, a month, a year,
 * a range, "approximately", or no date at all — and are never filled in or guessed. Anything the app
 * composes from your records is labelled as a generated summary and kept apart from your words.
 * A memory goes to Ash HQ only when you mark it "Approved for Ash HQ" (share_ash); see
 * approvedMemoriesForBridge.
 */
export const MEMORY_KINDS = ["memory", "cinema", "convention", "live", "vacation", "first", "nostalgia", "opinion", "milestone", "shared", "other"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const DATE_PRECISIONS = ["day", "month", "year", "range", "approximate", "none"] as const;
export type DatePrecision = (typeof DATE_PRECISIONS)[number];
export const MEMORY_LINK_SUBJECTS = ["media", "moment", "person", "franchise", "character", "plan", "session", "space", "lore"] as const;
export type MemoryLinkSubject = (typeof MEMORY_LINK_SUBJECTS)[number];

export interface MemoryInput {
  title: string;
  body?: string;
  kind?: MemoryKind;
  datePrecision?: DatePrecision;
  /** Stored as given: YYYY-MM-DD for day/approximate/range start, YYYY-MM for month, YYYY for year. */
  onDay?: string | null;
  toDay?: string | null;
  place?: string | null;
  favorite?: boolean;
  links?: { subject: MemoryLinkSubject; id: number }[];
}
export interface MemoryView {
  id: number;
  uid: string;
  title: string;
  body: string;
  kind: MemoryKind;
  datePrecision: DatePrecision;
  onDay: string | null;
  toDay: string | null;
  /** Human date exactly as precise as recorded ("Summer 2019" is never invented from "2019"). */
  when: string;
  /** Year used for the archive, or null when undated. */
  year: number | null;
  place: string | null;
  favorite: boolean;
  approvedForAsh: boolean;
  links: SubjectCard[];
  createdAt: string;
  updatedAt: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const fmtDay = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return `${dd} ${MONTHS[m - 1]} ${y}`;
};

/** Validate the date fields for the precision chosen. Never derives or completes a date. */
export function normalizeWhen(p: DatePrecision, on: string | null | undefined, to: string | null | undefined): { onDay: string | null; toDay: string | null } {
  const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
  const bad = (m: string) => new RepoError("invalid", m);
  const o = on?.trim() || null;
  const t = to?.trim() || null;
  switch (p) {
    case "none":
      if (o || t) throw bad("An undated memory has no date fields — pick a precision to add one.");
      return { onDay: null, toDay: null };
    case "year":
      if (!o || !/^\d{4}$/.test(o)) throw bad("Give the year as YYYY.");
      return { onDay: o, toDay: null };
    case "month":
      if (!o || !/^\d{4}-(0[1-9]|1[0-2])$/.test(o)) throw bad("Give the month as YYYY-MM.");
      return { onDay: o, toDay: null };
    case "day":
    case "approximate":
      if (!o || !isDay(o)) throw bad("Give the date as YYYY-MM-DD.");
      return { onDay: o, toDay: null };
    case "range":
      if (!o || !t || !isDay(o) || !isDay(t)) throw bad("A range needs a start and an end date (YYYY-MM-DD).");
      if (t < o) throw bad("The range ends before it starts.");
      return { onDay: o, toDay: t };
  }
}

export function describeWhen(p: DatePrecision, on: string | null, to: string | null): string {
  if (p === "none" || !on) return "Undated";
  if (p === "year") return on;
  if (p === "month") return `${MONTHS[Number(on.slice(5, 7)) - 1]} ${on.slice(0, 4)}`;
  if (p === "approximate") return `Around ${fmtDay(on)}`;
  if (p === "range" && to) return `${fmtDay(on)} – ${fmtDay(to)}`;
  return fmtDay(on);
}

interface Row { id: number; uid: string; title: string; body: string; kind: MemoryKind; date_precision: DatePrecision; on_day: string | null; to_day: string | null; place: string | null; favorite: number; share_ash: number; created_at: string; updated_at: string }

function setLinks(db: DB, id: number, links: MemoryInput["links"]) {
  if (!links) return;
  for (const l of links) if (!subjectExists(l.subject as LinkSubject, l.id, db)) throw new RepoError("invalid", `That ${l.subject} doesn't exist.`);
  db.prepare(`DELETE FROM memory_link WHERE memory_id = ?`).run(id);
  const ins = db.prepare(`INSERT OR IGNORE INTO memory_link (memory_id, subject, subject_id) VALUES (?,?,?)`);
  for (const l of links.slice(0, 50)) ins.run(id, l.subject, l.id);
}

export function createMemory(a: MemoryInput, db: DB = getDb()): MemoryView {
  if (!a.title.trim()) throw new RepoError("invalid", "Give the memory a title.");
  const p = a.datePrecision ?? (a.onDay ? "day" : "none");
  const w = normalizeWhen(p, a.onDay, a.toDay);
  const at = nowIso();
  const id = db.transaction(() => {
    const r = db
      .prepare(`INSERT INTO memory (uid, title, body, kind, date_precision, on_day, to_day, place, favorite, share_ash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`)
      .run(newUid(), a.title.trim(), a.body ?? "", a.kind ?? "memory", p, w.onDay, w.toDay, a.place?.trim() || null, a.favorite ? 1 : 0, at, at);
    const mid = Number(r.lastInsertRowid);
    setLinks(db, mid, a.links);
    indexSubject(db, "memory", mid);
    return mid;
  })();
  return getMemory(id, db)!;
}

export type MemoryPatch = Partial<MemoryInput> & { id: number; expectUpdatedAt?: string };
export function updateMemory(p: MemoryPatch, db: DB = getDb()): MemoryView {
  const cur = db.prepare(`SELECT * FROM memory WHERE id = ?`).get(p.id) as Row | undefined;
  if (!cur) throw new RepoError("not_found", "That memory no longer exists.");
  if (p.expectUpdatedAt && p.expectUpdatedAt !== cur.updated_at) throw new RepoError("conflict", "This memory was changed elsewhere; reload to see the newer version.");
  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (c: string, v: unknown) => (sets.push(`${c} = ?`), vals.push(v));
  if (p.title !== undefined) {
    if (!p.title.trim()) throw new RepoError("invalid", "Give the memory a title.");
    put("title", p.title.trim());
  }
  if (p.body !== undefined) put("body", p.body);
  if (p.kind !== undefined) put("kind", p.kind);
  if (p.datePrecision !== undefined || p.onDay !== undefined || p.toDay !== undefined) {
    const prec = p.datePrecision ?? cur.date_precision;
    const w = normalizeWhen(prec, p.onDay !== undefined ? p.onDay : cur.on_day, p.toDay !== undefined ? p.toDay : prec === "range" ? cur.to_day : null);
    put("date_precision", prec);
    put("on_day", w.onDay);
    put("to_day", w.toDay);
  }
  if (p.place !== undefined) put("place", p.place?.trim() || null);
  if (p.favorite !== undefined) put("favorite", p.favorite ? 1 : 0);
  db.transaction(() => {
    if (sets.length || p.links) {
      put("updated_at", nextStamp(cur.updated_at));
      db.prepare(`UPDATE memory SET ${sets.join(", ")} WHERE id = ?`).run(...(vals as never[]), p.id);
    }
    setLinks(db, p.id, p.links);
    indexSubject(db, "memory", p.id);
  })();
  return getMemory(p.id, db)!;
}

/**
 * Approve (or withdraw) a memory for Ash HQ. Needs `confirm: true` — the screen asks first, because
 * approving means the memory may leave this app once a connection to Ash HQ is set up.
 */
export function setMemoryShare(id: number, approved: boolean, confirm: boolean, db: DB = getDb()) {
  if (approved && !confirm) throw new RepoError("needs_confirmation", "Approving shares this memory with Ash HQ once it's connected. Confirm to continue.");
  const before = db.prepare(`SELECT uid, share_ash FROM memory WHERE id = ?`).get(id) as { uid: string; share_ash: number } | undefined;
  if (!before) throw new RepoError("not_found", "That memory no longer exists.");
  db.transaction(() => {
    db.prepare(`UPDATE memory SET share_ash = ?, updated_at = ? WHERE id = ?`).run(approved ? 1 : 0, nowIso(), id);
    // Tell connected apps (Ash HQ) only when the approval actually changes: withdrawing sends a deletion.
    if (Boolean(before.share_ash) !== approved) memoryShareChanged(db, before.uid, approved);
  })();
  return getMemory(id, db)!;
}

export function deleteMemory(id: number, db: DB = getDb()): Undoable {
  const m = db.prepare(`SELECT uid, title, share_ash FROM memory WHERE id = ?`).get(id) as { uid: string; title: string; share_ash: number } | undefined;
  if (!m) throw new RepoError("not_found", "That memory no longer exists.");
  const r = deleteUndoable(db, "memory", { id }, `Memory “${m.title}”`);
  if (m.share_ash) memoryShareChanged(db, m.uid, false);
  removeFromIndex(db, "memory", id);
  return r;
}

function toView(rows: Row[], db: DB): MemoryView[] {
  const ids = rows.map((r) => r.id);
  const links = ids.length ? (db.prepare(`SELECT memory_id, subject, subject_id FROM memory_link WHERE memory_id IN (${ids.map(() => "?").join(",")})`).all(...ids) as { memory_id: number; subject: LinkSubject; subject_id: number }[]) : [];
  const cards = resolveSubjects(links.map((l) => ({ subject: l.subject, id: l.subject_id })), db);
  return rows.map((r) => ({
    id: r.id, uid: r.uid, title: r.title, body: r.body, kind: r.kind, datePrecision: r.date_precision, onDay: r.on_day, toDay: r.to_day,
    when: describeWhen(r.date_precision, r.on_day, r.to_day),
    year: r.on_day ? Number(r.on_day.slice(0, 4)) : null,
    place: r.place, favorite: Boolean(r.favorite), approvedForAsh: Boolean(r.share_ash),
    links: links.filter((l) => l.memory_id === r.id).map((l) => cards.get(`${l.subject}:${l.subject_id}`)).filter((c): c is SubjectCard => !!c),
    createdAt: r.created_at, updatedAt: r.updated_at,
  }));
}

export function getMemory(id: number, db: DB = getDb()): MemoryView | null {
  const r = db.prepare(`SELECT * FROM memory WHERE id = ?`).get(id) as Row | undefined;
  return r ? toView([r], db)[0] : null;
}

export interface MemoryQuery { kind?: MemoryKind; year?: number | "undated"; subject?: { subject: MemoryLinkSubject; id: number }; favorite?: boolean; approved?: boolean; q?: string; limit?: number; offset?: number }
/**
 * Timeline order: dated memories by their start (a year sorts at its start, a month at its first day),
 * newest first; undated memories are listed after, by when you wrote them. Nothing is re-dated.
 */
export function listMemories(q: MemoryQuery = {}, db: DB = getDb()): { items: MemoryView[]; total: number } {
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.kind) (where.push(`kind = ?`), args.push(q.kind));
  if (q.year === "undated") where.push(`on_day IS NULL`);
  else if (q.year) (where.push(`substr(on_day, 1, 4) = ?`), args.push(String(q.year)));
  if (q.favorite) where.push(`favorite = 1`);
  if (q.approved != null) (where.push(`share_ash = ?`), args.push(q.approved ? 1 : 0));
  if (q.subject) (where.push(`EXISTS (SELECT 1 FROM memory_link WHERE memory_id = memory.id AND subject = ? AND subject_id = ?)`), args.push(q.subject.subject, q.subject.id));
  if (q.q?.trim()) {
    const like = `%${q.q.trim().replace(/[%_]/g, (c) => "\\" + c)}%`;
    where.push(`(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR place LIKE ? ESCAPE '\\')`);
    args.push(like, like, like);
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = db.prepare(`SELECT COUNT(*) FROM memory ${w}`).pluck().get(...args) as number;
  const limit = Math.min(Math.max(q.limit ?? 40, 1), 200);
  const rows = db.prepare(`SELECT * FROM memory ${w} ORDER BY on_day IS NULL, on_day DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, limit, Math.max(q.offset ?? 0, 0)) as Row[];
  return { items: toView(rows, db), total };
}

/** Yearly and lifetime archive: counts per year (dated only) plus how many are undated. */
export function memoryArchive(db: DB = getDb()) {
  const years = db.prepare(`SELECT CAST(substr(on_day, 1, 4) AS INTEGER) AS year, COUNT(*) AS count, SUM(favorite) AS favorites FROM memory WHERE on_day IS NOT NULL GROUP BY 1 ORDER BY 1 DESC`).all() as { year: number; count: number; favorites: number }[];
  const undated = db.prepare(`SELECT COUNT(*) FROM memory WHERE on_day IS NULL`).pluck().get() as number;
  const byKind = db.prepare(`SELECT kind, COUNT(*) AS count FROM memory GROUP BY kind ORDER BY count DESC`).all() as { kind: MemoryKind; count: number }[];
  const total = db.prepare(`SELECT COUNT(*) FROM memory`).pluck().get() as number;
  const approved = db.prepare(`SELECT COUNT(*) FROM memory WHERE share_ash = 1`).pluck().get() as number;
  return { years, undated, byKind, total, approved };
}

/**
 * A short summary composed from your records for a year. It is GENERATED (clearly labelled in the UI),
 * counts only what is recorded, and never adds dates or events.
 */
export function generatedYearSummary(year: number, db: DB = getDb()): { label: "Summary generated from your records"; lines: string[] } {
  const y = String(year);
  const mem = db.prepare(`SELECT COUNT(*) AS n, SUM(kind = 'cinema') AS cinema, SUM(kind IN ('convention','live')) AS live, SUM(kind = 'first') AS firsts FROM memory WHERE substr(on_day, 1, 4) = ?`).get(y) as { n: number; cinema: number | null; live: number | null; firsts: number | null };
  const moments = db.prepare(`SELECT COUNT(*) FROM moment WHERE substr(created_at, 1, 4) = ?`).pluck().get(y) as number;
  const lines: string[] = [];
  if (mem.n) lines.push(`${mem.n} ${mem.n === 1 ? "memory" : "memories"} dated in ${y}.`);
  if (mem.cinema) lines.push(`${mem.cinema} cinema ${mem.cinema === 1 ? "visit" : "visits"} recorded.`);
  if (mem.live) lines.push(`${mem.live} convention or live ${mem.live === 1 ? "event" : "events"} recorded.`);
  if (mem.firsts) lines.push(`${mem.firsts} first ${mem.firsts === 1 ? "experience" : "experiences"} noted.`);
  if (moments) lines.push(`${moments} ${moments === 1 ? "moment" : "moments"} logged that year.`);
  if (!lines.length) lines.push(`Nothing recorded for ${y} yet.`);
  return { label: "Summary generated from your records", lines };
}

/**
 * The ONLY way memories leave this app (used by the Ecosystem Bridge). Returns approved memories
 * only, with minimal fields: only approved memories, never the place,
 * no links to people (People stay private), titles of linked entertainment only.
 */
export interface BridgeMemory {
  externalId: string;
  title: string;
  body: string;
  kind: MemoryKind;
  datePrecision: DatePrecision;
  onDay: string | null;
  toDay: string | null;
  titles: string[];
  updatedAt: string;
}
export function approvedMemoriesForBridge(db: DB = getDb(), opts: { since?: string } = {}): BridgeMemory[] {
  const rows = db
    .prepare(`SELECT id, uid, title, body, kind, date_precision, on_day, to_day, updated_at FROM memory WHERE share_ash = 1 ${opts.since ? "AND updated_at > ?" : ""} ORDER BY updated_at, id`)
    .all(...(opts.since ? [opts.since] : [])) as { id: number; uid: string; title: string; body: string; kind: MemoryKind; date_precision: DatePrecision; on_day: string | null; to_day: string | null; updated_at: string }[];
  const titleQ = db.prepare(`SELECT m.title FROM memory_link l JOIN media m ON m.id = l.subject_id WHERE l.memory_id = ? AND l.subject = 'media' ORDER BY m.title`);
  return rows.map((r) => ({
    externalId: r.uid, title: r.title, body: r.body, kind: r.kind, datePrecision: r.date_precision, onDay: r.on_day, toDay: r.to_day,
    titles: titleQ.pluck().all(r.id) as string[],
    updatedAt: r.updated_at,
  }));
}
