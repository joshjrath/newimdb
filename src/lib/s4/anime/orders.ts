import { getDb, type DB } from "../../db";
import { nextStamp } from "../stamp";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { all, newUid, now, one } from "../../repo/eco/util";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import type { Certainty, Provenance } from "../contracts";
import { episodeRevealed, revealCtx } from "./reveal";

/**
 * Viewing / reading orders. Two derived orders are always available and computed on the fly
 * (never stored, so they can't go stale): RELEASE (by date) and CANON-ONLY (release order
 * without episodes classified filler/recap by metadata or marked filler by you). Stored orders —
 * chronological, recommended or your own — are lists you (or an import) wrote, with provenance.
 * Items can be whole titles (franchise orders), seasons/cours/specials, single episodes or arcs,
 * so remakes, split cours, overlapping arcs and odd numbering are all expressible.
 */
export type OrderKind = "release" | "chronological" | "recommended" | "canon" | "custom";
export const ORDER_KINDS: OrderKind[] = ["release", "chronological", "recommended", "canon", "custom"];
export const ORDER_LABEL: Record<OrderKind, string> = { release: "Release order", chronological: "Chronological (story) order", recommended: "Recommended order", canon: "Canon only", custom: "Your order" };

export interface OrderEntry {
  key: string;
  kind: "media" | "segment" | "episode" | "part" | "unit";
  refId: number;
  label: string;
  sub: string | null;
  href: string | null;
  done: boolean;
  withheld: boolean;
  note: string;
}
export interface OrderView {
  id: number | null;
  name: string;
  kind: OrderKind;
  source: Provenance;
  certainty: Certainty;
  derived: boolean;
  note: string;
  entries: OrderEntry[];
  /** When the list is long only a window is returned; total is the full length. */
  total: number;
}
export interface OrderSummary { id: number | null; name: string; kind: OrderKind; derived: boolean; source: Provenance; count: number }

/** Orders available for a title (derived + stored) — names only, cheap. */
export function ordersFor(scope: { mediaId?: number; franchiseId?: number }, db: DB = getDb()): OrderSummary[] {
  const out: OrderSummary[] = [];
  if (scope.mediaId) {
    const n = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ?`, scope.mediaId)!.n);
    if (n) {
      out.push({ id: null, name: ORDER_LABEL.release, kind: "release", derived: true, source: "user", count: n });
      out.push({ id: null, name: ORDER_LABEL.canon, kind: "canon", derived: true, source: "user", count: n });
    }
  } else if (scope.franchiseId) {
    const n = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM franchise_member WHERE franchise_id = ?`, scope.franchiseId)!.n);
    if (n) out.push({ id: null, name: ORDER_LABEL.release, kind: "release", derived: true, source: "user", count: n });
  }
  const col = scope.mediaId ? "media_id" : "franchise_id";
  for (const r of all<{ id: number; name: string; kind: OrderKind; source: Provenance; n: number }>(db, `SELECT o.id, o.name, o.kind, o.source, (SELECT COUNT(*) FROM viewing_order_item i WHERE i.order_id = o.id) AS n FROM viewing_order o WHERE o.${col} = ? ORDER BY o.kind, o.name`, scope.mediaId ?? scope.franchiseId))
    out.push({ id: r.id, name: r.name, kind: r.kind, derived: false, source: r.source, count: r.n });
  return out;
}

const W = { offset: 0, limit: 200 };

/** A derived order for one title, windowed (long series are never sent whole). */
export function derivedTitleOrder(mediaId: number, kind: "release" | "canon", win = W, db: DB = getDb()): OrderView {
  const filter = kind === "canon" ? `AND COALESCE(em.canon, 'unknown') NOT IN ('filler','recap') AND COALESCE(a.filler, 0) = 0` : "";
  const base = `FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id LEFT JOIN episode_meta em ON em.episode_id = e.id WHERE s.media_id = ? ${filter}`;
  const total = Number((db.prepare(`SELECT COUNT(*) n ${base}`).get(mediaId) as { n: number }).n);
  // Release order: by broadcast/air date when known; undated episodes keep their season order.
  const rows = db
    .prepare(
      `SELECT e.id, e.number, e.title, s.label, COALESCE(a.state, 'unwatched') AS state, COALESCE(em.broadcast_on, e.air_date) AS d ${base}
        ORDER BY CASE WHEN COALESCE(em.broadcast_on, e.air_date) IS NULL THEN 1 ELSE 0 END, COALESCE(em.broadcast_on, e.air_date), s.position, e.number LIMIT ? OFFSET ?`,
    )
    .all(mediaId, win.limit, win.offset) as { id: number; number: number; title: string | null; label: string; state: string; d: string | null }[];
  const ctx = revealCtx(mediaId, db);
  const entries = rows.map((r): OrderEntry => {
    const shown = episodeRevealed(ctx, r.id, r.state === "watched");
    return { key: `episode:${r.id}`, kind: "episode", refId: r.id, label: `${r.label} · Ep ${r.number}`, sub: shown ? r.title : null, href: null, done: r.state !== "unwatched", withheld: !shown && Boolean(r.title), note: r.d ? r.d : "date unknown" };
  });
  return { id: null, name: ORDER_LABEL[kind], kind, source: "user", certainty: kind === "canon" ? "approximate" : "exact", derived: true, note: kind === "canon" ? "Leaves out episodes classified filler or recap (by metadata or by you). Unclassified episodes stay in." : "By broadcast date where known.", entries, total };
}

/** Release order for a franchise: by release date / year (undated titles last). */
export function derivedFranchiseOrder(franchiseId: number, db: DB = getDb()): OrderView {
  const rows = all<{ id: number; type: MediaType; title: string; year: number | null; release_date: string | null; status: string | null }>(
    db,
    `SELECT m.id, m.type, m.title, m.year, m.release_date, r.status FROM franchise_member fm JOIN media m ON m.id = fm.media_id LEFT JOIN review r ON r.media_id = m.id WHERE fm.franchise_id = ?
      ORDER BY COALESCE(m.release_date, CAST(m.year AS TEXT)) IS NULL, COALESCE(m.release_date, CAST(m.year AS TEXT)), m.title`,
    franchiseId,
  );
  return { id: null, name: ORDER_LABEL.release, kind: "release", source: "user", certainty: "exact", derived: true, note: "By release date (or year).", total: rows.length, entries: rows.map((m) => ({ key: `media:${m.id}`, kind: "media", refId: m.id, label: m.title, sub: [m.type, m.year].filter(Boolean).join(" · "), href: mediaHref(m), done: m.status === "completed", withheld: false, note: "" })) };
}

/** A stored order, resolved to labels (spoiler-safe), windowed. */
export function getOrder(id: number, win = W, db: DB = getDb()): OrderView {
  const o = one<Record<string, unknown>>(db, `SELECT * FROM viewing_order WHERE id = ?`, id);
  if (!o) throw new RepoError("not_found", "That order no longer exists.");
  const total = Number(one<{ n: number }>(db, `SELECT COUNT(*) n FROM viewing_order_item WHERE order_id = ?`, id)!.n);
  const items = all<Record<string, unknown>>(db, `SELECT * FROM viewing_order_item WHERE order_id = ? ORDER BY position, id LIMIT ? OFFSET ?`, id, win.limit, win.offset);
  const ctxs = new Map<number, ReturnType<typeof revealCtx>>();
  const ctx = (mid: number) => ctxs.get(mid) ?? (ctxs.set(mid, revealCtx(mid, db)), ctxs.get(mid)!);
  const entries: OrderEntry[] = [];
  for (const it of items) {
    const note = String(it.note ?? "");
    if (it.episode_id) {
      const e = one<{ id: number; number: number; title: string | null; label: string; media_id: number; state: string | null }>(db, `SELECT e.id, e.number, e.title, s.label, s.media_id, a.state FROM episode e JOIN segment s ON s.id = e.segment_id LEFT JOIN episode_assessment a ON a.episode_id = e.id WHERE e.id = ?`, it.episode_id);
      if (!e) continue;
      const shown = episodeRevealed(ctx(e.media_id), e.id, e.state === "watched");
      entries.push({ key: `episode:${e.id}`, kind: "episode", refId: e.id, label: `${e.label} · Ep ${e.number}`, sub: shown ? e.title : null, href: null, done: (e.state ?? "unwatched") !== "unwatched", withheld: !shown && Boolean(e.title), note });
    } else if (it.segment_id) {
      const s = one<{ id: number; label: string; kind: string; n: number; w: number }>(db, `SELECT s.id, s.label, s.kind, (SELECT COUNT(*) FROM episode e WHERE e.segment_id = s.id) n, (SELECT COUNT(*) FROM episode e JOIN episode_assessment a ON a.episode_id = e.id WHERE e.segment_id = s.id AND a.state <> 'unwatched') w FROM segment s WHERE s.id = ?`, it.segment_id);
      if (!s) continue;
      entries.push({ key: `segment:${s.id}`, kind: "segment", refId: s.id, label: s.label, sub: `${s.kind} · ${s.w}/${s.n} episodes`, href: null, done: s.n > 0 && s.w >= s.n, withheld: false, note });
    } else if (it.part_id) {
      const p = one<{ id: number; name: string; source: string; media_id: number }>(db, `SELECT id, name, source, media_id FROM story_part WHERE id = ?`, it.part_id);
      if (!p) continue;
      // Imported part names are spoiler-guarded like on the title page.
      const shown = p.source === "user" || !ctx(p.media_id).shield;
      entries.push({ key: `part:${p.id}`, kind: "part", refId: p.id, label: shown ? p.name : "Arc (name hidden until you reach it)", sub: null, href: null, done: false, withheld: !shown, note });
    } else if (it.unit_id) {
      const u = one<{ id: number; kind: string; number: number; state: string | null }>(db, `SELECT u.id, u.kind, u.number, k.state FROM reading_unit u LEFT JOIN reading_mark k ON k.unit_id = u.id WHERE u.id = ?`, it.unit_id);
      if (!u) continue;
      entries.push({ key: `unit:${u.id}`, kind: "unit", refId: u.id, label: `${u.kind} ${u.number}`, sub: null, href: null, done: (u.state ?? "unread") !== "unread", withheld: false, note });
    } else if (it.media_id) {
      const m = one<{ id: number; type: MediaType; title: string; year: number | null; status: string | null }>(db, `SELECT m.id, m.type, m.title, m.year, r.status FROM media m LEFT JOIN review r ON r.media_id = m.id WHERE m.id = ?`, it.media_id);
      if (!m) continue;
      entries.push({ key: `media:${m.id}`, kind: "media", refId: m.id, label: m.title, sub: [m.type, m.year].filter(Boolean).join(" · "), href: mediaHref(m), done: m.status === "completed", withheld: false, note });
    }
  }
  return { id, name: String(o.name), kind: o.kind as OrderKind, source: o.source as Provenance, certainty: o.certainty as Certainty, derived: false, note: String(o.note ?? ""), entries, total };
}

export type OrderItemInput = { mediaId?: number; segmentId?: number; episodeId?: number; partId?: number; unitId?: number; note?: string };

function checkItems(db: DB, scope: { mediaId?: number | null; franchiseId?: number | null }, items: OrderItemInput[]) {
  if (items.length > 5000) throw new RepoError("invalid", "That order is too long (5,000 entries at most).");
  for (const it of items) {
    const set = [it.mediaId, it.segmentId, it.episodeId, it.partId, it.unitId].filter((x) => x != null);
    if (set.length !== 1) throw new RepoError("invalid", "Each entry is exactly one title, season, episode, arc or chapter.");
    if (scope.mediaId) {
      const mid = scope.mediaId;
      const ok = it.segmentId ? one(db, `SELECT 1 FROM segment WHERE id = ? AND media_id = ?`, it.segmentId, mid)
        : it.episodeId ? one(db, `SELECT 1 FROM episode e JOIN segment s ON s.id = e.segment_id WHERE e.id = ? AND s.media_id = ?`, it.episodeId, mid)
        : it.partId ? one(db, `SELECT 1 FROM story_part WHERE id = ? AND media_id = ?`, it.partId, mid)
        : it.unitId ? one(db, `SELECT 1 FROM reading_unit WHERE id = ? AND media_id = ?`, it.unitId, mid)
        : it.mediaId ? one(db, `SELECT 1 FROM media WHERE id = ?`, it.mediaId) : null;
      if (!ok) throw new RepoError("invalid", "An entry doesn't belong to this title.");
    } else if (!it.mediaId || !one(db, `SELECT 1 FROM media WHERE id = ?`, it.mediaId)) throw new RepoError("invalid", "A franchise order lists titles.");
  }
}

export function createOrder(input: { mediaId?: number; franchiseId?: number; name: string; kind: Exclude<OrderKind, "release" | "canon"> | "release" | "canon"; note?: string; certainty?: Certainty; items: OrderItemInput[] }, db: DB = getDb()) {
  if (!!input.mediaId === !!input.franchiseId) throw new RepoError("invalid", "An order belongs to one title or one franchise.");
  if (input.mediaId && !one(db, `SELECT 1 FROM media WHERE id = ?`, input.mediaId)) throw new RepoError("not_found", "That title doesn't exist.");
  if (input.franchiseId && !one(db, `SELECT 1 FROM franchise WHERE id = ?`, input.franchiseId)) throw new RepoError("not_found", "That franchise doesn't exist.");
  const name = input.name.trim().slice(0, 120) || ORDER_LABEL[input.kind];
  checkItems(db, input, input.items);
  const id = db.transaction(() => {
    const { id } = db.prepare(`INSERT INTO viewing_order (uid, media_id, franchise_id, name, kind, source, certainty, note, created_at, updated_at) VALUES (?,?,?,?,?,'user',?,?,?,?) RETURNING id`).get(newUid(), input.mediaId ?? null, input.franchiseId ?? null, name, input.kind, input.certainty ?? "exact", input.note ?? "", now(), now()) as { id: number };
    insertItems(db, id, input.items);
    audit(db, "create_viewing_order", input.mediaId ? "media" : "franchise", input.mediaId ?? input.franchiseId!, { id, name });
    return id;
  })();
  return getOrder(id, W, db);
}
function insertItems(db: DB, orderId: number, items: OrderItemInput[]) {
  const ins = db.prepare(`INSERT INTO viewing_order_item (order_id, position, media_id, segment_id, episode_id, part_id, unit_id, note) VALUES (?,?,?,?,?,?,?,?)`);
  items.forEach((it, i) => ins.run(orderId, i, it.mediaId ?? null, it.segmentId ?? null, it.episodeId ?? null, it.partId ?? null, it.unitId ?? null, (it.note ?? "").slice(0, 500)));
}
/** Replace an order's entries (your edit). Conflict-checked against the version you loaded. */
export function setOrderItems(id: number, items: OrderItemInput[], expectedUpdatedAt: string | undefined, db: DB = getDb()) {
  const o = one<{ media_id: number | null; franchise_id: number | null; updated_at: string }>(db, `SELECT media_id, franchise_id, updated_at FROM viewing_order WHERE id = ?`, id);
  if (!o) throw new RepoError("not_found", "That order no longer exists.");
  if (expectedUpdatedAt && o.updated_at !== expectedUpdatedAt) throw new RepoError("conflict", "This order was changed elsewhere; reload to see the latest.");
  checkItems(db, { mediaId: o.media_id, franchiseId: o.franchise_id }, items);
  db.transaction(() => {
    db.prepare(`DELETE FROM viewing_order_item WHERE order_id = ?`).run(id);
    insertItems(db, id, items);
    db.prepare(`UPDATE viewing_order SET source = 'user', updated_at = ? WHERE id = ?`).run(nextStamp(o.updated_at), id);
  })();
  return getOrder(id, W, db);
}
export function renameOrder(id: number, patch: { name?: string; note?: string; kind?: OrderKind }, db: DB = getDb()) {
  if (!one(db, `SELECT 1 FROM viewing_order WHERE id = ?`, id)) throw new RepoError("not_found", "That order no longer exists.");
  if (patch.name !== undefined) db.prepare(`UPDATE viewing_order SET name = ?, updated_at = ? WHERE id = ?`).run(patch.name.trim().slice(0, 120) || "Order", now(), id);
  if (patch.note !== undefined) db.prepare(`UPDATE viewing_order SET note = ?, updated_at = ? WHERE id = ?`).run(patch.note.slice(0, 2000), now(), id);
  if (patch.kind !== undefined) db.prepare(`UPDATE viewing_order SET kind = ?, updated_at = ? WHERE id = ?`).run(patch.kind, now(), id);
  return getOrder(id, W, db);
}
export const deleteOrder = (id: number, db: DB = getDb()) => deleteUndoable(db, "viewing_order", { id }, "viewing order");
export const orderUpdatedAt = (id: number, db: DB = getDb()) => one<{ updated_at: string }>(db, `SELECT updated_at FROM viewing_order WHERE id = ?`, id)?.updated_at ?? null;
