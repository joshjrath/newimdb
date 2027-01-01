/**
 * Collection Room (Sprint 04, track area): what you own, where, in which edition, and what you
 * still want. Built on ownership records (media_access) and editions; a title owned twice (a
 * Blu-ray and a digital copy) has two ownership records and still ONE review and rating.
 *
 * Money: totals come only from purchase prices you recorded, per currency, and are labelled that
 * way. Nothing is valued, estimated or converted here.
 */
import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { audit } from "../../repo/audit";
import { all, camel, day, mediaRef, newUid, now, one, touchMedia, type Row } from "../../repo/eco/util";
import { deleteUndoable } from "../../repo/eco/exactDelete";
import { ACCESS_KINDS, type AccessKind } from "../../repo/eco/works";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";

export const CONDITIONS = ["new", "sealed", "mint", "very_good", "good", "fair", "poor"] as const;
export type Condition = (typeof CONDITIONS)[number];
export const CONDITION_LABEL: Record<Condition, string> = { new: "New", sealed: "Sealed", mint: "Mint", very_good: "Very good", good: "Good", fair: "Fair", poor: "Poor" };

export interface OwnedItem {
  id: number;
  uid: string;
  mediaId: number;
  title: string;
  type: MediaType;
  href: string;
  posterUrl: string | null;
  access: AccessKind;
  editionId: number | null;
  editionLabel: string | null;
  editionFormat: string | null;
  platform: string | null;
  serviceName: string | null;
  since: string | null;
  until: string | null;
  condition: Condition | null;
  priceCents: number | null;
  currency: string | null;
  acquiredOn: string | null;
  wishlist: boolean;
  collector: boolean;
  shelf: string | null;
  note: string;
  /** The title's single rating (never duplicated per copy). */
  rating: number | null;
}

const SQL = `SELECT a.*, m.title, m.type, m.poster_url, e.label AS edition_label, e.format AS edition_format, s.name AS service_name, r.rating
  FROM media_access a JOIN media m ON m.id = a.media_id LEFT JOIN edition e ON e.id = a.edition_id LEFT JOIN service s ON s.id = a.service_id LEFT JOIN review r ON r.media_id = m.id`;
const map = (r: Row): OwnedItem => {
  const c = camel(r) as unknown as OwnedItem & { createdAt?: string };
  delete c.createdAt;
  return {
    ...c,
    posterUrl: (r.poster_url as string) ?? null,
    href: mediaHref({ id: Number(r.media_id), type: r.type as MediaType, title: String(r.title) }),
    wishlist: Boolean(r.wishlist),
    collector: Boolean(r.collector),
    platform: (r.platform as string) ?? null,
  };
};

export type CollectionView = "shelves" | "wall" | "grid" | "list";
export interface CollectionQuery {
  scope?: "owned" | "wishlist" | "access" | "all";
  type?: MediaType;
  format?: string;
  platform?: string;
  shelf?: string;
  collector?: boolean;
  q?: string;
  page?: number;
  pageSize?: number;
}

/** Physical/digital things you keep: owned copies (not subscriptions, rentals or loans). */
const OWNED = `a.access = 'owned' AND a.wishlist = 0`;
function scopeWhere(scope: CollectionQuery["scope"]): string {
  switch (scope ?? "owned") {
    case "owned": return OWNED;
    case "wishlist": return `a.wishlist = 1`;
    case "access": return `a.access <> 'owned' AND a.wishlist = 0`;
    default: return `1 = 1`;
  }
}

export function listCollection(q: CollectionQuery = {}, db: DB = getDb()): { items: OwnedItem[]; total: number; page: number; pageSize: number } {
  const pageSize = Math.min(Math.max(q.pageSize ?? 60, 1), 240);
  const page = Math.max(q.page ?? 1, 1);
  const where = [scopeWhere(q.scope)];
  const args: unknown[] = [];
  if (q.type) (where.push(`m.type = ?`), args.push(q.type));
  if (q.format) (where.push(`e.format = ?`), args.push(q.format));
  if (q.platform) (where.push(`COALESCE(a.platform, e.platform) = ?`), args.push(q.platform));
  if (q.shelf) (where.push(`a.shelf = ?`), args.push(q.shelf));
  if (q.collector) where.push(`a.collector = 1`);
  if (q.q) (where.push(`(m.title LIKE ? OR e.label LIKE ?)`), args.push(`%${q.q.replace(/[%_]/g, "")}%`, `%${q.q.replace(/[%_]/g, "")}%`));
  const w = where.join(" AND ");
  const total = one<{ n: number }>(db, `SELECT COUNT(*) n FROM media_access a JOIN media m ON m.id = a.media_id LEFT JOIN edition e ON e.id = a.edition_id WHERE ${w}`, ...args)?.n ?? 0;
  const items = all(db, `${SQL} WHERE ${w} ORDER BY COALESCE(a.shelf, '~'), m.title COLLATE NOCASE, a.id LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize).map(map);
  return { items, total, page, pageSize };
}

export const ownedFor = (mediaId: number, db: DB = getDb()): OwnedItem[] => all(db, `${SQL} WHERE a.media_id = ? ORDER BY a.wishlist, a.id`, mediaId).map(map);

export interface CollectionTotals {
  owned: number;
  titles: number;
  wishlist: number;
  collector: number;
  shelves: { name: string; count: number }[];
  formats: { format: string; count: number }[];
  platforms: { name: string; count: number }[];
  /** Sum of purchase prices you recorded, per currency. `priced` of `owned` copies have a price. */
  recordedSpend: { currency: string; cents: number; copies: number }[];
  priced: number;
}

export function collectionTotals(db: DB = getDb()): CollectionTotals {
  const base = `FROM media_access a LEFT JOIN edition e ON e.id = a.edition_id WHERE ${OWNED}`;
  const c = one<{ n: number; t: number; col: number; priced: number }>(db, `SELECT COUNT(*) n, COUNT(DISTINCT a.media_id) t, SUM(a.collector) col, SUM(a.price_cents IS NOT NULL) priced ${base}`)!;
  const wish = one<{ n: number }>(db, `SELECT COUNT(*) n FROM media_access WHERE wishlist = 1`)!.n;
  return {
    owned: c.n,
    titles: c.t,
    wishlist: wish,
    collector: c.col ?? 0,
    priced: c.priced ?? 0,
    shelves: all<{ name: string; count: number }>(db, `SELECT a.shelf name, COUNT(*) count ${base} AND a.shelf IS NOT NULL GROUP BY a.shelf ORDER BY a.shelf COLLATE NOCASE`),
    formats: all<{ format: string; count: number }>(db, `SELECT COALESCE(e.format, 'unspecified') format, COUNT(*) count ${base} GROUP BY 1 ORDER BY count DESC`),
    platforms: all<{ name: string; count: number }>(db, `SELECT COALESCE(a.platform, e.platform) name, COUNT(*) count ${base} AND COALESCE(a.platform, e.platform) IS NOT NULL GROUP BY 1 ORDER BY count DESC LIMIT 20`),
    // Only recorded purchase prices, never valuations; each currency separately (no conversion).
    recordedSpend: all<{ currency: string; cents: number; copies: number }>(db, `SELECT COALESCE(a.currency, '?') currency, SUM(a.price_cents) cents, COUNT(*) copies ${base} AND a.price_cents IS NOT NULL GROUP BY 1 ORDER BY cents DESC`),
  };
}

export interface OwnInput {
  access?: AccessKind;
  editionId?: number | null;
  serviceId?: number | null;
  platform?: string | null;
  since?: string | null;
  until?: string | null;
  condition?: Condition | null;
  priceCents?: number | null;
  currency?: string | null;
  acquiredOn?: string | null;
  wishlist?: boolean;
  collector?: boolean;
  shelf?: string | null;
  note?: string;
}

function validate(i: OwnInput) {
  if (i.priceCents != null && !(Number.isInteger(i.priceCents) && i.priceCents >= 0 && i.priceCents < 1e9)) throw new RepoError("invalid", "Enter the price you paid, e.g. 19.99.");
  if (i.currency != null && !/^[A-Z]{3}$/.test(i.currency)) throw new RepoError("invalid", "Use a three-letter currency code such as EUR.");
  if (i.priceCents != null && i.currency == null) throw new RepoError("invalid", "Add the currency of the price you paid.");
  if (i.condition != null && !CONDITIONS.includes(i.condition)) throw new RepoError("invalid", "Unknown condition.");
  if (i.access && !ACCESS_KINDS.includes(i.access)) throw new RepoError("invalid", "Unknown kind of access.");
}

/** Add a copy you own (or want). A second copy is a second record; the review is untouched. */
export function addOwned(mediaId: number, i: OwnInput, db: DB = getDb()): OwnedItem {
  mediaRef(db, mediaId);
  validate(i);
  if (i.editionId && !one(db, `SELECT 1 FROM edition WHERE id = ? AND media_id = ?`, i.editionId, mediaId)) throw new RepoError("invalid", "That edition belongs to another title.");
  const uid = newUid();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO media_access (uid, media_id, edition_id, service_id, access, platform, since, until, note, created_at, condition, price_cents, currency, acquired_on, wishlist, collector, shelf)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      uid, mediaId, i.editionId ?? null, i.serviceId ?? null, i.access ?? "owned", i.platform?.trim().slice(0, 60) || null, day(i.since), day(i.until), (i.note ?? "").slice(0, 2000), now(),
      i.condition ?? null, i.priceCents ?? null, i.currency ?? null, day(i.acquiredOn, "purchase date"), i.wishlist ? 1 : 0, i.collector ? 1 : 0, i.shelf?.trim().slice(0, 60) || null,
    );
    touchMedia(db, mediaId);
    audit(db, "own_add", "media", mediaId, { wishlist: !!i.wishlist });
  })();
  return map(one(db, `${SQL} WHERE a.uid = ?`, uid)!);
}

const COLS: Record<keyof OwnInput, string> = {
  access: "access", editionId: "edition_id", serviceId: "service_id", platform: "platform", since: "since", until: "until", condition: "condition",
  priceCents: "price_cents", currency: "currency", acquiredOn: "acquired_on", wishlist: "wishlist", collector: "collector", shelf: "shelf", note: "note",
};
export function getOwned(id: number, db: DB = getDb()): OwnedItem {
  const r = one(db, `${SQL} WHERE a.id = ?`, id);
  if (!r) throw new RepoError("not_found", "That copy isn't in your collection.");
  return map(r);
}
/** Change a copy; returns before/after so the screen can offer undo. */
export function updateOwned(id: number, patch: OwnInput, db: DB = getDb()): { before: OwnedItem; after: OwnedItem } {
  const before = getOwned(id, db);
  const merged = { priceCents: before.priceCents, currency: before.currency, ...patch };
  validate({ ...patch, priceCents: merged.priceCents, currency: merged.currency });
  const entries = (Object.entries(patch) as [keyof OwnInput, unknown][]).filter(([k]) => k in COLS);
  if (!entries.length) return { before, after: before };
  const val = (k: keyof OwnInput, v: unknown) =>
    k === "wishlist" || k === "collector" ? (v ? 1 : 0) : k === "since" || k === "until" || k === "acquiredOn" ? day(v as string | null) : k === "shelf" || k === "platform" ? ((v as string | null)?.trim().slice(0, 60) || null) : v;
  db.transaction(() => {
    db.prepare(`UPDATE media_access SET ${entries.map(([k]) => `${COLS[k]} = ?`).join(", ")} WHERE id = ?`).run(...entries.map(([k, v]) => val(k, v)), id);
    touchMedia(db, before.mediaId);
  })();
  return { before, after: getOwned(id, db) };
}
/** Put a copy back exactly as it was. */
export function restoreOwned(before: OwnedItem, db: DB = getDb()): OwnedItem {
  const { access, editionId, platform, since, until, condition, priceCents, currency, acquiredOn, wishlist, collector, shelf, note } = before;
  updateOwned(before.id, { access, editionId, platform, since, until, condition, priceCents, currency, acquiredOn, wishlist, collector, shelf, note }, db);
  return getOwned(before.id, db);
}
export function removeOwned(id: number, db: DB = getDb()): { undoToken: string | null } {
  const o = getOwned(id, db);
  return { undoToken: deleteUndoable(db, "media_access", { id }, `${o.wishlist ? "Wishlist entry" : "Copy"} of ${o.title}`).undoToken ?? null };
}
/** Got it: a wishlist entry becomes an owned copy (same record, so its notes come along). The date is only what you enter. */
export function acquire(id: number, input: { acquiredOn?: string | null; priceCents?: number | null; currency?: string | null } = {}, db: DB = getDb()) {
  return updateOwned(id, { wishlist: false, access: "owned", ...(input.acquiredOn !== undefined ? { acquiredOn: input.acquiredOn } : {}), ...(input.priceCents !== undefined ? { priceCents: input.priceCents, currency: input.currency ?? null } : {}) }, db);
}
