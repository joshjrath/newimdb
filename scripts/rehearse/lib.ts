// Shared helpers for the Sprint 05 migration and restore rehearsals (isolated copies only).
// Nothing here ever opens a source database for writing: sources are read-only and copied with
// VACUUM INTO into a NEW work folder. Keep free of "@/" imports (plain `node` scripts).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

type DB = Database.Database;
export type Row = Record<string, unknown>;

export const sha256File = (f: string) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
/** SHA-256 of a database file and its -wal (if any): proves the source was never modified. */
export function sourceDigest(file: string): string {
  const parts = [file, `${file}-wal`].filter((f) => fs.existsSync(f)).map((f) => `${path.basename(f)}:${sha256File(f)}`);
  return parts.join(" ");
}

/** A consistent copy of a (read-only) source into a NEW path. Also copies a sibling uploads/ folder. */
export function copySource(src: string, dest: string) {
  if (fs.existsSync(dest)) throw new Error(`Refusing to overwrite ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const s = new Database(src, { readonly: true, fileMustExist: true });
  s.exec(`VACUUM INTO '${path.resolve(dest).replace(/'/g, "''")}'`);
  s.close();
  const up = path.join(path.dirname(src), "uploads");
  if (fs.existsSync(up)) fs.cpSync(up, path.join(path.dirname(dest), "uploads"), { recursive: true });
}

export const tables = (db: DB) =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
export const cols = (db: DB, t: string) => (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(t) as { name: string }[]).map((r) => r.name);
const hasRowid = (db: DB, t: string) => !/WITHOUT\s+ROWID/i.test(String((db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(t) as { sql: string }).sql));

/** Every row of a table, keyed by rowid (or the primary key), with the given columns. */
export function rowsOf(db: DB, t: string, columns = cols(db, t)): Map<string, string> {
  const q = (c: string) => `"${c.replace(/"/g, '""')}"`;
  const key = hasRowid(db, t) ? "rowid" : (db.prepare(`SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`).all(t) as { name: string }[]).map((r) => q(r.name)).join(" || char(31) || ");
  const out = new Map<string, string>();
  for (const r of db.prepare(`SELECT ${key} AS __k, ${columns.map(q).join(", ")} FROM ${q(t)}`).raw().all() as unknown[][])
    out.set(String(r[0]), JSON.stringify(r.slice(1), (_k, v) => (Buffer.isBuffer(v) ? `blob:${crypto.createHash("sha256").update(v).digest("hex")}` : typeof v === "bigint" ? String(v) : v)));
  return out;
}

export interface Dump { version: number; tables: Record<string, { cols: string[]; rows: Map<string, string> }> }
export function dump(db: DB): Dump {
  const version = (db.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
  const out: Dump = { version, tables: {} };
  for (const t of tables(db)) out.tables[t] = { cols: cols(db, t), rows: rowsOf(db, t) };
  return out;
}

/**
 * Reports are meant to be shared, so they never contain record values by default: no titles, notes
 * or row contents, only counts, ids, table names, fingerprints and PASS/FAIL. Set
 * REHEARSE_SHOW_VALUES=1 to see changed values while investigating on your own computer; never
 * share a report made that way.
 */
export const SHOW_VALUES = process.env.REHEARSE_SHOW_VALUES === "1";

export interface TableDiff { table: string; before: number; after: number; missing: number; added: number; changed: number; sample: string[] }
/**
 * Row-by-row comparison of every table that existed before, on the columns that existed before:
 * same keys (ids), same values. New tables and new columns are reported, not compared.
 */
export function compareDumps(before: Dump, afterDb: DB): { diffs: TableDiff[]; same: string[]; newTables: string[]; newColumns: string[] } {
  const diffs: TableDiff[] = [];
  const same: string[] = [];
  const now = new Set(tables(afterDb));
  const newColumns: string[] = [];
  for (const [t, b] of Object.entries(before.tables)) {
    if (t === "schema_version") continue; // the version number is reported on its own
    if (!now.has(t)) { diffs.push({ table: t, before: b.rows.size, after: 0, missing: b.rows.size, added: 0, changed: 0, sample: ["table no longer exists"] }); continue; }
    const ac = cols(afterDb, t);
    const lost = b.cols.filter((c) => !ac.includes(c));
    if (lost.length) { diffs.push({ table: t, before: b.rows.size, after: -1, missing: 0, added: 0, changed: 0, sample: [`columns removed: ${lost.join(", ")}`] }); continue; }
    for (const c of ac) if (!b.cols.includes(c)) newColumns.push(`${t}.${c}`);
    const a = rowsOf(afterDb, t, b.cols);
    let missing = 0, changed = 0, added = 0;
    const sample: string[] = [];
    for (const [k, v] of b.rows) {
      const w = a.get(k);
      if (w === undefined) { missing++; if (sample.length < 3) sample.push(`row ${k} missing`); }
      else if (w !== v) { changed++; if (sample.length < 3) sample.push(SHOW_VALUES ? `row ${k}: ${v.slice(0, 160)} → ${w.slice(0, 160)}` : `row ${k} changed (values hidden; REHEARSE_SHOW_VALUES=1 shows them locally)`); }
    }
    for (const k of a.keys()) if (!b.rows.has(k)) added++;
    if (missing || changed || added) diffs.push({ table: t, before: b.rows.size, after: a.size, missing, added, changed, sample });
    else same.push(t);
  }
  const newTables = [...now].filter((t) => !(t in before.tables));
  return { diffs, same, newTables, newColumns };
}

export function checks(db: DB) {
  const integrity = db.pragma("integrity_check", { simple: true }) as string;
  const fk = (db.pragma("foreign_key_check") as unknown[]).length;
  return { integrity, fk };
}

/** A report that is written to a file and echoed. */
export class Report {
  lines: string[] = [];
  failed = 0;
  scratch?: string;
  constructor(scratch?: string) { this.scratch = scratch; }
  clean = (s: string) => {
    let t = this.scratch ? s.split(this.scratch).join("<scratch>") : s;
    const home = os.homedir();
    if (home && home.length > 1) t = t.split(home).join("~"); // no user name in shared reports
    return t;
  };
  log(s = "") { this.lines.push(this.clean(s)); console.log(this.clean(s)); }
  check(ok: boolean, msg: string) { this.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) this.failed++; return ok; }
  save(file: string) {
    this.log("");
    this.log(this.failed ? `${this.failed} CHECK(S) FAILED` : "ALL CHECKS PASSED");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, this.lines.join("\n") + "\n");
  }
}

export const arg = (name: string, args = process.argv.slice(2)) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
export const args = (name: string, a = process.argv.slice(2)) => a.flatMap((x, i) => (x === name ? [a[i + 1]] : []));
