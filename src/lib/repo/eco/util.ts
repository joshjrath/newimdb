import crypto from "node:crypto";
import { nowIso, type DB } from "../../db";
import { RepoError } from "../../errors";
import type { MediaType } from "../../domain/types";

export type Row = Record<string, unknown>;
export const newUid = () => crypto.randomUUID();
export const now = nowIso;
export const all = <T = Row>(db: DB, sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as T[];
export const one = <T = Row>(db: DB, sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as T | undefined;

export interface MediaRef {
  id: number;
  uid: string;
  type: MediaType;
  title: string;
}
export function mediaRef(db: DB, id: number): MediaRef {
  const m = one<MediaRef>(db, `SELECT id, uid, type, title FROM media WHERE id = ?`, id);
  if (!m) throw new RepoError("not_found", "That title doesn't exist.");
  return m;
}
/** Refuse a kind-specific action on the wrong kind (a game never gets chapters, a film never gets playthroughs). */
export function requireKind(m: MediaRef, kinds: readonly MediaType[], what: string) {
  if (!kinds.includes(m.type)) throw new RepoError("invalid", `${what} isn't available for a ${m.type}.`);
}

/** YYYY-MM-DD, or throws. */
export function day(s: string | null | undefined, what = "date"): string | null {
  if (s == null || s === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new RepoError("invalid", `Bad ${what}: use YYYY-MM-DD.`);
  return s;
}
/** Half-star 0.5–5, null, or throws. The rating scale is never changed or reinterpreted. */
export function halfStar(v: number | null | undefined): number | null {
  if (v == null) return null;
  if (!(v >= 0.5 && v <= 5) || Math.round(v * 2) !== v * 2) throw new RepoError("invalid", "Ratings go from 0.5 to 5 in half stars.");
  return v;
}
/** Bump the title's updated_at so lists sorted by recent activity see it (version stays: that guards edits). */
export function touchMedia(db: DB, mediaId: number) {
  db.prepare(`UPDATE media SET updated_at = ? WHERE id = ?`).run(now(), mediaId);
}
/** Optimistic concurrency for child rows: the caller passes the updated_at it last saw. */
export function checkFresh(row: Row | undefined, expected: string | undefined, what: string) {
  if (!row) throw new RepoError("not_found", `That ${what} no longer exists.`);
  if (expected && row.updated_at && row.updated_at !== expected)
    throw new RepoError("conflict", `That ${what} was changed elsewhere; reload to see the latest.`, { current: row });
}
export const camel = (r: Row): Row => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()), v]));
