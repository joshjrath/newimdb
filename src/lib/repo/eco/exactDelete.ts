import crypto from "node:crypto";
import type { DB } from "../../db";
import { RepoError } from "../../errors";

/**
 * Exact, schema-driven delete and restore.
 *
 * `captureDelete` records a row, every row that would be removed with it (ON DELETE CASCADE, followed
 * recursively) and every link that would be cleared (ON DELETE SET NULL), then deletes it.
 * `restoreDeleted` puts all of it back: same ids, same positions, same timestamps, links re-pointed.
 *
 * It reads the foreign keys from the schema itself, so a new child table is covered automatically.
 * Restore is conflict-aware: if something now occupies a restored id or unique slot, or a cleared
 * link was re-pointed elsewhere in the meantime, it refuses (nothing is half-restored) rather than
 * overwriting newer data. Calling it twice is harmless (idempotent).
 */

type Row = Record<string, unknown>;
export interface DeletedSnapshot {
  v: 1;
  /** Parent first, then cascaded children in dependency order. */
  rows: { table: string; row: Row }[];
  /** Links that the delete set to NULL: table, column, primary-key values of the rows, original value. */
  nulled: { table: string; column: string; pks: Row[]; value: unknown }[];
}

const SAFE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const q = (n: string) => {
  if (!SAFE.test(n)) throw new Error(`Unsafe identifier ${n}`);
  return `"${n}"`;
};

interface Fk { table: string; from: string; to: string; onDelete: string }
function referencing(db: DB, parent: string): Fk[] {
  const out: Fk[] = [];
  for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]) {
    for (const f of db.prepare(`SELECT "table" AS parent, "from", "to", on_delete FROM pragma_foreign_key_list(?)`).all(name) as { parent: string; from: string; to: string | null; on_delete: string }[]) {
      if (f.parent === parent) out.push({ table: name, from: f.from, to: f.to ?? "rowid", onDelete: f.on_delete.toUpperCase() });
    }
  }
  return out;
}
const pkCols = (db: DB, table: string) => {
  const cols = (db.prepare(`SELECT name, pk FROM pragma_table_info(?)`).all(table) as { name: string; pk: number }[]).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  return cols.length ? cols : ["rowid"];
};
const pkOf = (db: DB, table: string, row: Row) => Object.fromEntries(pkCols(db, table).map((c) => [c, row[c]]));
const whereEq = (obj: Row) => Object.keys(obj).map((k) => `${k === "rowid" ? "rowid" : q(k)} IS ?`).join(" AND ");

/** Tables whose hidden rowid isn't an alias of the primary key: keep it, so restored rows sort as before. */
function keepsRowid(db: DB, table: string): boolean {
  const cols = db.prepare(`SELECT name, type, pk FROM pragma_table_info(?)`).all(table) as { name: string; type: string; pk: number }[];
  const pk = cols.filter((c) => c.pk > 0);
  if (pk.length === 1 && pk[0].type.toUpperCase() === "INTEGER") return false; // rowid alias
  const sql = (db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(table) as { sql: string }).sql;
  return !/WITHOUT\s+ROWID/i.test(sql);
}
const selectRows = (db: DB, table: string, where: string, args: unknown[]): Row[] =>
  (db.prepare(`SELECT rowid AS __rowid, * FROM ${q(table)} WHERE ${where}`).all(...(args as never[])) as Row[]).map(({ __rowid, ...r }) => (keepsRowid(db, table) ? { ...r, rowid: __rowid } : r));

function collect(db: DB, table: string, rows: Row[], snap: DeletedSnapshot, seen: Set<string>) {
  for (const row of rows) {
    const key = `${table}:${JSON.stringify(pkOf(db, table, row))}`;
    if (seen.has(key)) continue;
    seen.add(key);
    snap.rows.push({ table, row });
    for (const fk of referencing(db, table)) {
      const value = row[fk.to];
      if (value == null) continue;
      const children = selectRows(db, fk.table, `${q(fk.from)} = ?`, [value]);
      if (!children.length) continue;
      if (fk.onDelete === "CASCADE") collect(db, fk.table, children, snap, seen);
      else if (fk.onDelete === "SET NULL") snap.nulled.push({ table: fk.table, column: fk.from, pks: children.map((c) => pkOf(db, fk.table, c)), value });
      else if (fk.onDelete === "RESTRICT" || fk.onDelete === "NO ACTION") throw new RepoError("conflict", `This can't be deleted while ${fk.table} still refers to it.`);
    }
  }
}

/** Delete one row (by primary key) exactly as the schema would, returning what's needed to undo it. */
export function captureDelete(db: DB, table: string, pk: Row): DeletedSnapshot | null {
  return db.transaction(() => {
    const row = selectRows(db, table, whereEq(pk), Object.values(pk))[0];
    if (!row) return null;
    const snap: DeletedSnapshot = { v: 1, rows: [], nulled: [] };
    collect(db, table, [row], snap, new Set());
    db.prepare(`DELETE FROM ${q(table)} WHERE ${whereEq(pk)}`).run(...Object.values(pk));
    return snap;
  })();
}

/** Undo a captureDelete exactly. Refuses (changing nothing) if newer data would be overwritten. */
export function restoreDeleted(db: DB, snap: DeletedSnapshot): { restored: number; relinked: number; alreadyRestored: boolean } {
  if (!snap || snap.v !== 1 || !snap.rows.length) throw new RepoError("invalid", "Nothing to restore.");
  return db.transaction(() => {
    const first = snap.rows[0];
    const firstPk = pkOf(db, first.table, first.row);
    const existing = db.prepare(`SELECT * FROM ${q(first.table)} WHERE ${whereEq(firstPk)}`).get(...Object.values(firstPk)) as Row | undefined;
    if (existing) {
      if (JSON.stringify(existing) === JSON.stringify(Object.fromEntries(Object.keys(existing).map((k) => [k, first.row[k]])))) return { restored: 0, relinked: 0, alreadyRestored: true };
      throw new RepoError("conflict", "Something new now uses this record's place, so it wasn't restored (nothing changed).");
    }
    let restored = 0;
    for (const { table, row } of snap.rows) {
      const cols = Object.keys(row).filter((c) => c === "rowid" || SAFE.test(c));
      try {
        db.prepare(`INSERT INTO ${q(table)} (${cols.map((c) => (c === "rowid" ? "rowid" : q(c))).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => row[c] as never));
      } catch (e) {
        throw new RepoError("conflict", `Couldn't put back a ${table} record (${(e as Error).message}); nothing was changed.`);
      }
      restored++;
    }
    let relinked = 0;
    for (const n of snap.nulled) {
      for (const pk of n.pks) {
        const cur = db.prepare(`SELECT ${q(n.column)} AS v FROM ${q(n.table)} WHERE ${whereEq(pk)}`).get(...Object.values(pk)) as { v: unknown } | undefined;
        if (!cur) continue; // that row was removed since; nothing to re-link
        if (cur.v != null) continue; // re-pointed to something else since: keep the newer choice
        relinked += db.prepare(`UPDATE ${q(n.table)} SET ${q(n.column)} = ? WHERE ${whereEq(pk)}`).run(n.value, ...Object.values(pk)).changes;
      }
    }
    const fk = db.pragma("foreign_key_check") as unknown[];
    if (fk.length) throw new RepoError("conflict", "Restoring would break links between records; nothing was changed.");
    return { restored, relinked, alreadyRestored: false };
  })();
}

// ---- server-side undo tokens ---------------------------------------------------------------


/** How long an Undo stays available. Older entries are cleared when new ones are written. */
export const UNDO_DAYS = 14;

export interface Undoable {
  undoToken: string | null;
  label: string;
}

const recoveryCols = new WeakMap<DB, boolean>();
/** Sprint 04: undo entries also record what was deleted and when the Undo expires ("Recently deleted"). */
function writeUndo(db: DB, token: string, label: string, snapshot: string, at: string, table: string, pk: Row) {
  if (!recoveryCols.has(db)) recoveryCols.set(db, Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('undo_entry') WHERE name = 'expires_at'`).get()));
  if (!recoveryCols.get(db)) {
    db.prepare(`INSERT INTO undo_entry (token, label, snapshot, created_at) VALUES (?,?,?,?)`).run(token, label, snapshot, at);
    return;
  }
  const ids = Object.values(pk);
  const entityId = ids.length === 1 && Number.isInteger(ids[0]) ? (ids[0] as number) : null;
  const expires = new Date(Date.parse(at) + UNDO_DAYS * 86_400_000).toISOString();
  db.prepare(`INSERT INTO undo_entry (token, label, snapshot, created_at, entity, entity_id, expires_at) VALUES (?,?,?,?,?,?,?)`).run(token, label, snapshot, at, table, entityId, expires);
}

/** Delete exactly (see captureDelete) and keep the snapshot server-side for Undo. */
export function deleteUndoable(db: DB, table: string, pk: Row, label: string): Undoable {
  return db.transaction(() => {
    const snap = captureDelete(db, table, pk);
    if (!snap) return { undoToken: null, label };
    const token = crypto.randomBytes(18).toString("base64url");
    const at = new Date().toISOString();
    writeUndo(db, token, label, JSON.stringify(snap), at, table, pk);
    db.prepare(`DELETE FROM undo_entry WHERE created_at < ?`).run(new Date(Date.now() - UNDO_DAYS * 86_400_000).toISOString());
    return { undoToken: token, label };
  })();
}

/** Several exact deletes as one undoable step (e.g. removing many titles from a list). */
export interface TouchRestore { table: string; pk: Row; column: string; value: unknown }
export function deleteManyUndoable(db: DB, items: { table: string; pk: Row }[], label: string, touch?: TouchRestore): Undoable & { deleted: number } {
  return db.transaction(() => {
    const parts = items.map((i) => captureDelete(db, i.table, i.pk)).filter((x): x is DeletedSnapshot => !!x);
    if (!parts.length) return { undoToken: null, label, deleted: 0 };
    const token = crypto.randomBytes(18).toString("base64url");
    writeUndo(db, token, label, JSON.stringify({ v: 2, parts, touch }), new Date().toISOString(), items[0].table, items.length === 1 ? items[0].pk : {});
    return { undoToken: token, label, deleted: parts.length };
  })();
}

/** Set by a logical restore that rebuilt records with new ids (src/lib/repo/backup.ts). */
export const RESTORE_EPOCH_KEY = "backup.lastRebuildRestoreAt";
/** Tokens of Recently deleted entries that came from a backup (made against another library state). */
export const RESTORED_UNDO_KEY = "backup.restoredUndoTokens";
/**
 * Sprint 05: an entry deleted before such a restore holds rows by ids that may now belong to other
 * records. It stays listed (its contents are kept and viewable) but isn't put back automatically.
 */
export function assertRestorableAfterBackupRestore(db: DB, createdAt: string, token: string) {
  const get = (k: string) => (db.prepare(`SELECT value FROM app_setting WHERE key = ?`).get(k) as { value: string } | undefined)?.value;
  const at = get(RESTORE_EPOCH_KEY);
  const fromBackup = get(RESTORED_UNDO_KEY)?.includes(JSON.stringify(token));
  if ((at && createdAt < at) || fromBackup)
    throw new RepoError("conflict", "This was deleted before the library was restored from a backup, so its links may now point at different records. It's kept here, but it can't be put back automatically.");
}

/** Undo a deleteUndoable. Idempotent: a second call reports it was already restored. */
export function undoDelete(db: DB, token: string) {
  return db.transaction(() => {
    const e = db.prepare(`SELECT label, snapshot, restored_at, created_at FROM undo_entry WHERE token = ?`).get(token) as { label: string; snapshot: string; restored_at: string | null; created_at: string } | undefined;
    if (!e) throw new RepoError("not_found", `This undo has expired (undo is kept for ${UNDO_DAYS} days).`);
    if (e.restored_at) return { label: e.label, restored: 0, relinked: 0, alreadyRestored: true };
    assertRestorableAfterBackupRestore(db, e.created_at, token);
    const snap = JSON.parse(e.snapshot) as DeletedSnapshot | { v: 2; parts: DeletedSnapshot[]; touch?: TouchRestore };
    const r = snap.v === 2
      ? snap.parts.map((p) => restoreDeleted(db, p)).reduce((a, b) => ({ restored: a.restored + b.restored, relinked: a.relinked + b.relinked, alreadyRestored: a.alreadyRestored && b.alreadyRestored }), { restored: 0, relinked: 0, alreadyRestored: true })
      : restoreDeleted(db, snap);
    // Put a parent's "last changed" stamp back too (e.g. the list the items were removed from).
    if (snap.v === 2 && snap.touch) { const t = snap.touch; db.prepare(`UPDATE ${q(t.table)} SET ${q(t.column)} = ? WHERE ${whereEq(t.pk)}`).run(t.value as never, ...(Object.values(t.pk) as never[])); }
    db.prepare(`UPDATE undo_entry SET restored_at = ? WHERE token = ?`).run(new Date().toISOString(), token);
    return { label: e.label, ...r };
  })();
}
