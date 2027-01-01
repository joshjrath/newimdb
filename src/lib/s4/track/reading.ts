/**
 * Reading & other formats (Sprint 04, track area).
 *
 * Books, audiobooks, light novels, manga, manhwa, webtoons, comics and visual novels keep the
 * kinds they already have (book / manga / comic / game). A subtype (media_detail.subtype) only
 * adjusts words and which panels show: an audiobook tracks listening minutes, a webtoon is read by
 * chapter, a visual novel tracks routes and endings. No stored value is ever reinterpreted.
 *
 * Progress facts stay separate: units read (counts per kind), pages (when recorded), listening
 * minutes (recorded sessions), and rereads (runs numbered 2+). Reading time is never estimated
 * from pages, and pages are never derived from time.
 */
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { all, mediaRef, now, one, type Row } from "../../repo/eco/util";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { isListening, isSubtypeOf, subtypeLabel } from "./templates";

export function subtypeOf(mediaId: number, db = getDb()): string | null {
  return one<{ s: string | null }>(db, `SELECT subtype s FROM media_detail WHERE media_id = ?`, mediaId)?.s ?? null;
}
/** Set (or clear) a title's subtype. The stored kind stays exactly as it is. */
export function setSubtype(mediaId: number, subtype: string | null, db = getDb()): string | null {
  const m = mediaRef(db, mediaId);
  if (subtype != null && !isSubtypeOf(m.type, subtype)) throw new RepoError("invalid", `"${subtype}" isn't a subtype of ${m.type}.`);
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO media_detail (media_id, updated_at) VALUES (?, ?)`).run(mediaId, now());
    db.prepare(`UPDATE media_detail SET subtype = ?, updated_at = ? WHERE media_id = ?`).run(subtype, now(), mediaId);
    audit(db, "set_subtype", "media", mediaId, { subtype });
  })();
  return subtypeOf(mediaId, db);
}

export const READING_KINDS: MediaType[] = ["book", "manga", "comic"];

export interface ReadingRow {
  id: number;
  type: MediaType;
  title: string;
  href: string;
  posterUrl: string | null;
  subtype: string | null;
  subtypeLabel: string | null;
  status: string | null;
  rating: number | null;
  /** Units read / total in the finest tracked kind (chapters or issues before volumes). */
  units: { kind: string; read: number; total: number } | null;
  /** Pages recorded as read (from sessions' positions), when recorded; never estimated. */
  pagesRecorded: number | null;
  /** Recorded listening minutes (audiobooks). */
  listenMin: number;
  /** Recorded reading minutes. */
  readMin: number;
  rereads: number;
  lastAt: string | null;
  creators: string[];
}

/** The reading department list: paginated, filterable by kind and subtype. */
export function listReading(
  opts: { kind?: MediaType; subtype?: string; status?: string; q?: string; sort?: "recent" | "title" | "rating"; page?: number; pageSize?: number } = {},
  db: DB = getDb(),
): { items: ReadingRow[]; total: number; page: number; pageSize: number } {
  const pageSize = Math.min(Math.max(opts.pageSize ?? 48, 1), 200);
  const page = Math.max(opts.page ?? 1, 1);
  const where = [opts.kind && READING_KINDS.includes(opts.kind) ? `m.type = ?` : `(m.type IN ('book','manga','comic') OR d.subtype = 'visual_novel')`];
  const args: unknown[] = opts.kind && READING_KINDS.includes(opts.kind) ? [opts.kind] : [];
  if (opts.subtype) (where.push(`d.subtype = ?`), args.push(opts.subtype));
  if (opts.status) (where.push(`r.status = ?`), args.push(opts.status));
  if (opts.q) (where.push(`m.title LIKE ?`), args.push(`%${opts.q.replace(/[%_]/g, "")}%`));
  const base = `FROM media m LEFT JOIN review r ON r.media_id = m.id LEFT JOIN media_detail d ON d.media_id = m.id WHERE ${where.join(" AND ")}`;
  const total = one<{ n: number }>(db, `SELECT COUNT(*) n ${base}`, ...args)?.n ?? 0;
  const order = { recent: `last_at DESC NULLS LAST, m.updated_at DESC`, title: `m.title COLLATE NOCASE`, rating: `r.rating DESC NULLS LAST, m.title` }[opts.sort ?? "recent"];
  const rows = all<Row>(
    db,
    `SELECT m.id, m.type, m.title, m.poster_url, d.subtype, r.status, r.rating,
       (SELECT COALESCE(SUM(s.duration_min), 0) FROM activity_session s WHERE s.media_id = m.id AND s.kind = 'listen') listen_min,
       (SELECT COALESCE(SUM(s.duration_min), 0) FROM activity_session s WHERE s.media_id = m.id AND s.kind = 'read') read_min,
       (SELECT SUM(MAX(0, COALESCE(s.to_pos, 0) - COALESCE(s.from_pos, 0))) FROM activity_session s WHERE s.media_id = m.id AND s.unit = 'page' AND s.to_pos IS NOT NULL) pages,
       (SELECT COUNT(*) FROM run WHERE media_id = m.id AND number > 1) rereads,
       MAX(COALESCE((SELECT MAX(k.read_at) FROM reading_mark k JOIN reading_unit u ON u.id = k.unit_id WHERE u.media_id = m.id), ''),
           COALESCE((SELECT MAX(COALESCE(s.ended_at, s.started_at)) FROM activity_session s WHERE s.media_id = m.id), '')) last_at
     ${base} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...args,
    pageSize,
    (page - 1) * pageSize,
  );
  const ids = rows.map((r) => Number(r.id));
  const units = new Map<number, { kind: string; read: number; total: number }>();
  const creators = new Map<number, string[]>();
  if (ids.length) {
    const ph = ids.map(() => "?").join(",");
    const rank: Record<string, number> = { chapter: 0, issue: 0, volume: 1, part: 1 };
    for (const u of all<{ media_id: number; kind: string; total: number; read: number }>(db, `SELECT u.media_id, u.kind, COUNT(*) total, SUM(k.state = 'read') read FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.media_id IN (${ph}) AND u.kind <> 'collected' GROUP BY u.media_id, u.kind`, ...ids)) {
      const cur = units.get(u.media_id);
      if (!cur || (rank[u.kind] ?? 2) < (rank[cur.kind] ?? 2)) units.set(u.media_id, { kind: u.kind, read: u.read ?? 0, total: u.total });
    }
    for (const c of all<{ media_id: number; name: string }>(db, `SELECT media_id, name FROM media_creator WHERE media_id IN (${ph}) ORDER BY position, id`, ...ids)) {
      const l = creators.get(c.media_id) ?? [];
      if (l.length < 3) l.push(c.name);
      creators.set(c.media_id, l);
    }
  }
  return {
    total, page, pageSize,
    items: rows.map((r) => {
      const id = Number(r.id);
      const type = r.type as MediaType;
      const st = (r.subtype as string) ?? null;
      return {
        id, type, title: String(r.title), href: mediaHref({ id, type, title: String(r.title) }), posterUrl: (r.poster_url as string) ?? null,
        subtype: st, subtypeLabel: subtypeLabel(type, st), status: (r.status as string) ?? null, rating: (r.rating as number) ?? null,
        units: units.get(id) ?? null, pagesRecorded: r.pages == null ? null : Math.round(Number(r.pages)), listenMin: Math.round(Number(r.listen_min)), readMin: Math.round(Number(r.read_min)),
        rereads: Number(r.rereads), lastAt: (r.last_at as string) || null, creators: creators.get(id) ?? [],
      };
    }),
  };
}

export interface ReadingSummary {
  mediaId: number;
  subtype: string | null;
  listening: boolean;
  listenMin: number;
  readMin: number;
  pagesRecorded: number | null;
  rereads: number;
  /** Credits beyond the primary creators (translators, narrators, artists…). */
  credits: { person: string; role: string }[];
  /** Adaptations of this work (or its source), as you or a provider mapped them; precision always shown. */
  adaptations: { mediaId: number; title: string; type: MediaType; href: string; direction: "adapted-as" | "adapts"; mapped: number; precisions: string[]; furthest: string | null }[];
}

export function readingSummary(mediaId: number, db: DB = getDb()): ReadingSummary {
  const st = subtypeOf(mediaId, db);
  const t = one<{ l: number; r: number; p: number | null; n: number }>(
    db,
    `SELECT COALESCE(SUM(CASE WHEN kind = 'listen' THEN duration_min END), 0) l, COALESCE(SUM(CASE WHEN kind = 'read' THEN duration_min END), 0) r,
       SUM(CASE WHEN unit = 'page' AND to_pos IS NOT NULL THEN MAX(0, to_pos - COALESCE(from_pos, 0)) END) p,
       (SELECT COUNT(*) FROM run WHERE media_id = ? AND number > 1) n FROM activity_session WHERE media_id = ?`,
    mediaId,
    mediaId,
  )!;
  const credits = all<{ person: string; role: string }>(db, `SELECT person, role FROM credit WHERE media_id = ? AND character_id IS NULL ORDER BY position, id LIMIT 30`, mediaId);
  const adaptations: ReadingSummary["adaptations"] = [];
  const maps = all<{ other: number; dir: string; n: number; precs: string; furthest: string | null }>(
    db,
    `SELECT media_id AS other, 'adapted-as' dir, COUNT(*) n, GROUP_CONCAT(DISTINCT precision) precs, MAX(to_label) furthest FROM adaptation_map WHERE source_media_id = ? GROUP BY media_id
     UNION ALL SELECT source_media_id, 'adapts', COUNT(*), GROUP_CONCAT(DISTINCT precision), MAX(to_label) FROM adaptation_map WHERE media_id = ? GROUP BY source_media_id`,
    mediaId,
    mediaId,
  );
  for (const m of maps) {
    const o = one<{ title: string; type: MediaType }>(db, `SELECT title, type FROM media WHERE id = ?`, m.other);
    if (!o) continue;
    adaptations.push({ mediaId: m.other, title: o.title, type: o.type, href: mediaHref({ id: m.other, type: o.type, title: o.title }), direction: m.dir as "adapted-as" | "adapts", mapped: m.n, precisions: (m.precs ?? "").split(",").filter(Boolean), furthest: m.furthest });
  }
  return { mediaId, subtype: st, listening: isListening(st), listenMin: Math.round(t.l), readMin: Math.round(t.r), pagesRecorded: t.p == null ? null : Math.round(t.p), rereads: t.n, credits, adaptations };
}

/** Header totals for /reading (recorded values only). */
export function readingOverview(db: DB = getDb()) {
  const byKind = all<{ type: MediaType; n: number; active: number; done: number }>(db, `SELECT m.type, COUNT(*) n, SUM(r.status = 'watching') active, SUM(r.status = 'completed') done FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.type IN ('book','manga','comic') GROUP BY m.type`);
  const subtypes = all<{ type: MediaType; subtype: string; n: number }>(db, `SELECT m.type, d.subtype, COUNT(*) n FROM media_detail d JOIN media m ON m.id = d.media_id WHERE d.subtype IS NOT NULL AND (m.type IN ('book','manga','comic') OR d.subtype = 'visual_novel') GROUP BY m.type, d.subtype ORDER BY n DESC`);
  const t = one<{ l: number; r: number }>(db, `SELECT COALESCE(SUM(CASE WHEN s.kind = 'listen' THEN s.duration_min END), 0) l, COALESCE(SUM(CASE WHEN s.kind = 'read' THEN s.duration_min END), 0) r FROM activity_session s JOIN media m ON m.id = s.media_id WHERE m.type IN ('book','manga','comic')`)!;
  const units = one<{ n: number }>(db, `SELECT COUNT(*) n FROM reading_mark k WHERE k.state = 'read'`)!.n;
  return {
    byKind: byKind.map((k) => ({ type: k.type, total: k.n, active: k.active ?? 0, finished: k.done ?? 0 })),
    subtypes: subtypes.map((s) => ({ type: s.type, subtype: s.subtype, label: subtypeLabel(s.type, s.subtype) ?? s.subtype, count: s.n })),
    listenMin: Math.round(t.l),
    readMin: Math.round(t.r),
    unitsRead: units,
  };
}
