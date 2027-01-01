import type { DB } from "../../db";

/**
 * Memoise a read-only derivation per connection, keyed like the activity ledger's memo: this
 * connection's total_changes() and the file's data_version, so any write (here or from another
 * connection) invalidates it. Callers must treat the result as read-only.
 */
const memo = new WeakMap<DB, Map<string, { key: string; value: unknown }>>();
export function memoByData<T>(db: DB, name: string, build: () => T): T {
  const c = (db.prepare(`SELECT total_changes() AS c`).get() as { c: number }).c;
  const key = `${c}|${db.pragma("data_version", { simple: true })}`;
  let m = memo.get(db);
  if (!m) memo.set(db, (m = new Map()));
  const hit = m.get(name);
  if (hit && hit.key === key) return hit.value as T;
  const value = build();
  m.set(name, { key, value });
  return value;
}
