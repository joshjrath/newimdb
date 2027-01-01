import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../audit";
import { all, camel, day, mediaRef, newUid, now, one, touchMedia, type Row } from "./util";
import { deleteUndoable } from "./exactDelete";

/** Facts particular to games, books, manga and comics (everything optional). */
export interface WorkDetail {
  subtitle: string | null;
  seriesName: string | null;
  seriesPosition: number | null;
  publicationStatus: "announced" | "ongoing" | "hiatus" | "finished" | "cancelled" | null;
  totalChapters: number | null;
  totalVolumes: number | null;
  pageCount: number | null;
  multiplayer: boolean | null;
  coop: boolean | null;
  completionLevel: "main_story" | "full" | null;
  completionLabel: string | null;
  orderNote: string | null;
}
const DETAIL_COLS: Record<keyof WorkDetail, string> = {
  subtitle: "subtitle", seriesName: "series_name", seriesPosition: "series_position", publicationStatus: "publication_status",
  totalChapters: "total_chapters", totalVolumes: "total_volumes", pageCount: "page_count", multiplayer: "multiplayer", coop: "coop",
  completionLevel: "completion_level", completionLabel: "completion_label", orderNote: "order_note",
};
const EMPTY: WorkDetail = { subtitle: null, seriesName: null, seriesPosition: null, publicationStatus: null, totalChapters: null, totalVolumes: null, pageCount: null, multiplayer: null, coop: null, completionLevel: null, completionLabel: null, orderNote: null };

export function getDetail(mediaId: number, db = getDb()): WorkDetail {
  const r = one(db, `SELECT * FROM media_detail WHERE media_id = ?`, mediaId);
  if (!r) return { ...EMPTY };
  const out = { ...EMPTY } as Record<string, unknown>;
  for (const [k, c] of Object.entries(DETAIL_COLS)) out[k] = k === "multiplayer" || k === "coop" ? (r[c] == null ? null : Boolean(r[c])) : r[c];
  return out as unknown as WorkDetail;
}

/** Only the fields given change; `null` clears one. */
export function setDetail(mediaId: number, patch: Partial<WorkDetail>, db = getDb()): WorkDetail {
  mediaRef(db, mediaId);
  const entries = Object.entries(patch).filter(([k]) => k in DETAIL_COLS) as [keyof WorkDetail, unknown][];
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO media_detail (media_id, updated_at) VALUES (?, ?)`).run(mediaId, now());
    if (entries.length)
      db.prepare(`UPDATE media_detail SET ${entries.map(([k]) => `${DETAIL_COLS[k]} = ?`).join(", ")}, updated_at = ? WHERE media_id = ?`).run(
        ...entries.map(([k, v]) => (k === "multiplayer" || k === "coop" ? (v == null ? null : v ? 1 : 0) : v)),
        now(),
        mediaId,
      );
    touchMedia(db, mediaId);
    audit(db, "set_detail", "media", mediaId, Object.fromEntries(entries));
  })();
  return getDetail(mediaId, db);
}

// ---- creators (developer, publisher, author, artist, narrator…) ------------------------

export interface Creator {
  name: string;
  role: string;
}
export const creatorsFor = (mediaId: number, db = getDb()): Creator[] => all<Creator>(db, `SELECT name, role FROM media_creator WHERE media_id = ? ORDER BY position, id`, mediaId);
export function creatorsForMany(ids: number[], db = getDb()): Map<number, Creator[]> {
  const out = new Map<number, Creator[]>();
  if (!ids.length) return out;
  for (const r of all<{ media_id: number; name: string; role: string }>(db, `SELECT media_id, name, role FROM media_creator WHERE media_id IN (SELECT value FROM json_each(?)) ORDER BY position, id`, JSON.stringify(ids)))
    out.set(r.media_id, [...(out.get(r.media_id) ?? []), { name: r.name, role: r.role }]);
  return out;
}
export function setCreators(mediaId: number, creators: Creator[], db = getDb()) {
  mediaRef(db, mediaId);
  db.transaction(() => {
    db.prepare(`DELETE FROM media_creator WHERE media_id = ?`).run(mediaId);
    const ins = db.prepare(`INSERT OR IGNORE INTO media_creator (media_id, name, role, position) VALUES (?, ?, ?, ?)`);
    creators.forEach((c, i) => c.name.trim() && ins.run(mediaId, c.name.trim().slice(0, 200), c.role.trim().slice(0, 40) || "creator", i));
    audit(db, "set_creators", "media", mediaId, { count: creators.length });
  })();
  return creatorsFor(mediaId, db);
}

// ---- editions: a work vs its hardcover/ebook/audiobook or platform version --------------

export const EDITION_FORMATS = ["physical", "digital", "hardcover", "paperback", "ebook", "audiobook", "collected", "omnibus", "other"] as const;
export type EditionFormat = (typeof EDITION_FORMATS)[number];
export interface Edition {
  id: number;
  uid: string;
  mediaId: number;
  label: string;
  format: EditionFormat;
  platform: string | null;
  publisher: string | null;
  isbn: string | null;
  releasedOn: string | null;
  pageCount: number | null;
  durationMin: number | null;
  note: string;
}
const mapEdition = (r: Row) => camel(r) as unknown as Edition;
export const editionsFor = (mediaId: number, db = getDb()): Edition[] =>
  all(db, `SELECT id, uid, media_id, label, format, platform, publisher, isbn, released_on, page_count, duration_min, note FROM edition WHERE media_id = ? ORDER BY id`, mediaId).map(mapEdition);

export interface EditionInput {
  label: string;
  format: EditionFormat;
  platform?: string | null;
  publisher?: string | null;
  isbn?: string | null;
  releasedOn?: string | null;
  pageCount?: number | null;
  durationMin?: number | null;
  note?: string;
}
export function addEdition(mediaId: number, e: EditionInput, db = getDb()): Edition {
  mediaRef(db, mediaId);
  const r = db
    .prepare(`INSERT INTO edition (uid, media_id, label, format, platform, publisher, isbn, released_on, page_count, duration_min, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .get(newUid(), mediaId, e.label.trim() || e.format, e.format, e.platform ?? null, e.publisher ?? null, e.isbn ?? null, day(e.releasedOn), e.pageCount ?? null, e.durationMin ?? null, e.note ?? "", now()) as { id: number };
  audit(db, "add_edition", "media", mediaId, { format: e.format });
  return editionsFor(mediaId, db).find((x) => x.id === r.id)!;
}
export function updateEdition(id: number, e: Partial<EditionInput>, db = getDb()): Edition {
  const cur = one(db, `SELECT * FROM edition WHERE id = ?`, id);
  if (!cur) throw new RepoError("not_found", "That edition no longer exists.");
  const cols: Record<string, string> = { label: "label", format: "format", platform: "platform", publisher: "publisher", isbn: "isbn", releasedOn: "released_on", pageCount: "page_count", durationMin: "duration_min", note: "note" };
  const ent = Object.entries(e).filter(([k]) => k in cols);
  if (ent.length) db.prepare(`UPDATE edition SET ${ent.map(([k]) => `${cols[k]} = ?`).join(", ")} WHERE id = ?`).run(...ent.map(([k, v]) => (k === "releasedOn" ? day(v as string) : v)), id);
  return editionsFor(Number(cur.media_id), db).find((x) => x.id === id)!;
}
/** Removing an edition never removes progress: runs on it keep their position (edition cleared). */
/** Removes an edition; returns what's needed to put it back exactly (row and the links to it). */
export function removeEdition(id: number, db = getDb()): RemovedEdition | null {
  const row = one<Record<string, unknown>>(db, `SELECT * FROM edition WHERE id = ?`, id);
  if (!row) return null;
  const runs = all<{ id: number }>(db, `SELECT id FROM run WHERE edition_id = ?`, id).map((r) => r.id);
  const access = all<{ id: number }>(db, `SELECT id FROM media_access WHERE edition_id = ?`, id).map((r) => r.id);
  db.prepare(`DELETE FROM edition WHERE id = ?`).run(id);
  audit(db, "remove_edition", "media", Number(row.media_id), { id });
  return { row, runs, access };
}
export interface RemovedEdition {
  row: Record<string, unknown>;
  runs: number[];
  access: number[];
}
/** Undo of removeEdition: same id and uid, links to runs and access restored. */
export function restoreEdition(b: RemovedEdition, db = getDb()) {
  const cols = Object.keys(b.row).filter((c) => /^[a-z_]+$/.test(c));
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO edition (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => b.row[c] as never));
    const id = Number(b.row.id);
    for (const r of b.runs) db.prepare(`UPDATE run SET edition_id = ? WHERE id = ? AND edition_id IS NULL`).run(id, r);
    for (const a of b.access) db.prepare(`UPDATE media_access SET edition_id = ? WHERE id = ? AND edition_id IS NULL`).run(id, a);
  })();
}

// ---- access: owned vs subscription vs borrowed ------------------------------------------

export const ACCESS_KINDS = ["owned", "subscription", "borrowed", "library", "rental", "free", "shared"] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];
export interface Access {
  id: number;
  uid: string;
  mediaId: number;
  editionId: number | null;
  serviceId: number | null;
  serviceName: string | null;
  access: AccessKind;
  platform: string | null;
  since: string | null;
  until: string | null;
  note: string;
}
export const accessFor = (mediaId: number, db = getDb()): Access[] =>
  all(db, `SELECT a.id, a.uid, a.media_id, a.edition_id, a.service_id, s.name AS service_name, a.access, a.platform, a.since, a.until, a.note FROM media_access a LEFT JOIN service s ON s.id = a.service_id WHERE a.media_id = ? ORDER BY a.id`, mediaId).map((r) => camel(r) as unknown as Access);
export function addAccess(mediaId: number, a: { access: AccessKind; editionId?: number | null; serviceId?: number | null; platform?: string | null; since?: string | null; until?: string | null; note?: string }, db = getDb()): Access[] {
  mediaRef(db, mediaId);
  db.prepare(`INSERT INTO media_access (uid, media_id, edition_id, service_id, access, platform, since, until, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    newUid(), mediaId, a.editionId ?? null, a.serviceId ?? null, a.access, a.platform ?? null, day(a.since), day(a.until), a.note ?? "", now(),
  );
  audit(db, "add_access", "media", mediaId, { access: a.access });
  return accessFor(mediaId, db);
}
export function removeAccess(id: number, db = getDb()) {
  const cur = one(db, `SELECT media_id FROM media_access WHERE id = ?`, id);
  if (!cur) return [];
  const r = deleteUndoable(db, "media_access", { id }, "access");
  return Object.assign(accessFor(Number(cur.media_id), db), { undoToken: r.undoToken });
}
export type { DB };
