import { getDb, type DB } from "../../db";
import { RepoError } from "../../errors";
import { assertRestorableAfterBackupRestore, restoreDeleted, undoDelete, UNDO_DAYS, type DeletedSnapshot } from "./exactDelete";

/**
 * "Recently deleted": a private history of exact deletes you can restore for UNDO_DAYS days.
 *
 * It reads the server-side undo entries (undo_entry). Entries written before Sprint 04 don't have
 * the entity/expiry columns filled in; those are DERIVED here from the stored snapshot and the
 * creation time, and never written back. Restoring uses the same exact, conflict-aware restore as
 * Undo: same ids, order and timestamps; it refuses (changing nothing) if something newer now uses
 * the record's place, and never overwrites a link you re-pointed since.
 */

type Row = Record<string, unknown>;
type Snapshot = DeletedSnapshot | { v: 2; parts: DeletedSnapshot[] };

export interface DeletedEntry {
  token: string;
  label: string;
  /** Table of the deleted record (e.g. "list", "character"). */
  entity: string | null;
  entityId: number | null;
  /** A human name for it: the record's title/name, if it has one. */
  name: string | null;
  deletedAt: string;
  expiresAt: string;
  restoredAt: string | null;
  /** How many records come back with it, by table (the record itself included). */
  contents: { table: string; count: number }[];
  /** Links that were cleared and will be re-pointed if still empty. */
  links: number;
  /** Derived for entries written before Sprint 04 (nothing was rewritten). */
  derived: boolean;
}

const NAME_COLS = ["title", "name", "label", "service_name", "note"];
const nameOf = (row: Row | undefined) => {
  if (!row) return null;
  for (const c of NAME_COLS) if (typeof row[c] === "string" && (row[c] as string).trim()) return (row[c] as string).slice(0, 120);
  return null;
};
const partsOf = (snap: Snapshot): DeletedSnapshot[] => ("parts" in snap ? snap.parts : [snap]);

function toEntry(r: { token: string; label: string; snapshot: string; created_at: string; restored_at: string | null; entity?: string | null; entity_id?: number | null; expires_at?: string | null }): DeletedEntry {
  let snap: Snapshot | null = null;
  try {
    snap = JSON.parse(r.snapshot) as Snapshot;
  } catch {
    snap = null;
  }
  const parts = snap ? partsOf(snap) : [];
  const first = parts[0]?.rows[0];
  const counts = new Map<string, number>();
  for (const p of parts) for (const x of p.rows) counts.set(x.table, (counts.get(x.table) ?? 0) + 1);
  const derived = !r.expires_at;
  const firstId = first ? (first.row.id as number | undefined) : undefined;
  return {
    token: r.token,
    label: r.label,
    entity: r.entity ?? first?.table ?? null,
    entityId: r.entity_id ?? (Number.isInteger(firstId) && parts.length === 1 ? (firstId as number) : null),
    name: parts.length > 1 ? `${parts.length} items` : nameOf(first?.row),
    deletedAt: r.created_at,
    expiresAt: r.expires_at ?? new Date(Date.parse(r.created_at) + UNDO_DAYS * 86_400_000).toISOString(),
    restoredAt: r.restored_at,
    contents: [...counts].map(([table, count]) => ({ table, count })),
    links: parts.reduce((n, p) => n + p.nulled.reduce((m, x) => m + x.pks.length, 0), 0),
    derived,
  };
}

const hasCols = (db: DB) => Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('undo_entry') WHERE name = 'expires_at'`).get());

export function listRecentlyDeleted(opts: { offset?: number; limit?: number; includeRestored?: boolean } = {}, db: DB = getDb()): { items: DeletedEntry[]; total: number; retentionDays: number } {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const cutoff = new Date(Date.now() - UNDO_DAYS * 86_400_000).toISOString();
  const where = `created_at >= ?${opts.includeRestored ? "" : " AND restored_at IS NULL"}`;
  const cols = hasCols(db) ? ", entity, entity_id, expires_at" : "";
  const total = (db.prepare(`SELECT COUNT(*) n FROM undo_entry WHERE ${where}`).get(cutoff) as { n: number }).n;
  const rows = db.prepare(`SELECT token, label, snapshot, created_at, restored_at${cols} FROM undo_entry WHERE ${where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(cutoff, limit, offset) as Parameters<typeof toEntry>[0][];
  return { items: rows.map(toEntry), total, retentionDays: UNDO_DAYS };
}

export type RestorePreview =
  | { ok: true; restored: number; relinked: number; alreadyRestored: boolean }
  | { ok: false; conflict: string };

class Rollback extends Error {}

/** What a restore would do, without doing it (runs inside a transaction that is always rolled back). */
export function previewRestore(token: string, db: DB = getDb()): RestorePreview {
  const e = db.prepare(`SELECT snapshot, restored_at, created_at FROM undo_entry WHERE token = ?`).get(token) as { snapshot: string; restored_at: string | null; created_at: string } | undefined;
  if (!e) throw new RepoError("not_found", `This item is no longer recoverable (kept for ${UNDO_DAYS} days).`);
  if (e.restored_at) return { ok: true, restored: 0, relinked: 0, alreadyRestored: true };
  try { assertRestorableAfterBackupRestore(db, e.created_at, token); } catch (err) { return { ok: false, conflict: (err as Error).message }; }
  let out: RestorePreview | null = null;
  try {
    db.transaction(() => {
      const snap = JSON.parse(e.snapshot) as Snapshot;
      const r = partsOf(snap).map((p) => restoreDeleted(db, p)).reduce((a, b) => ({ restored: a.restored + b.restored, relinked: a.relinked + b.relinked, alreadyRestored: a.alreadyRestored && b.alreadyRestored }), { restored: 0, relinked: 0, alreadyRestored: true });
      out = { ok: true, ...r };
      throw new Rollback();
    })();
  } catch (err) {
    if (!(err instanceof Rollback)) return { ok: false, conflict: (err as Error).message };
  }
  return out ?? { ok: false, conflict: "Couldn't check this restore." };
}

/** Restore (the same exact, conflict-aware restore as Undo). */
export function restoreRecentlyDeleted(token: string, db: DB = getDb()) {
  return undoDelete(db, token);
}
