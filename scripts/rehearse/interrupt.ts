// Interrupted-migration rehearsal on ISOLATED COPIES (never a live library).
//   node scripts/rehearse/interrupt.ts --in <v33 watch.db> [--large <big v33 watch.db>] --work <new folder> --out <report.txt> [--scratch <prefix>]
// Works for any older input (v24, v29, v33…):
// A. A failure inside the first pending migration: the library must stay at its version, unchanged
//    row for row, with its verified pre-migration snapshot; a normal start afterwards completes.
// B. A failure inside the last migration (35) after the earlier ones committed: it must stay at v34
//    with every earlier record unchanged and no half-created Sprint 05 table; the next start completes.
// C. The process killed (SIGKILL) at several points during the migration of the large copy: after
//    each kill the file passes integrity checks and is at a whole version with every record intact;
//    the next normal start completes the update.
import "./no-network.mjs"; // this process may not reach the network either
import { guardIsolation, isolatedEnv, scrubProcessEnv } from "./isolation.ts";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { MIGRATIONS, runMigrations, type Migration } from "../../src/lib/db.ts";
import { arg, checks, compareDumps, copySource, dump, Report, rowsOf, sourceDigest, tables, type Dump } from "./lib.ts";

const src = arg("--in"), large = arg("--large"), work = arg("--work"), out = arg("--out");
if (!src || !work || !out) { console.error("Usage: node scripts/rehearse/interrupt.ts --in <v33 watch.db> [--large <db>] --work <new folder> --out <report.txt>"); process.exit(2); }
if (fs.existsSync(work) && fs.readdirSync(work).length) { console.error(`${work} is not empty.`); process.exit(2); }
const here = path.resolve(import.meta.dirname, "../..");
guardIsolation([src, large, work]);
scrubProcessEnv();
const r = new Report(arg("--scratch"));
const digest = sourceDigest(src);
const digestL = large ? sourceDigest(large) : "";
const version = (d: Database.Database) => (d.prepare(`SELECT MAX(version) v FROM schema_version`).get() as { v: number }).v;
const open = (f: string) => { const d = new Database(f); d.pragma("journal_mode = WAL"); d.pragma("foreign_keys = ON"); return d; };
const unchanged = (before: Dump, f: string) => {
  const d = new Database(f, { readonly: true });
  const c = compareDumps(before, d);
  const k = checks(d);
  const v = version(d);
  d.close();
  return { v, ok: c.diffs.length === 0, c, k };
};
const snapshotMatches = (f: string, before: Dump) => {
  const dir = path.join(path.dirname(f), "backups");
  const snaps = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.includes("-auto-before-schema-")).sort() : [];
  if (!snaps.length) return { name: "none", ok: false };
  const s = new Database(path.join(dir, snaps[0]), { readonly: true });
  let ok = version(s) === before.version && tables(s).join() === Object.keys(before.tables).join() && checks(s).integrity === "ok";
  if (ok) for (const [t, b] of Object.entries(before.tables)) { const a = rowsOf(s, t, b.cols); if (a.size !== b.rows.size || [...b.rows].some(([k, v]) => a.get(k) !== v)) { ok = false; break; } }
  s.close();
  return { name: snaps[0], ok };
};

r.log(`Interrupted-migration rehearsal. Source: ${path.resolve(src)} (SHA-256 ${digest})`);

// ---- A ----
const fa = path.join(path.resolve(work), "a", "watch.db");
copySource(src, fa);
let d = new Database(fa, { readonly: true });
const beforeA = dump(d);
d.close();
const first = beforeA.version; // index of the first pending migration
const broken = (m: Migration, n: number): Migration =>
  typeof m === "string" ? `${m}\nSELECT * FROM simulated_interruption_inside_migration_${n};` : { ...m, verify: () => { throw new Error(`simulated interruption inside migration ${n}`); } };
r.log(`\nA. Failure inside migration ${first + 1} (the first pending step from v${first})`);
const brokenA: Migration[] = MIGRATIONS.map((m, i) => (i === first ? broken(m, first + 1) : m));
d = open(fa);
let err = "";
try { runMigrations(d, fa, brokenA); } catch (e) { err = (e as Error).message; }
d.close();
r.check(/simulated.interruption/.test(err), `the update stopped with the error (${err.slice(0, 90)})`);
let u = unchanged(beforeA, fa);
r.check(u.v === first && u.ok && u.c.newTables.length === 0 && u.c.newColumns.length === 0, `library still schema v${u.v}, every table row-by-row identical (${u.c.same.length} tables), no new tables or columns`);
r.check(u.k.integrity === "ok" && u.k.fk === 0, `integrity ${u.k.integrity}, foreign-key violations ${u.k.fk}`);
let s = snapshotMatches(fa, beforeA);
r.check(s.ok, `verified pre-migration snapshot present and identical to the library before the update (${s.name})`);
d = open(fa); runMigrations(d, fa); d.close();
u = unchanged(beforeA, fa);
r.check(u.v === MIGRATIONS.length && u.ok, `a normal start afterwards completes: schema v${u.v}, every earlier record identical`);

// ---- B ----
r.log(`\nB. Failure inside migration ${MIGRATIONS.length}, after the earlier ones committed`);
const fb = path.join(path.resolve(work), "b", "watch.db");
copySource(src, fb);
d = new Database(fb, { readonly: true });
const beforeB = dump(d);
d.close();
const brokenB: Migration[] = MIGRATIONS.map((m, i) => (i === MIGRATIONS.length - 1 ? broken(m, MIGRATIONS.length) : m));
d = open(fb);
err = "";
try { runMigrations(d, fb, brokenB); } catch (e) { err = (e as Error).message; }
d.close();
r.check(/simulated.interruption/.test(err), `the update stopped with the error (${err.slice(0, 90)})`);
u = unchanged(beforeB, fb);
const S5_TABLES = ["history_event", "journal_entry", "draft", "tournament", "profile", "bridge_change", "health_dismissal"];
r.check(u.v === MIGRATIONS.length - 1 && u.ok, `library at schema v${u.v} (earlier steps committed, ${MIGRATIONS.length} rolled back), every v${beforeB.version} record row-by-row identical (${u.c.same.length} tables)`);
r.check(!u.c.newTables.some((t) => S5_TABLES.includes(t)), `no half-created Sprint 05 table (new tables from earlier steps: ${u.c.newTables.length})`);
r.check(u.k.integrity === "ok" && u.k.fk === 0, `integrity ${u.k.integrity}, foreign-key violations ${u.k.fk}`);
s = snapshotMatches(fb, beforeB);
r.check(s.ok, `verified pre-migration snapshot present and identical (${s.name})`);
d = open(fb); runMigrations(d, fb); d.close();
u = unchanged(beforeB, fb);
r.check(u.v === MIGRATIONS.length && u.ok, `a normal start afterwards completes: schema v${u.v}, every earlier record identical`);

// ---- C ----
if (large) {
  r.log(`\nC. Process killed (SIGKILL) during the migration of the large copy: ${path.resolve(large)}`);
  const base = path.join(path.resolve(work), "c-base", "watch.db");
  copySource(large, base);
  d = new Database(base, { readonly: true });
  const beforeC = dump(d);
  d.close();
  for (const ms of [150, 900, 1600, 2000, 2300, 2600, 2900, 3400]) {
    const f = path.join(path.resolve(work), `c-${ms}`, "watch.db");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.copyFileSync(base, f);
    const child = spawn(process.execPath, [path.join(here, "scripts/rehearse/open-with.ts"), here, f], { stdio: "ignore", env: isolatedEnv(path.dirname(f)) });
    const t = setTimeout(() => child.kill("SIGKILL"), ms);
    const code = await new Promise<string>((res) => child.on("exit", (c, sig) => res(sig ?? String(c))));
    clearTimeout(t);
    u = unchanged(beforeC, f);
    r.check(u.k.integrity === "ok" && u.k.fk === 0 && u.ok && u.v >= beforeC.version && u.v <= MIGRATIONS.length, `killed after ${ms} ms (${code === "SIGKILL" ? "killed" : `finished first: exit ${code}`}): schema v${u.v}, integrity ${u.k.integrity}, ${u.k.fk} FK violations, every v${beforeC.version} record identical`);
    d = open(f); runMigrations(d, f); d.close();
    u = unchanged(beforeC, f);
    r.check(u.v === MIGRATIONS.length && u.ok, `  next normal start completes: schema v${u.v}, every record identical`);
  }
}
r.check(sourceDigest(src) === digest && (!large || sourceDigest(large) === digestL), "source databases unchanged (SHA-256 identical)");
r.save(out);
process.exit(r.failed ? 1 : 0);
