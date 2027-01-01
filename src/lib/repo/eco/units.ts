import { getDb } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, day, halfStar, mediaRef, now, one, requireKind, touchMedia, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";

/**
 * Reading units: volumes, chapters, issues, collected editions and parts. Numbers are text
 * ("10.5", "Annual 1", "0") and ordered by sort_key; `orderCertain = false` means the reading
 * order is unclear and the UI says so instead of presenting a guess as fact. Continuity keeps
 * alternate lines (e.g. relaunches) apart, so issue #1 of two runs are different units.
 */
export type UnitKind = "volume" | "chapter" | "issue" | "collected" | "part";
export type MarkState = "unread" | "read" | "skipped";
export interface Unit {
  id: number;
  mediaId: number;
  kind: UnitKind;
  parentId: number | null;
  number: string;
  sortKey: number;
  title: string | null;
  releasedOn: string | null;
  coverUrl: string | null;
  continuity: string | null;
  pages: number | null;
  orderCertain: boolean;
  state: MarkState;
  rating: number | null;
  favorite: boolean;
  readAt: string | null;
  /** For a collected edition: the issues it contains. */
  issueIds?: number[];
}
const SQL = `SELECT u.*, COALESCE(k.state, 'unread') AS state, k.rating, COALESCE(k.favorite, 0) AS favorite, k.read_at FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id`;
const map = (r: Row): Unit => {
  const c = camel(r) as unknown as Unit & { createdAt?: string };
  delete c.createdAt;
  return { ...c, orderCertain: Boolean(r.order_certain), favorite: Boolean(r.favorite) };
};
export function unitsFor(mediaId: number, db = getDb()): Unit[] {
  const units = all(db, `${SQL} WHERE u.media_id = ? ORDER BY u.sort_key, u.kind, u.id`, mediaId).map(map);
  const coll = all<{ collected_id: number; issue_id: number }>(db, `SELECT c.collected_id, c.issue_id FROM collected_issue c JOIN reading_unit u ON u.id = c.collected_id WHERE u.media_id = ? ORDER BY c.position`, mediaId);
  for (const u of units) if (u.kind === "collected") u.issueIds = coll.filter((c) => c.collected_id === u.id).map((c) => c.issue_id);
  return units;
}
export function getUnit(id: number, db = getDb()): Unit {
  const r = one(db, `${SQL} WHERE u.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That chapter or issue no longer exists.");
  return map(r);
}

/** Sort key from the number: "12" → 12, "10.5" → 10.5, anything else goes after the numbered ones in order added. */
export function sortKeyOf(n: string, fallback: number) {
  const m = /^\s*#?(\d+(?:\.\d+)?)\s*$/.exec(n);
  return m ? Number(m[1]) : fallback;
}

export interface UnitInput {
  kind: UnitKind;
  number: string;
  title?: string | null;
  releasedOn?: string | null;
  continuity?: string | null;
  pages?: number | null;
  parentId?: number | null;
  orderCertain?: boolean;
  sortKey?: number;
}

/** Add units, skipping ones that exist already (same kind, continuity and number). Returns how many were new. */
export function addUnits(mediaId: number, items: UnitInput[], db = getDb()): number {
  const m = mediaRef(db, mediaId);
  requireKind(m, ["book", "manga", "comic"], "Volumes, chapters and issues");
  let added = 0;
  db.transaction(() => {
    const max = Number(one<{ n: number }>(db, `SELECT COALESCE(MAX(sort_key), 0) n FROM reading_unit WHERE media_id = ?`, mediaId)!.n);
    const ins = db.prepare(
      `INSERT OR IGNORE INTO reading_unit (media_id, kind, parent_id, number, sort_key, title, released_on, continuity, pages, order_certain, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    );
    items.forEach((u, i) => {
      const num = String(u.number).trim().slice(0, 40);
      if (!num) return;
      added += ins.run(mediaId, u.kind, u.parentId ?? null, num, u.sortKey ?? sortKeyOf(num, max + 1000 + i), u.title ?? null, day(u.releasedOn), u.continuity?.trim() || null, u.pages ?? null, u.orderCertain === false ? 0 : 1, now()).changes;
    });
    touchMedia(db, mediaId);
    audit(db, "add_units", "media", mediaId, { added });
  })();
  return added;
}
/** Convenience: chapters (or volumes/issues) 1..n. Existing numbers are left alone. */
export const addRange = (mediaId: number, kind: UnitKind, from: number, to: number, db = getDb()) => {
  if (!(to >= from) || to - from > 5000) throw new RepoError("invalid", "Pick a range of up to 5,000.");
  return addUnits(mediaId, Array.from({ length: to - from + 1 }, (_, i) => ({ kind, number: String(from + i) })), db);
};

export function updateUnit(id: number, patch: Partial<UnitInput>, db = getDb()): Unit {
  const u = getUnit(id, db);
  const cols: Record<string, string> = { number: "number", title: "title", releasedOn: "released_on", continuity: "continuity", pages: "pages", parentId: "parent_id", orderCertain: "order_certain", sortKey: "sort_key" };
  const ent = Object.entries(patch).filter(([k]) => k in cols);
  if (ent.some(([k]) => k === "parentId") && patch.parentId === id) throw new RepoError("invalid", "A unit can't contain itself.");
  if (ent.length)
    try {
      db.prepare(`UPDATE reading_unit SET ${ent.map(([k]) => `${cols[k]} = ?`).join(", ")} WHERE id = ?`).run(...ent.map(([k, v]) => (k === "orderCertain" ? (v ? 1 : 0) : k === "releasedOn" ? day(v as string) : v)), id);
    } catch (e) {
      if (String(e).includes("UNIQUE")) throw new RepoError("conflict", `There's already a ${u.kind} ${patch.number} here.`);
      throw e;
    }
  return getUnit(id, db);
}
export function deleteUnit(id: number, db = getDb()) {
  const u = getUnit(id, db);
  const r = deleteUndoable(db, "reading_unit", { id }, u.kind);
  audit(db, "delete_unit", "media", u.mediaId, { kind: u.kind, number: u.number, state: u.state, rating: u.rating });
  return r;
}

export interface MarkPatch {
  state?: MarkState;
  rating?: number | null;
  favorite?: boolean;
  readAt?: string | null;
}
export interface MarkSnapshot {
  unitId: number;
  exists: boolean;
  state: MarkState;
  rating: number | null;
  favorite: boolean;
  readAt: string | null;
}
const snap = (db: ReturnType<typeof getDb>, unitId: number): MarkSnapshot => {
  const r = one(db, `SELECT * FROM reading_mark WHERE unit_id = ?`, unitId);
  return r ? { unitId, exists: true, state: r.state as MarkState, rating: (r.rating as number) ?? null, favorite: Boolean(r.favorite), readAt: (r.read_at as string) ?? null } : { unitId, exists: false, state: "unread", rating: null, favorite: false, readAt: null };
};

/**
 * Mark many units at once (the chapter grid). Returns the exact previous marks so the whole
 * action can be undone, including "there was no mark at all".
 * A read date is only recorded when you mark something read now; it is never made up for old marks.
 */
export function markUnits(unitIds: number[], patch: MarkPatch, db = getDb()): { before: MarkSnapshot[]; mediaIds: number[] } {
  if (!unitIds.length) return { before: [], mediaIds: [] };
  if (unitIds.length > 5000) throw new RepoError("invalid", "Too many at once.");
  halfStar(patch.rating);
  const before: MarkSnapshot[] = [];
  const mediaIds = new Set<number>();
  db.transaction(() => {
    for (const id of unitIds) {
      const u = one<{ media_id: number }>(db, `SELECT media_id FROM reading_unit WHERE id = ?`, id);
      if (!u) continue;
      mediaIds.add(u.media_id);
      const b = snap(db, id);
      before.push(b);
      let state = patch.state ?? b.state;
      const rating = patch.rating !== undefined ? patch.rating : b.rating;
      if (rating != null && state !== "read") state = "read"; // rating something means you read it
      const readAt = patch.readAt !== undefined ? patch.readAt : state === "read" ? (b.state === "read" ? b.readAt : now()) : null;
      db.prepare(
        `INSERT INTO reading_mark (unit_id, state, rating, favorite, read_at, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(unit_id) DO UPDATE SET state = excluded.state, rating = excluded.rating, favorite = excluded.favorite, read_at = excluded.read_at, updated_at = excluded.updated_at`,
      ).run(id, state, state === "read" ? rating : null, (patch.favorite ?? b.favorite) ? 1 : 0, readAt, now());
    }
    for (const mid of mediaIds) {
      db.prepare(`UPDATE review SET last_watched_at = ? WHERE media_id = ?`).run(now(), mid);
      touchMedia(db, mid);
    }
    audit(db, "mark_units", "reading_unit", null, { count: unitIds.length, ...patch });
  })();
  return { before, mediaIds: [...mediaIds] };
}
/** Undo a markUnits call exactly. */
export function restoreMarks(before: MarkSnapshot[], db = getDb()) {
  db.transaction(() => {
    for (const b of before) {
      if (!one(db, `SELECT 1 FROM reading_unit WHERE id = ?`, b.unitId)) continue;
      if (!b.exists) db.prepare(`DELETE FROM reading_mark WHERE unit_id = ?`).run(b.unitId);
      else
        db.prepare(`INSERT INTO reading_mark (unit_id, state, rating, favorite, read_at, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(unit_id) DO UPDATE SET state = excluded.state, rating = excluded.rating, favorite = excluded.favorite, read_at = excluded.read_at, updated_at = excluded.updated_at`).run(
          b.unitId, b.state, b.rating, b.favorite ? 1 : 0, b.readAt, now(),
        );
    }
  })();
}

/** Set which issues a collected edition contains (in order). */
export function setCollectedIssues(collectedId: number, issueIds: number[], db = getDb()) {
  const c = getUnit(collectedId, db);
  if (c.kind !== "collected") throw new RepoError("invalid", "Only a collected edition can contain issues.");
  db.transaction(() => {
    db.prepare(`DELETE FROM collected_issue WHERE collected_id = ?`).run(collectedId);
    const ins = db.prepare(`INSERT OR IGNORE INTO collected_issue (collected_id, issue_id, position) SELECT ?, id, ? FROM reading_unit WHERE id = ? AND media_id = ? AND kind = 'issue'`);
    issueIds.forEach((id, i) => ins.run(collectedId, i, id, c.mediaId));
  })();
  return unitsFor(c.mediaId, db).find((u) => u.id === collectedId)!;
}

/** Reading progress from units: counts only, per kind; never mixes chapters with issues. */
export function unitProgress(mediaId: number, db = getDb()) {
  const rows = all<{ kind: UnitKind; total: number; read: number; skipped: number; uncertain: number }>(
    db,
    `SELECT u.kind, COUNT(*) total, SUM(k.state = 'read') read, SUM(k.state = 'skipped') skipped, SUM(u.order_certain = 0) uncertain FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id = ? AND u.kind <> 'collected' GROUP BY u.kind`,
    mediaId,
  );
  return rows.map((r) => ({ kind: r.kind, total: r.total, read: r.read ?? 0, skipped: r.skipped ?? 0, uncertain: r.uncertain ?? 0, percent: r.total - (r.skipped ?? 0) > 0 ? Math.round(((r.read ?? 0) / (r.total - (r.skipped ?? 0))) * 100) : 0 }));
}
/** The next unread unit in reading order, if any. */
export function nextUnit(mediaId: number, db = getDb()): Unit | null {
  // The finest unit you track wins: chapters/issues before volumes/parts.
  const units = unitsFor(mediaId, db);
  for (const kinds of [["chapter", "issue"], ["volume", "part"]]) {
    const pool = units.filter((u) => kinds.includes(u.kind));
    if (!pool.length) continue;
    // Stay in the continuity you're reading (a relaunch's issue #1 isn't "next" after #3 of the
    // original run). With nothing read yet, the main numbering (no continuity) comes first.
    const read = pool.filter((u) => u.state === "read");
    const latest = read.reduce<Unit | null>((a, u) => (!a || (u.readAt ?? "") > (a.readAt ?? "") || ((u.readAt ?? "") === (a.readAt ?? "") && u.sortKey > a.sortKey) ? u : a), null);
    const line = latest ? latest.continuity : (pool.find((u) => u.continuity == null) ?? pool[0]).continuity;
    const same = pool.filter((u) => u.continuity === line);
    const after = latest ? same.find((u) => u.state === "unread" && u.sortKey > latest.sortKey) : null;
    return after ?? same.find((u) => u.state === "unread") ?? pool.find((u) => u.state === "unread") ?? null;
  }
  return null;
}
