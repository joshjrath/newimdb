// Compare two migrated copies (e.g. direct vs stepped): schema definitions, every table row by row,
// and the inventory's personal fingerprints. Read-only.
//   node scripts/rehearse/compare-dbs.ts <a.db> <b.db> --out <report.txt> [--scratch <prefix>]
import Database from "better-sqlite3";
import { buildInventory, compareInventories } from "../../src/lib/backup/inventory.ts";
import { arg, compareDumps, dump, Report } from "./lib.ts";

const [a, b] = process.argv.slice(2).filter((x, i, all) => !x.startsWith("--") && !all[i - 1]?.startsWith("--"));
const out = arg("--out");
if (!a || !b || !out) { console.error("Usage: node scripts/rehearse/compare-dbs.ts <a.db> <b.db> --out <report.txt>"); process.exit(2); }
const r = new Report(arg("--scratch"));
const A = new Database(a, { readonly: true }), B = new Database(b, { readonly: true });
const sch = (d: Database.Database) => (d.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all() as { type: string; name: string; sql: string | null }[]).map((x) => `${x.type}|${x.name}|${(x.sql ?? "").replace(/\s+/g, " ")}`).join("\n");
r.log(`A: ${a}\nB: ${b}`);
r.check(sch(A) === sch(B), "schema definitions identical (tables, columns, indexes, triggers)");
const cmp = compareDumps(dump(A), B);
r.check(cmp.diffs.length === 0 && cmp.newTables.length === 0 && cmp.newColumns.length === 0, `every table row-by-row identical (${cmp.same.length} tables)`);
for (const d of cmp.diffs) r.log(`      ${JSON.stringify(d)}`);
const inv = compareInventories(buildInventory(A), buildInventory(B));
r.check(inv.personalIdentical, `personal fingerprints identical (${inv.personal.length} differ)`);
A.close(); B.close();
r.save(out);
process.exit(r.failed ? 1 : 0);
